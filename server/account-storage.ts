import {existsSync,mkdirSync,readFileSync,renameSync,writeFileSync} from 'node:fs';
import {join} from 'node:path';
import {randomBytes} from 'node:crypto';
import {createApp,type AppContext,type CreateAppOptions} from './app.ts';
import {LocalAuth,LocalAuthError,type SessionRole} from './local-auth.ts';
import {assertManagedPath} from './paths.ts';

/** The owner's services; a registration deletion rotates to an empty storage folder. */
export function createAccountStorage(options:CreateAppOptions){return new AccountStorage(options);}
export class AccountStorage {
 readonly auth:LocalAuth;
 #options:CreateAppOptions;#owner:AppContext;#unavailable=false;#marker:string;
 #apps=new Set<AppContext>();#closingApps=new Map<AppContext,Promise<void>>();#rotation:Promise<void>|null=null;#shutdown:Promise<void>|null=null;
 constructor(options:CreateAppOptions){
  this.#options=options;this.#marker=assertManagedPath(join(options.dataDir,'account-workspace.json'),options.dataDir);
  let current=options.dataDir;
  if(existsSync(this.#marker)){
   const marker=JSON.parse(readFileSync(this.#marker,'utf8'));
   if(marker?.format!==1||typeof marker.current!=='string'||!/^[a-f0-9]{32}$/.test(marker.current))throw new Error('登録用保存先の記録が破損しています。バックアップから復元してください');
   current=assertManagedPath(join(options.dataDir,'accounts',marker.current),options.dataDir);
  }
  this.auth=new LocalAuth(options.dataDir);
  try{this.#owner=this.#make('owner',current);}catch(error){this.auth.close();throw error;}
 }
 #make(role:SessionRole,dataDir:string){
  const fresh=!existsSync(assertManagedPath(join(dataDir,'settings.json'),dataDir));
  const app=createApp({...this.#options,dataDir,localAuth:this.auth,sessionRole:role});
  this.#apps.add(app);
  if(fresh)app.settings.update({cli:{gpt:{enabled:false},claude:{enabled:false}},kit:{allowedRoots:[]}});
  return app;
 }
 get(role:SessionRole):AppContext {
  if(this.#unavailable||this.#shutdown)throw new LocalAuthError('保存先の切替・終了処理中です',503);
  void role;return this.#owner;
 }
 async deleteRegistration(password:unknown,otp:unknown,confirmation:unknown){
  const previous=this.get('owner');
  if(previous.loginStopping()||previous.store.listConversations(100000).some(c=>previous.engine.isConversationActive(c.id)))throw new LocalAuthError('実行中の仕事を停止してから登録情報を削除してください',409);
  const id=randomBytes(16).toString('hex'),next=assertManagedPath(join(this.#options.dataDir,'accounts',id),this.#options.dataDir);
  this.auth.deleteOwner(password,otp,confirmation,()=>{
   mkdirSync(next,{recursive:true});const temp=assertManagedPath(this.#marker+'.'+id+'.tmp',this.#options.dataDir);
   writeFileSync(temp,JSON.stringify({format:1,current:id}),{flag:'wx',flush:true});renameSync(temp,this.#marker);
  });
  previous.events.disconnect();this.#unavailable=true;
  const job=(async()=>{await this.#closeApp(previous);if(this.#shutdown)return;this.#owner=this.#make('owner',next);this.#unavailable=false;})();
  this.#rotation=job;try{await job;}finally{if(this.#rotation===job)this.#rotation=null;}
 }
 #closeApp(app:AppContext){
  const pending=this.#closingApps.get(app);if(pending)return pending;
  const job=Promise.resolve().then(()=>app.close()).then(()=>{this.#apps.delete(app);});this.#closingApps.set(app,job);
  void job.finally(()=>{this.#closingApps.delete(app);}).catch(()=>{});return job;
 }
 close():Promise<void>{
  if(this.#shutdown)return this.#shutdown;
  this.#unavailable=true;
  const job=(async()=>{
   await this.#rotation?.catch(()=>{});
   const results=await Promise.allSettled([...this.#apps].map(app=>this.#closeApp(app)));
   this.auth.close();
   const errors=results.filter(r=>r.status==='rejected');if(errors.length)throw new AggregateError(errors.map(r=>r.reason),'保存先の終了確認に失敗しました');
  })();this.#shutdown=job;return job;
 }
}
