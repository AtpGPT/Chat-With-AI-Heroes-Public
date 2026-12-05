import type { ApiProvider, Vendor } from "../../shared/types.ts";
import { OPENAI_STRUCTURED_MODELS, vendorLabel, supportsStructuredOutput } from "../../shared/providers.ts";
import { redactSecrets } from "../redact.ts";
import { runProviderCall } from "./call.ts";
import type { AiCaller, CallFailure, CallInput, CallResult, ErrorKind } from "./contracts.ts";
import { keyFor } from "./keys.ts";
import {sanitizeWebSources,supportsWebSearch,type WebSource} from '../../shared/web-search.ts';

/**
 * 4.0.0：AIの呼び出しは API への HTTP 1回だけ（子プロセス・CLI・事前確認なし）。自動の再試行はしない。
 * anthropic は Messages API、openai は Responses API（store:false）。
 * 4.0.1：回答はストリーミング（SSE）で受け取る。一度にまとめて受け取ると、約60秒データが流れない通信が経路の途中で
 * 切られた（2026-10-28 の実測、F-B）。構造化出力（output_config.format）は対応モデルだけに付ける（F-C）。
 */
export type FetchLike = (url: string, init: { method: string; headers: Record<string, string>; body: string; signal: AbortSignal }) => Promise<{ status: number; headers: { get(name: string): string | null }; text(): Promise<string>; body?: ReadableStream<Uint8Array> | null }>;

/**
 * Models documented to accept output_config.format (Claude Platform Docs「Structured outputs」, 2026-10-28):
 * Fable 5/5.1, Mythos 5/5.1/Preview, Opus 4.5–4.8/5/5.5, Sonnet 4.5/4.6/5/5.5, Haiku 4.5/5.5.
 * OpenAI response_format: only OPENAI_STRUCTURED_MODELS (official model pages, 2026-11-01).
 */
export {supportsStructuredOutput} from '../../shared/providers.ts';

export const ANTHROPIC_URL = "https://api.anthropic.com/v1/messages";
export const ANTHROPIC_VERSION = "2023-06-01";
export const OPENAI_URL = "https://api.openai.com/v1/responses";

export const API_ERROR_MESSAGES: Record<ErrorKind, string> = {
  auth: "APIキーが受け付けられませんでした。設定の「AI接続」でキーを確認してください。",
  quota: "利用上限・残高・回数制限に達した可能性があります。接続先のコンソールで確認し、時間をおいて手動で再試行してください。",
  timeout: "AIの答えが制限時間に間に合いませんでした。長い回答は設定で待ち時間を延ばし、手動で送り直してください。",
  stopped: "停止しました。",
  cli_missing: "APIキーが設定されていません。設定の「AI接続」でキーを入れてください。",
  cli_args: "接続先が送信内容を受け付けませんでした。モデル名・出力の上限・推論の強さを確認してください。",
  empty: "応答が空でした。接続先の状態を確認し、新しい入力で手動で再送してください。",
  unsupported: "この接続先・設定には対応していないため送信していません。",
  invalid_output: "応答の形式を読み取れませんでした。接続先・モデルの設定を確認し、新しい入力で手動で再送してください。",
  other: "AIの呼び出しに失敗しました。接続先の状態を確認し、時間をおいて手動で再試行してください。",
};

type Parsed = { text: string; usage: Record<string, number>; model: string | null; stop: string | null; webSources?:WebSource[]; error?:{type:string;message:string}|null };
type Request = { url: string; headers: Record<string, string>; body: Record<string, unknown> };

function failure(kind: ErrorKind, durationMs: number, facts: string, message = API_ERROR_MESSAGES[kind], processStarted = true, usage?: Record<string, number>): CallFailure {
  // 4.0.1（F-F）：失敗でも、接続先が返した使用量は記録する（費用の数え漏れを防ぐ）。
  return { ok: false, kind, message, detail: `${message} (${facts})`, exitCode: null, durationMs, processStarted, stopConfirmed: true, ...(usage && Object.keys(usage).length ? { usage } : {}) };
}

/** HTTP status and the provider's error type → our kinds. The provider's message is kept short and redacted. */
export function classifyHttp(status: number, type: string, message: string): ErrorKind {
  const lower = message.toLowerCase();
  if (status === 401 || type === "authentication_error" || type === "invalid_api_key") return "auth";
  // 4.0.1（F-H）：Console で決めた利用上限は HTTP 400 で返る（"You have reached your specified API usage limits"）。
  if (status === 429 || type === "rate_limit_error" || type === 'rate_limit_exceeded' || type === "insufficient_quota" || lower.includes("credit balance") || lower.includes("quota") || lower.includes("usage limit") || lower.includes("spend limit") || lower.includes("regain access")) return "quota";
  if (type === "overloaded_error" || type === "api_error") return "other";
  if (status === 400 || status === 404 || status === 413 || status === 422) return "cli_args";
  return "other";
}

function messageFor(kind: ErrorKind, status: number): string {
  if (kind === "other" && status >= 500) return "接続先で一時的なエラーが発生しました（混雑など）。時間をおいて手動で再試行してください。";
  if (kind === "other" && status === 403) return "接続先がこのキーでの利用を許可しませんでした。接続先のコンソールで確認してください。";
  if (kind === "cli_args" && status === 404) return "モデルが見つかりません。設定の「AI接続」でモデル名を確認してください。";
  return API_ERROR_MESSAGES[kind];
}

function anthropicRequest(input: CallInput, key: string): Request {
  return {
    url: ANTHROPIC_URL,
    headers: { "x-api-key": key, "anthropic-version": ANTHROPIC_VERSION, "content-type": "application/json" },
    body: {
      model: input.cli.model, max_tokens: input.cli.maxOutputTokens, stream: true, ...(input.system ? { system: input.system } : {}), messages: [{ role: "user", content: input.prompt }],
      ...(input.webSearch?{tools:[{type:'web_search_20250305',name:'web_search',max_uses:input.webSearch.maxUses}]}:{}),
      ...(input.outputSchema && !input.webSearch ? { output_config: { format: { type: "json_schema", schema: input.outputSchema } } } : {}),
    },
  };
}
function anthropicParse(json: any): Parsed {
  const blocks = Array.isArray(json?.content) ? json.content : [];
  const text = blocks.filter((b: any) => b?.type === "text" && typeof b.text === "string").map((b: any) => b.text).join("\n");
  const u = json?.usage ?? {};
  const usage: Record<string, number> = {};
  for (const [from, to] of [["input_tokens", "input"], ["output_tokens", "output"], ["cache_read_input_tokens", "cacheRead"], ["cache_creation_input_tokens", "cacheWrite"]] as const) if (Number.isSafeInteger(u[from]) && u[from] >= 0) usage[to] = u[from];
  searchUsage(usage,u);
  const webSources=sanitizeWebSources(blocks.flatMap((b:any)=>b?.type==='text'?(Array.isArray(b.citations)?b.citations:[]):b?.type==='web_search_tool_result'&&Array.isArray(b.content)?b.content:[]));
  const errors=blocks.filter((b:any)=>b?.type==='web_search_tool_result'&&b.content?.type==='web_search_tool_result_error').length;if(errors)usage.webSearchErrors=errors;
  return { text, usage, model: typeof json?.model === "string" ? json.model : null, stop: typeof json?.stop_reason === "string" ? json.stop_reason : null,...(webSources.length?{webSources}:{}) };
}

function openaiRequest(input: CallInput, key: string): Request {
  return {url:OPENAI_URL,headers:{authorization:`Bearer ${key}`,'content-type':'application/json'},body:{model:input.cli.model,instructions:input.system,input:input.prompt,max_output_tokens:input.cli.maxOutputTokens,stream:true,store:false,...(input.cli.reasoningEffort?{reasoning:{effort:input.cli.reasoningEffort}}:{}),...(input.webSearch?{tools:[{type:'web_search'}],max_tool_calls:input.webSearch.maxUses,include:['web_search_call.action.sources']}:input.outputSchema?{text:{format:{type:'json_schema',name:'t3p_response',strict:true,schema:input.outputSchema}}}:{})}};
}
function openaiParse(json: any): Parsed {
  const output=Array.isArray(json?.output)?json.output:[],parts=output.filter((x:any)=>x?.type==='message').flatMap((x:any)=>Array.isArray(x.content)?x.content:[]);
  const text=parts.filter((p:any)=>p?.type==='output_text'&&typeof p.text==='string').map((p:any)=>citedText(p.text,p.annotations)).join('\n');
  const u=json?.usage??{},usage:Record<string,number>={};setUsage(usage,u,[['input_tokens','input'],['output_tokens','output']]);setUsage(usage,u.input_tokens_details,[['cached_tokens','cacheRead'],['cache_write_tokens','cacheWrite']]);
  const tools=output.filter((x:any)=>x?.type==='web_search_call');if(tools.length)usage.webSearches=new Set(tools.map((t:any,i:number)=>t.id??i)).size;
  const webSources=sanitizeWebSources([...parts.flatMap((p:any)=>Array.isArray(p?.annotations)?p.annotations.filter((a:any)=>a?.type==='url_citation'):[]),...tools.flatMap((t:any)=>Array.isArray(t.action?.sources)?t.action.sources:[])]);
  const refused=parts.some((p:any)=>p?.type==='refusal');
  const stop=refused||json?.incomplete_details?.reason==='content_filter'?'refusal':json?.status==='incomplete'?(json.incomplete_details?.reason==='max_output_tokens'?'max_tokens':'incomplete'):json?.status==='completed'?'completed':null;
  return {text,usage,model:typeof json?.model==='string'?json.model:null,stop,webSources,error:json?.error?{type:String(json.error.code??json.error.type??'unreported'),message:String(json.error.message??'')}:json?.status==='failed'?{type:'api_error',message:''}:null};
}

/** Materialize URL citations as clickable Markdown while the original character offsets are available. */
function citedText(text:string,annotations:unknown):string{
 if(!Array.isArray(annotations))return text;
 const spans=annotations.filter(a=>a?.type==='url_citation'&&Number.isInteger(a.start_index)&&Number.isInteger(a.end_index)&&a.start_index>=0&&a.end_index>=a.start_index&&a.end_index<=text.length).map(a=>({...a,source:sanitizeWebSources([a])[0]})).filter(a=>a.source).sort((a,b)=>b.start_index-a.start_index);
 let right=text.length;for(const a of spans){if(a.end_index>right)continue;const url=a.source!.url.replace(/["\\\u0000-\u0020]/g,(ch:string)=>encodeURIComponent(ch));text=text.slice(0,a.end_index)+`[出典](<${url}>)`+text.slice(a.end_index);right=a.start_index;}return text;
}
function searchUsage(usage:Record<string,number>,raw:any):void{const n=raw?.server_tool_use?.web_search_requests;if(Number.isSafeInteger(n)&&n>=0)usage.webSearches=n;}

/** Server-sent events. Each `data:` payload is JSON (OpenAI ends with `[DONE]`). */
type StreamState = { text: string; usage: Record<string, number>; model: string | null; stop: string | null; error: { type: string; message: string } | null;webSources:WebSource[];toolIds:Set<string>;errorIds:Set<string>;refused:boolean };
const newStream = (): StreamState => ({ text: "", usage: {}, model: null, stop: null, error: null,webSources:[],toolIds:new Set(),errorIds:new Set(),refused:false });
const setUsage = (usage: Record<string, number>, from: any, map: ReadonlyArray<readonly [string, string]>) => { for (const [f, t] of map) if (Number.isSafeInteger(from?.[f]) && from[f] >= 0) usage[t] = from[f]; };
const ANTHROPIC_USAGE = [["input_tokens", "input"], ["output_tokens", "output"], ["cache_read_input_tokens", "cacheRead"], ["cache_creation_input_tokens", "cacheWrite"]] as const;
function anthropicEvent(state: StreamState, json: any): void {
  if (json?.type === "message_start") { state.model = typeof json.message?.model === "string" ? json.message.model : state.model; setUsage(state.usage, json.message?.usage, ANTHROPIC_USAGE);searchUsage(state.usage,json.message?.usage); }
  else if (json?.type === "content_block_delta" && json.delta?.type === "text_delta" && typeof json.delta.text === "string") state.text += json.delta.text;
  else if (json?.type === "message_delta") { if (typeof json.delta?.stop_reason === "string") state.stop = json.delta.stop_reason; setUsage(state.usage, json.usage, ANTHROPIC_USAGE);searchUsage(state.usage,json.usage); }
  else if(json?.type==='content_block_start'){
    const b=json.content_block;if(b?.type==='text'){if(typeof b.text==='string')state.text+=b.text;state.webSources=sanitizeWebSources([...state.webSources,...(Array.isArray(b.citations)?b.citations:[])]);}
    if(b?.type==='web_search_tool_result'){if(Array.isArray(b.content))state.webSources=sanitizeWebSources([...state.webSources,...b.content]);else if(b.content?.type==='web_search_tool_result_error'){state.errorIds.add(String(b.tool_use_id??json.index));state.usage.webSearchErrors=state.errorIds.size;}}
  }
  else if(json?.type==='content_block_delta'&&json.delta?.type==='citations_delta')state.webSources=sanitizeWebSources([...state.webSources,json.delta.citation]);
  else if (json?.type === "error") state.error = { type: String(json.error?.type ?? "unreported"), message: String(json.error?.message ?? "") };
}
function openaiEvent(state: StreamState, json: any): void {
  const r=json?.response;if(r){const p=openaiParse(r);if(p.model)state.model=p.model;Object.assign(state.usage,p.usage);if(p.error)state.error=p.error;
    if(['response.completed','response.incomplete','response.failed'].includes(json.type)){if(Array.isArray(r.output)){state.text=p.text;state.webSources=sanitizeWebSources([...state.webSources,...(p.webSources??[])]);}state.stop=state.refused?'refusal':p.stop;}
  }
  if(json?.type==='response.output_text.delta'&&typeof json.delta==='string')state.text+=json.delta;
  if(json?.type==='response.refusal.delta'||json?.type==='response.refusal.done'){state.refused=true;}
  if(['response.output_item.added','response.output_item.done'].includes(json?.type)&&json.item?.type==='web_search_call'){state.toolIds.add(String(json.item.id??json.output_index));state.usage.webSearches=state.toolIds.size;state.webSources=sanitizeWebSources([...state.webSources,...(Array.isArray(json.item.action?.sources)?json.item.action.sources:[])]);}
  if(json?.type==='response.output_text.annotation.added')state.webSources=sanitizeWebSources([...state.webSources,json.annotation]);
  if(json?.type==='error')state.error={type:String(json.code??json.error?.code??json.error?.type??'unreported'),message:String(json.message??json.error?.message??'')};
}
/** Feed complete `\n\n`-separated events; returns the unfinished tail. */
function feedEvents(buffer: string, onData: (json: any) => void): string {
  const parts = buffer.replace(/\r\n/g, "\n").split("\n\n");
  const rest = parts.pop() ?? "";
  for (const event of parts) {
    const data = event.split("\n").filter((l) => l.startsWith("data:")).map((l) => l.slice(5).trimStart()).join("\n");
    if (!data || data === "[DONE]") continue;
    try { onData(JSON.parse(data)); } catch { /* a malformed event is skipped; the end state decides */ }
  }
  return rest;
}

const PROVIDERS: Record<ApiProvider, { request: (input: CallInput, key: string) => Request; parse: (json: any) => Parsed; event: (state: StreamState, json: any) => void }> = {
  anthropic: { request: anthropicRequest, parse: anthropicParse, event: anthropicEvent },
  openai: { request: openaiRequest, parse: openaiParse, event: openaiEvent },
};

/** One HTTP request. Never retried here; the caller decides. */
export async function callApiOnce(input: CallInput, key: string, fetchImpl: FetchLike): Promise<CallResult> {
  const started = performance.now();
  const ms = () => Math.max(0, Math.round(performance.now() - started));
  const provider = PROVIDERS[input.cli.provider];
  if (!provider) return failure("unsupported", 0, `provider=${String(input.cli.provider)}`, undefined, false);
  if (!input.cli.model) return failure("cli_args", 0, `provider=${input.cli.provider}; model=none`, "モデルが選ばれていません。設定の「AI接続」でモデル名を入れてください。", false);
  if(input.webSearch&&(!Number.isInteger(input.webSearch.maxUses)||input.webSearch.maxUses<1||input.webSearch.maxUses>10))return failure('cli_args',0,'web_search=invalid_limit',undefined,false);
  if(input.webSearch&&!supportsWebSearch(input.cli))return failure('unsupported',0,'web_search=unconfirmed_model',undefined,false);
  if (input.outputSchema && !input.webSearch && !supportsStructuredOutput(input.cli)) return failure("unsupported", 0, `provider=${input.cli.provider}; model=${input.cli.model}; structured=unsupported`, "このモデルでは出力形式の指定（構造化出力）を使えないため送信していません。", false);
  const req = provider.request(input, key);
  let response: Awaited<ReturnType<FetchLike>>;
  try {
    response = await fetchImpl(req.url, { method: "POST", headers: req.headers, body: JSON.stringify(req.body), signal: input.signal });
  } catch (error) {
    if (input.signal.aborted) return failure("stopped", ms(), `provider=${input.cli.provider}; stage=request`);
    const code = (error as { cause?: { code?: string } })?.cause?.code ?? (error as Error)?.name ?? "error";
    return failure("other", ms(), `provider=${input.cli.provider}; stage=network; code=${String(code).replace(/[^\w.-]/g, "_").slice(0, 40)}; ms=${ms()}`, "接続先に届きませんでした（ネットワーク）。接続を確認して、手動で再試行してください。");
  }
  const requestId = (response.headers.get("request-id") ?? response.headers.get("x-request-id") ?? "").replace(/[^\w-]/g, "").slice(0, 80);
  const baseFacts = () => `provider=${input.cli.provider}; model=${input.cli.model}; http=${response.status}; request_id=${requestId || "none"}; ms=${ms()}`;
  const contentType = (response.headers.get("content-type") ?? "").toLowerCase();
  // 4.0.1（F-B）：成功の応答はイベントの流れ（SSE）で少しずつ読む。エラーの応答は従来どおり JSON 1つ。
  if (response.status >= 200 && response.status < 300 && contentType.includes("text/event-stream")) {
    const state = newStream();
    const onData=(json:any)=>{provider.event(state,json);if(!input.webSearch&&state.usage.webSearches===0)delete state.usage.webSearches;};
    let tail = "";
    try {
      if (response.body && typeof response.body.getReader === "function") {
        const reader = response.body.getReader();
        const decoder = new TextDecoder();
        for (;;) {
          const { done, value } = await reader.read();
          if (done) break;
          tail = feedEvents(tail + decoder.decode(value, { stream: true }), onData);
        }
        tail = feedEvents(tail + decoder.decode() + "\n\n", onData);
      } else {
        feedEvents((await response.text()) + "\n\n", onData);
      }
    } catch (error) {
      if (input.signal.aborted) return failure("stopped", ms(), `provider=${input.cli.provider}; stage=stream`, undefined, true, state.usage);
      const code = (error as { cause?: { code?: string } })?.cause?.code ?? (error as Error)?.name ?? "error";
      return failure("other", ms(), `${baseFacts()}; stage=network; code=${String(code).replace(/[^\w.-]/g, "_").slice(0, 40)}; in=${state.usage.input ?? "?"}; out=${state.usage.output ?? "?"}`, "回答の受け取り中に接続が切れました（ネットワーク）。接続を確認して、手動で再試行してください。", true, state.usage);
    }
    if (input.signal.aborted) return failure("stopped", ms(), `provider=${input.cli.provider}; stage=stream`, undefined, true, state.usage);
    if (state.error) {
      const kind = classifyHttp(state.error.type === "overloaded_error" ? 529 : state.error.type === "rate_limit_error" ? 429 : 500, state.error.type, state.error.message);
      const safe = redactSecrets(state.error.message.split(key).join('[REDACTED]')).replace(/\s+/g, " ").slice(0, 200);
      return failure(kind, ms(), `${baseFacts()}; stage=stream; type=${state.error.type.replace(/[^\w-]/g, "_").slice(0, 60)}; message=${safe || "none"}`, kind === "other" ? "接続先で一時的なエラーが発生しました（混雑など）。時間をおいて手動で再試行してください。" : API_ERROR_MESSAGES[kind], true, state.usage);
    }
    if (state.stop === null) return failure("other", ms(), `${baseFacts()}; stage=stream; stop=unreported; in=${state.usage.input ?? "?"}; out=${state.usage.output ?? "?"}`, "回答が最後まで届きませんでした。接続を確認して、手動で再試行してください。", true, state.usage);
    return finishParsed({ text: state.text, usage: state.usage, model: state.model, stop: state.stop,webSources:state.webSources }, input, ms, baseFacts());
  }
  let raw = "";
  try { raw = await response.text(); } catch { if (input.signal.aborted) return failure("stopped", ms(), `provider=${input.cli.provider}; stage=response`); }
  let json: any = null;
  try { json = raw ? JSON.parse(raw) : null; } catch { json = null; }
  const base = baseFacts();
  if (response.status < 200 || response.status >= 300) {
    const type = typeof json?.error?.type === "string" ? json.error.type : typeof json?.error?.code === "string" ? json.error.code : "unreported";
    const providerMessage = typeof json?.error?.message === "string" ? json.error.message : "";
    const kind = classifyHttp(response.status, type, providerMessage);
    const safe = redactSecrets(providerMessage.split(key).join('[REDACTED]')).replace(/\s+/g, " ").slice(0, 200);
    const disabled=input.cli.provider==='anthropic'&&response.status===400&&/web search is not enabled/i.test(providerMessage);
    return failure(kind, ms(), `${base}; type=${type.replace(/[^\w-]/g, "_").slice(0, 60)}; message=${safe || "none"}`, disabled?'接続先の設定で Web検索が無効になっています。接続先のコンソールで確認するか、Web検索を OFF にして送ってください。':messageFor(kind, response.status));
  }
  if (!json || typeof json !== "object") return failure("invalid_output", ms(), `${base}; body=unreadable`);
  return finishParsed(provider.parse(json), input, ms, base);
}

/** The end of one answer, streamed or not. 4.0.1（F-E）：上限で切れた・拒否を、空の判定より先に見る。 */
function finishParsed(parsed: Parsed, input: CallInput, ms: () => number, base: string): CallResult {
  if(!input.webSearch&&parsed.usage.webSearches===0)delete parsed.usage.webSearches;
  const facts = `${base}; stop=${parsed.stop ?? "unreported"}; in=${parsed.usage.input ?? "?"}; out=${parsed.usage.output ?? "?"}`;
  if(parsed.error){const kind=classifyHttp(500,parsed.error.type,parsed.error.message);return failure(kind,ms(),`${facts}; type=${parsed.error.type.replace(/[^\w-]/g,'_').slice(0,60)}`,kind==='other'?'接続先で一時的なエラーが発生しました（混雑など）。時間をおいて手動で再試行してください。':API_ERROR_MESSAGES[kind],true,parsed.usage);}
  if(parsed.stop==='pause_turn')return failure('other',ms(),facts,'検索が長くなり、途中で止まりました。最大検索回数を減らすか、質問を短くして送り直してください。',true,parsed.usage);
  if(parsed.stop==='incomplete')return failure('other',ms(),facts,'回答が最後まで届きませんでした。接続を確認して、手動で再試行してください。',true,parsed.usage);
  if(input.cli.provider==='openai'&&parsed.stop===null)return failure('other',ms(),facts,'回答が最後まで届きませんでした。接続を確認して、手動で再試行してください。',true,parsed.usage);
  if (parsed.stop === "refusal") return failure("other", ms(), facts, "AIが安全上の理由で回答しませんでした。", true, parsed.usage);
  if (parsed.stop === "max_tokens") return {...failure("other", ms(), facts, `回答が出力の上限（${input.cli.maxOutputTokens}トークン）で途中で切れました。設定の「AI接続」で出力の上限を上げてください。`, true, parsed.usage),stopReason:'max_tokens'};
  if (!parsed.text.trim()) return failure("empty", ms(), facts, undefined, true, parsed.usage);
  return { ok: true, text: parsed.text, usage: parsed.usage, model: parsed.model, durationMs: ms(), reportedModels: parsed.model ? [parsed.model] : [],...(parsed.webSources?.length?{webSources:parsed.webSources}:{}) };
}

/** The app's caller: reads the slot's key at send time (so a changed key file is used at once), then one request. */
export function createApiCaller(options: { keyFile?: () => string; getKey?:(vendor:Vendor)=>Promise<string|null>; fetch?: FetchLike }): AiCaller {
  const fetchImpl: FetchLike = options.fetch ?? ((url, init) => fetch(url, init));
  return (input) => runProviderCall(input.vendor, input, async (value) => {
    const key = options.getKey ? await options.getKey(value.vendor) : options.keyFile ? keyFor(value.vendor, options.keyFile()) : null;
    if (!key) return failure("cli_missing", 0, `slot=${vendorLabel(value.vendor)}; key=none`, `${vendorLabel(value.vendor)}のAPIキーが設定されていません。設定の「AI接続」でキーを入れてください。`, false);
    return callApiOnce(value, key, fetchImpl);
  });
}
