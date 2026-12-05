/** Safe, provider-neutral facts about one app-level connection attempt. */
export type ProviderUsage = { input:number|null; output:number|null; cacheRead:number|null; cacheWrite:number|null };
export type ProviderCallObservation = {
  version:1;
  /** subscription-cli = 3.x の記録（読むだけ）。api = 4.0.0。 */
  transport:'subscription-cli'|'api';
  requestedModel:string|null;
  reportedModels:string[];
  modelEvidence:'reported'|'requested'|'unknown';
  usage:ProviderUsage;
  /** App adapter attempts, not the CLI's internal model/tool round trips. */
  attempts:0|1;
  retryLimit:0;
  durationMs:number;
  /** What the CLI itself reported about tool use (SPEC §35.3): Codex commands run, or Claude's turn count. Evidence, not proof of which files were read. */
  activity?:ProviderActivity;
};
export type ProviderActivity = { kind:'commands'; count:number; samples:string[] } | { kind:'turns'; count:number };
export const ACTIVITY_SAMPLES=10, ACTIVITY_SAMPLE_CHARS=200;

/** Restore only well-formed activity; anything else is dropped rather than repaired. */
export function readActivity(value:unknown):ProviderActivity|undefined {
  if(!value||typeof value!=='object'||Array.isArray(value))return undefined;
  const v=value as Record<string,any>;
  if(!Number.isSafeInteger(v.count)||v.count<0)return undefined;
  if(v.kind==='turns')return {kind:'turns',count:v.count};
  if(v.kind!=='commands'||!Array.isArray(v.samples)||v.samples.length>ACTIVITY_SAMPLES||v.samples.length>v.count||v.samples.some((s:unknown)=>typeof s!=='string'||s.length>ACTIVITY_SAMPLE_CHARS))return undefined;
  return {kind:'commands',count:v.count,samples:[...v.samples]};
}

export function isModelIdentifier(value:unknown):value is string {
  return typeof value==='string' && /^[\w./:+-]{1,200}$/.test(value) && !/^(?:sk-|sess-|Bearer)/i.test(value);
}

/** Restore only known fields; old/malformed records never acquire invented facts. */
export function readCallObservation(value:unknown):ProviderCallObservation|null {
  if(!value||typeof value!=='object'||Array.isArray(value))return null;
  const v=value as Record<string,any>;
  if(v.version!==1||(v.transport!=='subscription-cli'&&v.transport!=='api')||(v.requestedModel!==null&&!isModelIdentifier(v.requestedModel))||!Array.isArray(v.reportedModels)||v.reportedModels.length>16||!v.reportedModels.every(isModelIdentifier)||new Set(v.reportedModels).size!==v.reportedModels.length)return null;
  const evidence=v.reportedModels.length?'reported':v.requestedModel?'requested':'unknown';
  if(v.modelEvidence!==evidence||![0,1].includes(v.attempts)||v.retryLimit!==0||!Number.isFinite(v.durationMs)||v.durationMs<0||!v.usage||typeof v.usage!=='object'||Array.isArray(v.usage))return null;
  const usage={} as ProviderUsage;
  for(const key of ['input','output','cacheRead','cacheWrite'] as const){const number=v.usage[key];if(number!==null&&(!Number.isSafeInteger(number)||number<0))return null;usage[key]=number;}
  const activity=readActivity(v.activity);
  return {version:1,transport:v.transport,requestedModel:v.requestedModel,reportedModels:[...v.reportedModels],modelEvidence:evidence,usage,attempts:v.attempts,retryLimit:0,durationMs:v.durationMs,...(activity?{activity}:{})};
}
