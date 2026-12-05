import type { Vendor } from '../../shared/types.ts';
import { isModelIdentifier, readActivity, type ProviderCallObservation, type ProviderUsage } from '../../shared/provider-call.ts';
import type { AiCaller, CallFailure, CallInput, CallResult } from './contracts.ts';

/** 4.0.0: the API adapter already reports {input,output,cacheRead,cacheWrite}; anything else stays null. */
export function normalizeProviderUsage(_vendor:Vendor,raw:unknown):ProviderUsage {
  const usage:ProviderUsage={input:null,output:null,cacheRead:null,cacheWrite:null};
  if(!raw||typeof raw!=='object'||Array.isArray(raw))return usage;
  const value=raw as Record<string,unknown>;
  for(const field of Object.keys(usage) as Array<keyof ProviderUsage>){const number=value[field];if(typeof number==='number'&&Number.isSafeInteger(number)&&number>=0)usage[field]=number;}
  return usage;
}

function rejected(kind:CallFailure['kind'],message:string):CallFailure {
  return {ok:false,kind,message,detail:message,exitCode:null,durationMs:0,processStarted:false,stopConfirmed:true};
}

/** One fixed slot, zero automatic retries, and one deadline for the request.
 * Await the adapter's cancellation/cleanup; a timer alone is not proof its process stopped.
 */
export async function runProviderCall(vendor:Vendor,input:CallInput,adapter:AiCaller):Promise<CallResult> {
  const started=performance.now();let attempts:0|1=0;
  const requestedModel=isModelIdentifier(input.cli.model)?input.cli.model:null;
  const observed=(result:CallResult):CallResult=>{
    const reportedModels=result.ok&&Array.isArray(result.reportedModels)&&result.reportedModels.length<=16&&result.reportedModels.every(isModelIdentifier)?[...new Set(result.reportedModels)]:[];
    const activity=result.ok?readActivity(result.activity):undefined;
    const observation:ProviderCallObservation={version:1,transport:'api',requestedModel,reportedModels,modelEvidence:reportedModels.length?'reported':requestedModel?'requested':'unknown',usage:normalizeProviderUsage(vendor,result.usage??null),attempts,retryLimit:0,durationMs:Math.max(0,Math.round(performance.now()-started)),...(activity?{activity}:{})};
    return {...result,observation};
  };
  if(input.signal.aborted)return observed(rejected('stopped','停止しました。'));
  if(input.vendor!==vendor)return observed(rejected('unsupported','選択したAIと接続先が一致しないため送信していません。'));
  if(input.cli.enabled===false)return observed(rejected('unsupported','このAIは設定で無効です。'));
  if(!Number.isSafeInteger(input.timeoutMs)||input.timeoutMs<=0||input.timeoutMs>7200000)return observed(rejected('cli_args','応答の待ち時間が不正です。'));
  if(input.cli.model&&!isModelIdentifier(input.cli.model))return observed(rejected('cli_args','モデルの指定が不正です。'));
  if(input.outputSchema!==undefined&&(!input.outputSchema||typeof input.outputSchema!=='object'||Array.isArray(input.outputSchema)))return observed(rejected('cli_args','出力形式の指定が不正です。'));
  if(!Number.isSafeInteger(input.cli.maxOutputTokens)||input.cli.maxOutputTokens<1)return observed(rejected('cli_args','出力の上限トークン数が不正です。'));
  // Snapshot settings so verification and dispatch cannot select different models or commands.
  const cli={...input.cli};
  const controller=new AbortController();let expired=false;
  const stop=()=>controller.abort();input.signal.addEventListener('abort',stop,{once:true});
  const timer=setTimeout(()=>{expired=true;controller.abort();},input.timeoutMs);
  try {
    attempts=1;
    let result:CallResult;
    try {result=await adapter({...input,cli,signal:controller.signal});}
    catch {result={...rejected('other','AIの接続処理に失敗しました。自動再試行は行いません。')};}
    if(controller.signal.aborted){
      const kind=input.signal.aborted?'stopped':expired?'timeout':'stopped';
      const message=kind==='timeout'?'AIの答えが制限時間に間に合いませんでした。長い回答は設定で待ち時間を延ばし、手動で送り直してください。':'停止しました。';
      result={ok:false,kind,message,detail:'',exitCode:result.ok?0:result.exitCode,durationMs:Math.max(0,Math.round(performance.now()-started)),processStarted:result.ok?true:result.processStarted,stopConfirmed:result.ok?true:result.stopConfirmed,...(result.usage!==undefined?{usage:result.usage}:{})};
    }
    return observed(result);
  } finally {clearTimeout(timer);input.signal.removeEventListener('abort',stop);}
}
