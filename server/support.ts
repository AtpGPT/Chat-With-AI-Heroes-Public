import {release,arch} from 'node:os';
import type {Settings} from '../shared/types.ts';
import {modelPrice,estimateCost,PRICING_CHECKED,WEB_SEARCH_PRICE_USD,type MonthlyCost} from '../shared/model-pricing.ts';
import type {Store} from './store.ts';
import {createZip} from './export/zip.ts';
import {redactSecrets} from './redact.ts';
export function monthlyCost(store:Store,timeZone:string,now=new Date()):MonthlyCost{
 const formatter=new Intl.DateTimeFormat('en-CA',{timeZone,year:'numeric',month:'2-digit'});
 const month=(d:Date)=>{const p=formatter.formatToParts(d);return `${p.find(x=>x.type==='year')!.value}-${p.find(x=>x.type==='month')!.value}`;};
 const result:MonthlyCost={month:month(now),calls:0,knownUSD:0,unknownPrice:0,unknownUsage:0,checked:PRICING_CHECKED,webSearches:0,searchUSD:0};
 for(const row of store.db.prepare('SELECT model,usage,call_observation,started_at FROM runs').all()){
  const date=new Date(String(row.started_at));if(!Number.isFinite(date.getTime())||date>now||month(date)!==result.month)continue;
  let observation:any,usage:any;try{observation=JSON.parse(String(row.call_observation));usage=JSON.parse(String(row.usage));}catch{}
  if(observation?.transport!=='api')continue;
  if(Number.isSafeInteger(usage?.webSearches)&&usage.webSearches>=0)result.webSearches!+=usage.webSearches;
  result.calls+=observation.attempts===0?0:1;const model=String(row.model??observation.requestedModel??'');
  if(!modelPrice(model))result.unknownPrice++;else{const cost=estimateCost(model,usage);if(cost===null)result.unknownUsage++;else result.knownUSD+=cost;}
 }result.knownUSD=Number(result.knownUSD.toFixed(12));result.searchUSD=Number((result.webSearches!*WEB_SEARCH_PRICE_USD).toFixed(12));return result;
}
const ERROR_KINDS=new Set(['auth','quota','timeout','stopped','cli_missing','cli_args','empty','unsupported','invalid_output','other','stop_unconfirmed']);
export function diagnosticZip(store:Store,settings:Settings,version:string,secrets:string[]):Buffer{
 const slot=(v:'gpt'|'claude')=>{const s=settings.cli[v];return {enabled:s.enabled,provider:s.provider,model:s.model,maxOutputTokens:s.maxOutputTokens,reasoningEffort:s.reasoningEffort??''};};
 const safe={version,os:{platform:process.platform,release:release(),arch:arch()},settings:{ui:settings.ui,council:settings.council,export:settings.export,cli:{gpt:slot('gpt'),claude:slot('claude'),timeoutSec:settings.cli.timeoutSec}},errors:store.db.prepare("SELECT error_kind,finished_at FROM runs WHERE error_kind IS NOT NULL ORDER BY finished_at DESC LIMIT 20").all().map(r=>({kind:ERROR_KINDS.has(String(r.error_kind))?r.error_kind:'other',time:typeof r.finished_at==='string'&&Number.isFinite(Date.parse(r.finished_at))?r.finished_at:null}))};
 let text=JSON.stringify(safe,null,2);for(const key of secrets.filter(Boolean))text=text.split(key).join('［伏せ字］');text=redactSecrets(text);
 return createZip([{name:'診断.json',data:Buffer.from(text,'utf8')},{name:'診断について.txt',data:Buffer.from('会話本文・APIキー・キーのファイルの場所は含めていません。送る前に内容を確認してください。','utf8')}]);
}
