import type { Store } from '../store.ts';
import type { UsageReport, UsageSource, UsageVendor } from '../../shared/usage-statistics.ts';
import { validateUsage } from './usage.ts';

const object=(v:unknown):v is Record<string,any>=>!!v&&typeof v==='object'&&!Array.isArray(v);
const json=(v:unknown):any=>{try{return typeof v==='string'?JSON.parse(v):null;}catch{return null;}};
const vendor=(v:unknown):UsageVendor|null=>['gpt','claude','gemini','grok'].includes(String(v))?v as UsageVendor:null;
const date=(v:unknown):string|null=>typeof v==='string'&&Number.isFinite(Date.parse(v))?v:null;
const key=(r:any)=>JSON.stringify([r?.scope,r?.id]);

/** Allowlist official fields. Cached tokens are components, never added to input. */
function values(raw:unknown,v:UsageVendor|null):Record<string,number|null> {
 if(!object(raw)||!(v==='gpt'||v==='claude'))return {};
 // 4.0.0: the API caller stores {input,output,cacheRead,cacheWrite} already normalized, whatever the provider.
 if(['input','output','cacheRead','cacheWrite'].some(k=>Object.hasOwn(raw,k))){
  const out:Record<string,number|null>={};
  for(const k of ['input','output','cacheRead','cacheWrite'])if(Object.hasOwn(raw,k)){const value=raw[k];out[k]=typeof value==='number'&&Number.isSafeInteger(value)&&value>=0?value:null;}
  return out;
 }
 const fields:Record<string,string[]>={input:['input_tokens','inputTokens'],output:['output_tokens','outputTokens'],cacheRead:v==='gpt'?['cached_input_tokens','cachedInputTokens']:['cache_read_input_tokens'],cacheWrite:v==='claude'?['cache_creation_input_tokens']:[]};
 const out:Record<string,number|null>={};
 for(const [name,aliases] of Object.entries(fields)) {
  const present=aliases.filter(a=>Object.hasOwn(raw,a));
  if(present.length) {const value=raw[present[0]!];out[name]=present.length===1&&typeof value==='number'&&Number.isSafeInteger(value)&&value>=0?value:null;}
 }
 return out;
}
function reports(raw:unknown,v:UsageVendor|null,reasons:string[]):UsageReport[] {
 if(!Array.isArray(raw))return [];
 const result:UsageReport[]=[];
 for(const r of raw)try{validateUsage(r);result.push({...r,values:values(r.values,v)});}catch{reasons.push('形式不明の利用量を除外');}
 return result;
}
function status(value:unknown):UsageSource['status'] {
 if(['ok','completed','pass'].includes(String(value)))return 'ok';
 if(['error','failed','fail','unsupported'].includes(String(value)))return 'error';
 if(['stopped','interrupted_released','check_unconfirmed'].includes(String(value)))return 'stopped';
 if(['review_pending','repair_available'].includes(String(value)))return 'waiting';
 if(['running','awaiting_user','awaiting_permission','verifying'].includes(String(value)))return 'running';
 return 'unknown';
}

/** Synchronous snapshot; no CLI, external history scan, or new persistent data. */
export function readUsageSources(store:Store):UsageSource[] {
 const db=store.db;db.exec('SAVEPOINT usage_statistics');
 try {
  const result:UsageSource[]=[];
  const conversations=new Map((db.prepare('SELECT id,title FROM conversations').all() as any[]).map(c=>[c.id,c.title]));
  for(const r of db.prepare('SELECT r.*,t.conversation_id FROM runs r JOIN turns t ON t.id=r.turn_id JOIN conversations c ON c.id=t.conversation_id').all() as any[]) {
   const v=vendor(r.vendor),fields=values(json(r.usage),v);
   result.push({sourceId:r.id,conversationId:r.conversation_id,conversationTitle:conversations.get(r.conversation_id)??'',vendor:v,phase:'council',startedAt:date(r.started_at),finishedAt:date(r.finished_at),status:r.error_kind==='stop_unconfirmed'?'unknown':status(r.status),attemptCount:1,roundKey:JSON.stringify([r.turn_id,r.round]),usageReports:Object.keys(fields).length?[{id:r.id,requestId:r.id,scope:r.id,parentScope:null,includesChildren:null,mode:'delta',values:fields}]:[],reasons:[...(Object.keys(fields).length?[]:['利用量の報告なし・未対応']),...(r.error_kind==='stop_unconfirmed'?['停止の確認ができていない記録']:[])]});
  }
  // Read keys directly: historical index limits must not truncate statistics.
  for(const row of db.prepare("SELECT value FROM kv WHERE key LIKE 'execution:%' AND key != 'execution:index'").all() as any[]) {
   const r=json(row.value);if(!object(r)||!conversations.has(r.conversationId)||(!date(r.startedAt)&&['prepared','approved'].includes(r.status)))continue;
   const reviews=Array.isArray(r.reviews)?r.reviews.filter(object):[];
   const reviewKeys=new Set(reviews.flatMap(rv=>Array.isArray(rv.usage)?rv.usage.map(key):[]));
   const v=vendor(r.assignment?.vendor), reasons=['旧版の作業ではAIを呼んだ回数は未記録'];
   if(!date(r.startedAt))reasons.push('開始日時は未記録');
   if(['interrupted','stop_unconfirmed'].includes(r.status))reasons.push('停止の確認ができていない記録');
   const own=reports(Array.isArray(r.usage)?r.usage.filter((u:any)=>!reviewKeys.has(key(u))):[],v,reasons);
   result.push({sourceId:String(r.id),conversationId:r.conversationId,conversationTitle:conversations.get(r.conversationId)??'',vendor:v,phase:'execution',startedAt:date(r.startedAt),finishedAt:date(r.finishedAt),status:status(r.status),attemptCount:null,roundKey:null,usageReports:own,reasons,invalidUsage:reasons.includes('形式不明の利用量を除外')});
   const seen=new Set<string>();
   for(const [i,rv] of reviews.entries()) {
    const identity=JSON.stringify([rv.phase,rv.targetVersion,rv.createdAt]);if(seen.has(identity))continue;seen.add(identity);
    const vr=vendor(rv.reviewer),why:string[]=[];
    const usage=reports(rv.usage,vr,why);
    const timing=rv.statistics?.version===1?rv.statistics:null;
    if(!date(timing?.startedAt))why.push('旧レビューの開始日時は未記録');
    result.push({sourceId:`${r.id}:review:${i}`,conversationId:r.conversationId,conversationTitle:conversations.get(r.conversationId)??'',vendor:vr,phase:'review',startedAt:date(timing?.startedAt),finishedAt:date(timing?.finishedAt),status:status(rv.result),attemptCount:timing?1:null,roundKey:null,usageReports:usage,reasons:why,invalidUsage:why.includes('形式不明の利用量を除外')});
   }
  }
  return result;
 }finally{db.exec('RELEASE usage_statistics');}
}
