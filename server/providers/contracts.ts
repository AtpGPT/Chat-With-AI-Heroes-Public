import type { CliSettings, Vendor } from '../../shared/types.ts';
import type { ProviderActivity, ProviderCallObservation } from '../../shared/provider-call.ts';

export type ErrorKind = 'auth'|'quota'|'timeout'|'stopped'|'cli_missing'|'cli_args'|'empty'|'unsupported'|'invalid_output'|'other';
export type CallSuccess = {ok:true;text:string;usage:unknown;model:string|null;durationMs:number;reportedModels?:string[];activity?:ProviderActivity;observation?:ProviderCallObservation;webSources?:import('../../shared/web-search.ts').WebSource[]};
export type CallFailure = {ok:false;kind:ErrorKind;message:string;detail:string;exitCode:number|null;durationMs:number;processStarted?:boolean;stopConfirmed?:boolean;observation?:ProviderCallObservation;usage?:unknown;stopReason?:'max_tokens'};
export type CallResult = CallSuccess|CallFailure;
export type CallInput = {
  vendor:Vendor;system:string;prompt:string;cli:CliSettings;timeoutMs:number;signal:AbortSignal;
  runtimeDir?:string;purpose?:'research'|'review';targetDir?:string;outputSchema?:Record<string,unknown>;
  webSearch?:{maxUses:number};
};
export type AiCaller=(input:CallInput)=>Promise<CallResult>;

/** Control-flow fact, never a raw provider diagnostic or an inference result. */
export class ProviderStopUnconfirmedError extends Error {
  constructor(){super('Provider subprocess stop not confirmed');this.name='ProviderStopUnconfirmedError';}
}
