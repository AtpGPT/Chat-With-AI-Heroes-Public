import {confirmedOpenAIModel} from './providers.ts';
import {isModelIdentifier} from './provider-call.ts';
/** Search fee only. Search content is also billed at the model's input token rate. */
export const WEB_SEARCH_PRICE_USD=.01;
export const WEB_SEARCH_PRICING_CHECKED='2026-11-03';
export const WEB_SEARCH_PRICING_RECHECKED='2026-11-04';
export const WEB_SEARCH_PRICING_SOURCES=['https://platform.claude.com/docs/en/agents-and-tools/tool-use/web-search-tool','https://developers.openai.com/api/docs/pricing'] as const;
/** USD / 1M tokens, standard first-party text API. Verified 2026-11-01. No tax or account discounts. */
export const PRICING_CHECKED='2026-11-01';
export const PRICING_SOURCES=[
 'https://developers.openai.com/api/docs/models/gpt-6-luna',
 'https://developers.openai.com/api/docs/models/gpt-5.4-mini',
 'https://platform.claude.com/docs/en/about-claude/pricing',
] as const;
type Price={provider:'openai'|'anthropic';input:number;output:number;cached:number;write:number;long?:{threshold:number;input:number;output:number};/** 4.1.5: the name shown to the user. */label?:string};
export const MODEL_PRICES:Readonly<Record<string,Price>>={
 'gpt-6-luna':{provider:'openai',input:.1,output:.5,cached:.01,write:.125,long:{threshold:272000,input:2,output:1.5},label:'GPT-6 Luna'},
 'gpt-5.4-mini':{provider:'openai',input:.75,output:4.5,cached:.075,write:0,label:'GPT-5.4 mini'},
 'claude-haiku-5-5':{provider:'anthropic',input:.1,output:.5,cached:.01,write:.125,long:{threshold:100000,input:5,output:5},label:'Claude Haiku 5.5'},
 'claude-haiku-4-5-20251001':{provider:'anthropic',input:1,output:5,cached:.1,write:1.25,label:'Claude Haiku 4.5'},
};
export const modelPrice=(model:string):Price|undefined=>{
 const key=confirmedOpenAIModel(model)??model;
 return Object.hasOwn(MODEL_PRICES,key)?MODEL_PRICES[key]:undefined;
};
/**
 * 4.1.5: the model's name for the user. The table first (a dated ID is also looked up without its date), else the
 * provider guessed from the ID's prefix plus the ID as is. Anything that is not a plain model ID gives null.
 */
export function modelDisplayName(model:string|null|undefined):string|null{
 if(typeof model!=='string'||!isModelIdentifier(model))return null;
 const entry=modelPrice(model)??modelPrice(model.replace(/-\d{8}$/,''));
 if(entry?.label)return entry.label;
 if(/^claude/i.test(model))return `Claude（${model}）`;
 if(/^(gpt|chatgpt|o\d)/i.test(model))return `GPT（${model}）`;
 return model;
}
/** Output already includes reported reasoning tokens. Missing usage or unknown IDs are never zero cost. */
export function estimateCost(model:string,raw:unknown):number|null{
 const rate=modelPrice(model);if(!rate||!raw||typeof raw!=='object')return null;
 const u=raw as Record<string,unknown>,number=(v:unknown):v is number=>typeof v==='number'&&Number.isSafeInteger(v)&&v>=0;
 if(!number(u.input)||!number(u.output))return null;
 const searches=u.webSearches??0;if(!number(searches))return null;
 const cached=u.cacheRead??0,write=u.cacheWrite??0;if(!number(cached)||!number(write)||rate.provider==='openai'&&cached+write>u.input)return null;
 const total=rate.provider==='anthropic'?u.input+cached+write:u.input;
 const long=rate.long&&total>rate.long.threshold?rate.long:null,im=long?.input??1,om=long?.output??1;
 const uncached=rate.provider==='openai'?u.input-cached-write:u.input;
 return Number(((uncached*rate.input*im+cached*rate.cached*im+write*rate.write*im+u.output*rate.output*om)/1e6+searches*WEB_SEARCH_PRICE_USD).toFixed(12));
}
export type MonthlyCost={month:string;calls:number;knownUSD:number;unknownPrice:number;unknownUsage:number;checked:string;webSearches?:number;searchUSD?:number};
