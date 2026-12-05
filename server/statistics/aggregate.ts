import { METRICS, usageVendorName, type Coverage, type UsageBucket, type UsageQuery, type UsageSource, type UsageStatistics } from '../../shared/usage-statistics.ts';
import { usageSummary } from './usage.ts';

export function validUsageQuery(q:UsageQuery):boolean {
 if(!['today','week','month'].includes(q.period)||typeof q.timeZone!=='string'||q.timeZone.length>80)return false;
 if(q.vendor!==undefined&&!['gpt','claude'].includes(q.vendor))return false;
 if(q.conversationId!==undefined&&(!q.conversationId||q.conversationId.length>200))return false;
 try{new Intl.DateTimeFormat('en-US',{timeZone:q.timeZone}).format();return true;}catch{return false;}
}
function coverage(values:Array<number|null>):Coverage {
 const known=values.filter((v):v is number=>v!==null&&Number.isFinite(v)&&v>=0);
 const sum=known.reduce((a,b)=>a+b,0);
 return {subtotal:known.length&&Number.isSafeInteger(sum)?sum:null,known:known.length,total:values.length};
}
function amounts(s:UsageSource):Record<string,number|null> {
 if(s.invalidUsage)return {};
 const seen=new Map<string,string>();
 for(const report of s.usageReports){const key=JSON.stringify([report.id,report.scope]),value=JSON.stringify(report);if(seen.has(key)&&seen.get(key)!==value)return {};seen.set(key,value);}
 try{return s.usageReports.length?usageSummary(s.usageReports).values:{};}catch{return {};}
}
function bucket(sources:UsageSource[],key:string,label:string,now:number):UsageBucket {
 const values=sources.map(amounts),reasons=new Set(sources.flatMap(s=>s.reasons));
 if(sources.some((s,i)=>METRICS.some(m=>values[i]![m]==null)))reasons.add('未報告・対象範囲不明の項目は合計に含めません');
 const metrics=Object.fromEntries(METRICS.map(m=>[m,coverage(values.map(v=>v[m]??null))])) as UsageBucket['metrics'];
 const duration=(s:UsageSource)=>s.startedAt&&s.finishedAt&&Date.parse(s.finishedAt)>=Date.parse(s.startedAt)?Date.parse(s.finishedAt)-Date.parse(s.startedAt):null;
 return {key,label,records:sources.length,attempts:coverage(sources.map(s=>s.attemptCount)),rounds:new Set(sources.map(s=>s.roundKey).filter(Boolean)).size,
 durationMs:coverage(sources.filter(s=>s.status!=='running').map(duration)),runningMs:coverage(sources.filter(s=>s.status==='running').map(s=>s.startedAt?Math.max(0,now-Date.parse(s.startedAt)):null)),
 statuses:{ok:sources.filter(s=>s.status==='ok').length,error:sources.filter(s=>s.status==='error').length,stopped:sources.filter(s=>s.status==='stopped').length,running:sources.filter(s=>s.status==='running').length,waiting:sources.filter(s=>s.status==='waiting').length,unknown:sources.filter(s=>s.status==='unknown').length},metrics,reasons:[...reasons]};
}
export function aggregateUsage(sources:UsageSource[],query:UsageQuery,now:Date):UsageStatistics {
 if(!validUsageQuery(query))throw new Error('統計の期間・タイムゾーン・絞り込みが不正です');
 const formatter=new Intl.DateTimeFormat('en-CA',{timeZone:query.timeZone,year:'numeric',month:'2-digit',day:'2-digit'});
 const day=(date:Date)=>{const p=formatter.formatToParts(date);return ['year','month','day'].map(k=>p.find(v=>v.type===k)!.value).join('-');};
 const toDate=day(now);let fromDate=toDate;
 if(query.period==='month')fromDate=toDate.slice(0,8)+'01';
 if(query.period==='week'){const d=new Date(toDate+'T00:00:00Z');d.setUTCDate(d.getUTCDate()-(d.getUTCDay()+6)%7);fromDate=d.toISOString().slice(0,10);}
 const filtered=sources.filter(s=>(!query.vendor||s.vendor===query.vendor)&&(!query.conversationId||s.conversationId===query.conversationId));
 const sourceDays=new Map<UsageSource,string>();
 for(const s of filtered)if(s.startedAt&&Number.isFinite(Date.parse(s.startedAt))&&Date.parse(s.startedAt)<=now.getTime())sourceDays.set(s,day(new Date(s.startedAt)));
 const rows=filtered.filter(s=>{const d=sourceDays.get(s);return d!==undefined&&d>=fromDate&&d<=toDate;});
 const vendorName=usageVendorName;
 const vendors=[...new Set(rows.map(s=>s.vendor))];
 const summary=bucket(rows,'all','全体',now.getTime());const {metrics:_,...counts}=summary;
 const days:UsageStatistics['days']=[];
 for(const d=new Date(fromDate+'T00:00:00Z');d.toISOString().slice(0,10)<=toDate;d.setUTCDate(d.getUTCDate()+1)) {
  const date=d.toISOString().slice(0,10);
  for(const v of vendors)days.push({...bucket(rows.filter(s=>s.vendor===v&&sourceDays.get(s)===date),`${date}:${v}`,vendorName(v),now.getTime()),date,vendor:v});
 }
 const conversations:UsageStatistics['conversations']=[];
 const groups=new Map<string,UsageSource[]>();for(const s of rows){const key=JSON.stringify([s.conversationId,s.vendor]);const list=groups.get(key)??[];list.push(s);groups.set(key,list);}
 for(const [key,group] of groups){const s=group[0]!;conversations.push({...bucket(group,key,s.conversationTitle,now.getTime()),conversationId:s.conversationId,vendor:s.vendor});}
 const undated=filtered.filter(s=>!s.startedAt||!Number.isFinite(Date.parse(s.startedAt)));
 const observations:UsageStatistics['observations']=[...rows,...undated].filter(s=>s.usageReports.length).map(s=>{
  const scopeIds=new Map<string,number>();for(const r of s.usageReports){if(!scopeIds.has(r.scope))scopeIds.set(r.scope,scopeIds.size+1);if(r.parentScope&&!scopeIds.has(r.parentScope))scopeIds.set(r.parentScope,scopeIds.size+1);}
  const seen=new Set<string>();const reports=s.usageReports.filter(r=>{const key=JSON.stringify(r);if(seen.has(key))return false;seen.add(key);return true;}).map(r=>({scope:scopeIds.get(r.scope)!,parentScope:r.parentScope?scopeIds.get(r.parentScope)!:null,includesChildren:r.includesChildren,mode:r.mode,values:Object.fromEntries(METRICS.filter(m=>Object.hasOwn(r.values,m)).map(m=>[m,r.values[m]??null]))}));
  return {conversationId:s.conversationId,title:s.conversationTitle,vendor:s.vendor,phase:s.phase,startedAt:s.startedAt,reports};
 });
 return {generatedAt:now.toISOString(),timeZone:query.timeZone,fromDate,toDate,summary:counts,vendors:vendors.map(v=>bucket(rows.filter(s=>s.vendor===v),v??'unknown',vendorName(v),now.getTime())),days,conversations,
 choices:[...new Map(sources.map(s=>[s.conversationId,{id:s.conversationId,title:s.conversationTitle}])).values()],observations,
 undated:undated.map(s=>({conversationId:s.conversationId,title:s.conversationTitle,vendor:s.vendor,phase:s.phase,metrics:bucket([s],s.sourceId,'',now.getTime()).metrics}))};
}
