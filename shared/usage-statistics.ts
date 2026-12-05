import type { Vendor } from './types.ts';
/** Gemini and Grok were removed in 3.0.0; their old runs still count under their own name (read-only history). */
export type UsageVendor = Vendor | 'gemini' | 'grok';
/** 4.0.2 B-2: the name the statistics show. 4.x has two API slots (gpt = API_1, claude = API_2); gemini/grok are 3.x records. */
export const usageVendorName = (v: UsageVendor | null): string => v === 'gpt' ? 'APIキー1' : v === 'claude' ? 'APIキー2' : v === 'gemini' ? '旧版の記録（表示対象外）' : v === 'grok' ? '旧版の記録（表示対象外）' : '担当不明';
/** One usage report as recorded by a provider call. */
export type UsageReport = { id:string; requestId:string; scope:string; parentScope:string|null; includesChildren:boolean|null; mode:'delta'|'cumulative'; values:Record<string,number|null> };

export const METRICS = ['input', 'output', 'cacheRead', 'cacheWrite'] as const;
export type Metric = typeof METRICS[number];
export const METRIC_LABELS: Record<Metric,string> = { input:'入力トークン', output:'出力トークン', cacheRead:'キャッシュ読取', cacheWrite:'キャッシュ作成' };
export type UsageSource = {
 sourceId:string; conversationId:string; conversationTitle:string; vendor:UsageVendor|null;
 phase:'council'|'execution'|'review'; startedAt:string|null; finishedAt:string|null;
 status:'ok'|'error'|'stopped'|'running'|'waiting'|'unknown'; attemptCount:number|null; roundKey:string|null;
 usageReports:UsageReport[]; reasons:string[]; invalidUsage?:boolean;
};
export type UsageQuery = {period:'today'|'week'|'month';timeZone:string;vendor?:Vendor;conversationId?:string};
export type Coverage = {subtotal:number|null;known:number;total:number};
export type UsageBucket = {
 key:string;label:string;records:number;attempts:Coverage;rounds:number;durationMs:Coverage;runningMs:Coverage;
 statuses:Record<UsageSource['status'],number>;metrics:Record<Metric,Coverage>;reasons:string[];
};
export type UsageStatistics = {
 generatedAt:string;timeZone:string;fromDate:string;toDate:string;
 summary:Omit<UsageBucket,'metrics'>;
 vendors:UsageBucket[];conversations:Array<UsageBucket & {conversationId:string;vendor:UsageVendor|null}>;
 days:Array<UsageBucket & {date:string;vendor:UsageVendor|null}>;
 choices:Array<{id:string;title:string}>;
 observations:Array<{conversationId:string;title:string;vendor:UsageVendor|null;phase:UsageSource['phase'];startedAt:string|null;reports:Array<{scope:number;parentScope:number|null;includesChildren:boolean|null;mode:'delta'|'cumulative';values:Partial<Record<Metric,number|null>>}>}>;
 undated:Array<{conversationId:string;title:string;vendor:UsageVendor|null;phase:UsageSource['phase'];metrics:Record<Metric,Coverage>}>;
};
