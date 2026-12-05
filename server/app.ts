import {existsSync} from 'node:fs';
import {diagnosticZip} from './support.ts';
import { join } from "node:path";
import type { BootIdentity } from '../shared/boot.ts';
import type { AppState, AuthStatus, Settings, Vendor } from "../shared/types.ts";
import { VENDORS, vendorLabel } from "../shared/providers.ts";
import { SettingsStore } from "./config.ts";
import { CouncilEngine, EngineError } from "./council/engine.ts";
import { openDatabase } from "./db.ts";
import { EventHub } from "./events.ts";
import { createApiCaller, type FetchLike } from "./providers/api.ts";
import type { AiCaller } from "./providers/contracts.ts";
import { KeyError, type KeyStatus } from "./providers/keys.ts";
import { Store } from "./store.ts";
import { assertManagedPath } from './paths.ts';
import {LocalAuth} from './local-auth.ts';
import {createKeyStore,type KeyConfirmation} from './providers/key-store.ts';
import type {DesktopCall} from './desktop-bridge.ts';

export const APP_VERSION = "4.2.1";

export type AppContext = {
  dataDir: string;
  settings: SettingsStore;
  store: Store;
  events: EventHub;
  engine: CouncilEngine;
  localAuth: LocalAuth;
  logout():Promise<void>;
  loginStopping():boolean;
  activate():void;
  updateSettings(body: unknown): Promise<Settings>;
  setProviderEnabled(vendor: Vendor, enabled: boolean): Promise<Settings>;
  /** 4.0.0：枠ごとのキーの有無と末尾4文字（キーそのものは返さない）。 */
  keys(): Promise<KeyStatus[]>;
  setKey(vendor: Vendor, key: string | null, confirmation?:KeyConfirmation): Promise<KeyStatus>;
  migrateKeys(confirmation:unknown):Promise<void>;
  desktop?:DesktopCall;
  isBusy():boolean;
  diagnostics():Promise<Buffer>;
  probe(vendor:Vendor):Promise<{ok:boolean;message:string;model:string}>;
  state(): Promise<AppState>;
  close(): Promise<void>;
};

export type CreateAppOptions = {
  dataDir: string;
  desktop?:DesktopCall;
  /** Tests inject a fake caller. Without it, the real API caller (fetch) is used. */
  callAi?: AiCaller;
  /** Tests may inject a fake fetch for the real API caller. */
  fetch?: FetchLike;
  bootIdentity?:()=>BootIdentity|null;
  /** Main supplies this only after acquiring the outer exclusive data lock. */
  apiRecovery?:boolean;
  localAuth?:LocalAuth;
  sessionRole?:'owner';
};

/** Build every service around one data folder. The HTTP server and tests both start from here. */
export function createApp(options: CreateAppOptions): AppContext {
  assertManagedPath(options.dataDir,options.dataDir);
  const settings = new SettingsStore(options.dataDir);
  const events = new EventHub();
  const db = openDatabase(join(options.dataDir, "council.sqlite"));
  const store = new Store(db,options.bootIdentity);
  store.recoverInterrupted(options.apiRecovery===true);
  const localAuth = options.localAuth ?? new LocalAuth(options.dataDir);
  const keyStore=createKeyStore(()=>settings.get(),options.dataDir,options.desktop);
  const callAi = options.callAi ?? createApiCaller({ getKey:keyStore.get, ...(options.fetch ? { fetch: options.fetch } : {}) });
  /** Before each send: the slot is ON and (for the real caller) has a key. No CLI, no login check. */
  let probeVendor:Vendor|null=null,probeController:AbortController|null=null,probeJob:Promise<{ok:boolean;message:string;model:string}>|null=null;
  const ensureAuth=async(vendor:Vendor,snapshot:Settings)=>{
    if(probeJob)return '接続の確認中です。完了してから送信してください。';
    if(store.hasUnconfirmedCouncil(vendor))return '前回のAI処理の停止を確認できません。アプリを再起動してから新しい入力で確認してください。';
    if(!snapshot.cli[vendor].enabled)return `${vendorLabel(vendor)}は設定でOFFです。`;
    if(!options.callAi&&!(await keyStore.get(vendor)))return `${vendorLabel(vendor)}のAPIキーが設定されていません。設定の「AI接続」でキーを入れてください。`;
    return null;
  };

  const engine = new CouncilEngine({
    runtimeDir: join(options.dataDir,'runtime'),
    dataDir: options.dataDir,
    store,
    events,
    getSettings: () => settings.get(),
    callAi,
    ensureAuth,
  });

  let logoutJob:Promise<void>|null=null,activated=false;
  function logout():Promise<void>{
    localAuth.revokeAll(options.sessionRole??'owner');events.disconnect();activated=false;
    if(logoutJob)return logoutJob;
    probeController?.abort();
    const job=Promise.all([engine.stopAll(),probeJob]).then(()=>{});
    logoutJob=job;void job.finally(()=>{if(logoutJob===job)logoutJob=null;}).catch(()=>{});return job;
  }
  const busy=()=>!!probeJob||store.listConversations(100000).some(c=>engine.isConversationActive(c.id));
  async function updateSettings(body: any): Promise<Settings> {
    const before = settings.get();
    for (const vendor of VENDORS) {
      const patch = body?.cli?.[vendor];
      if (patch && ['provider','model','maxOutputTokens'].some(key=>patch[key]!==undefined&&patch[key]!==(before.cli[vendor] as any)[key]) && busy()) throw new EngineError('model_busy','実行中は接続先・モデルを変更できません。終了してから変更してください。',409);
    }
    if (body?.cli?.keyFile !== undefined && body.cli.keyFile !== before.cli.keyFile && busy()) throw new EngineError('model_busy','実行中はキーのファイルを変更できません。',409);
    // Save OFF synchronously before aborting any work or allowing another HTTP request.
    const next = settings.update(body);
    const jobs: Promise<void>[] = [];
    for (const vendor of VENDORS) if (before.cli[vendor].enabled && !next.cli[vendor].enabled) jobs.push(engine.stopVendor(vendor));
    if(probeVendor&&!next.cli[probeVendor].enabled&&probeJob){probeController?.abort();jobs.push(probeJob.then(()=>{}));}
    events.emit({type:'auth'});
    await Promise.all(jobs);
    return settings.get();
  }
  function probe(vendor:Vendor):Promise<{ok:boolean;message:string;model:string}>{
    if(busy())throw new EngineError('busy','実行中の仕事が終わってから接続を試してください',409);
    const snapshot=structuredClone(settings.get()),slot=snapshot.cli[vendor];
    if(!slot.enabled)throw new EngineError('off','このAPIキーはOFFです。ONにしてから接続を試してください');
    const controller=new AbortController();probeController=controller;probeVendor=vendor;
    const job=(async()=>{
      const c=store.createConversation('接続の確認'),turn=store.createTurn({conversationId:c.id,text:'接続を試す（短い確認）',mode:'single',lead:vendor,target:vendor,purpose:'discuss',useKnowledge:false,maxRounds:1}),run=store.startRun({turnId:turn.id,vendor,model:slot.model,round:1});
      events.emit({type:'conversations'});
      const result=await callAi({vendor,system:'',prompt:'Reply only OK.',cli:{...slot,maxOutputTokens:16,...(slot.provider==='openai'&&slot.model==='gpt-6-luna'?{reasoningEffort:'none' as const}:{reasoningEffort:'' as const})},timeoutMs:Math.min(snapshot.cli.timeoutSec,60)*1000,signal:controller.signal});
      // Only connection probes accept a provider-confirmed output limit. Normal
      // answers still fail, and provider error text cannot forge this typed fact.
      const connected=result.ok||result.stopReason==='max_tokens';
      const message=connected?`つながりました（モデル：${slot.model}）`:result.ok?'':result.message;
      store.finishRun(run.id,{status:connected?'ok':!result.ok&&result.kind==='stopped'?'stopped':'error',...(!connected&&!result.ok?{errorKind:result.kind}:{}),usage:result.usage,observation:result.observation});
      store.addMessage({conversationId:c.id,turnId:turn.id,round:1,author:'system',recipient:'user',kind:'notice',body:message});
      store.updateTurn(turn.id,{status:connected?'done':'error',outcome:connected?'answered':null,roundsDone:1});events.emit({type:'conversations'});
      return {ok:connected,message,model:slot.model};
    })();probeJob=job;void job.finally(()=>{if(probeJob===job){probeJob=null;probeController=null;probeVendor=null;}}).catch(()=>{});return job;
  }
  const keys = keyStore.status;
  async function authStatus(): Promise<Partial<Record<Vendor, AuthStatus>>> {
    const now = new Date().toISOString();
    return Object.fromEntries((await keys()).map(k => {
      const slot = settings.get().cli[k.vendor];
      return [k.vendor, { vendor: k.vendor, state: k.configured && !k.unreadable ? 'ok' : 'no_key', method: 'api_key', version: null, detail: k.unreadable ? 'このWindows利用者ではキーを読めません。AI接続で確認してキーを設定し直してください' : k.configured ? `${slot.provider}・${slot.model || 'モデル未設定'}・キー末尾 ${k.last4}` : 'APIキーが未設定です', checkedAt: now } satisfies AuthStatus];
    }));
  }

  return {
    dataDir: options.dataDir,
    settings,
    store,
    events,
    engine,
    localAuth,logout,loginStopping:()=>logoutJob!==null,
    activate(){if(activated)return;activated=true;},
    updateSettings,
    setProviderEnabled: (vendor, enabled) => updateSettings({cli:{[vendor]:{enabled}}}),
    keys,
    desktop:options.desktop,isBusy:busy,probe,
    async diagnostics(){return diagnosticZip(store,settings.get(),APP_VERSION,Object.values(await keyStore.all()).filter((v):v is string=>typeof v==='string'));},
    async migrateKeys(confirmation){if(busy())throw new EngineError("busy","実行中はキーを移行できません",409);await keyStore.migrate(confirmation);await updateSettings({cli:{keyFile:""}});},
    async setKey(vendor, key, confirmation) {
      if (busy()) throw new EngineError('busy','実行中はキーを変更できません。終わってから変更してください。',409);
      try { await keyStore.save(vendor, key, confirmation); } catch (error) { if (error instanceof KeyError) throw new EngineError('bad_key', error.message,/確認|変更中/.test(error.message)?409:400); throw error; }
      events.emit({type:'auth'});
      return (await keys()).find(k=>k.vendor===vendor)!;
    },
    state: async () => ({
      version: APP_VERSION,
      platform: process.platform,
      dataDir: options.dataDir,
      legacyKeyFile: !settings.get().cli.keyFile && existsSync(join(options.dataDir,'api-keys.txt')) ? join(options.dataDir,'api-keys.txt') : null,
      settings: settings.get(),
      auth: await authStatus(),
    }),
    async close() {
      probeController?.abort();await probeJob?.catch(()=>{});
      await engine.stopAll();
      events.close();
      if(!options.localAuth)localAuth.close();
      db.close();
    },
  };
}
