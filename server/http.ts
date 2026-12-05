import {UiPreferences} from './ui-preferences.ts';
import {monthlyCost} from './support.ts';
import { createServer, type IncomingMessage, type Server, type ServerResponse, type RequestListener } from "node:http";
import {LocalAuthError,sessionCookie,sessionToken} from './local-auth.ts';
import { existsSync, readFileSync, statSync } from "node:fs";
import { extname, join, relative, resolve, isAbsolute } from "node:path";
import { timingSafeEqual } from "node:crypto";
import type {AccountStorage} from './account-storage.ts';
import type {SessionRole} from './local-auth.ts';
import type { AppContext } from "./app.ts";
import { SettingsError,validateSettings,mergeDeep } from "./config.ts";
import { EngineError } from "./council/engine.ts";
import { COUNCIL_STATE_PREFIX } from "./council/council-runner.ts";
import { INSTRUCTION_STATE_PREFIX } from "./council/instruction-runner.ts";
import { LEGACY_VERIFY_PREFIX } from "./store.ts";
import { buildExport, exportZipName } from "./export/conversation-export.ts";
import { createZip } from "./export/zip.ts";
import { isVendor } from "./util.ts";
import { ManagedPathError } from './paths.ts';
import { readUsageSources } from './statistics/source.ts';
import { aggregateUsage, validUsageQuery } from './statistics/aggregate.ts';
import type { UsageQuery } from '../shared/usage-statistics.ts';

class HttpError extends Error {
  readonly status: number;
  readonly code: string;
  constructor(status: number, code: string, message: string) {
    super(message);
    this.status = status;
    this.code = code;
  }
}

/** A route that answers with a file (export downloads) instead of JSON. */
class RawResponse {
  readonly status: number;
  readonly headers: Record<string, string>;
  readonly body: Buffer;
  constructor(status: number, headers: Record<string, string>, body: Buffer) { this.status = status; this.headers = headers; this.body = body; }
}

type Handler = (ctx: { req: IncomingMessage; res: ServerResponse; params: string[]; query: URLSearchParams; body: any }) => unknown | Promise<unknown>;
type Route = { method: string; pattern: RegExp; handler: Handler };

const MIME: Record<string, string> = {
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".ico": "image/x-icon",
  ".json": "application/json; charset=utf-8",
  ".woff2": "font/woff2",
};

const SECURITY_HEADERS = {
  "x-content-type-options": "nosniff",
  "referrer-policy": "no-referrer",
  "x-frame-options": "DENY",
  "cross-origin-opener-policy": "same-origin",
};

const CSP = "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; connect-src 'self'; font-src 'self' data:; base-uri 'none'; form-action 'none'; frame-ancestors 'none'";

function sendJson(res: ServerResponse, status: number, value: unknown): void {
  const body = JSON.stringify(value);
  res.writeHead(status, { ...SECURITY_HEADERS, "content-type": "application/json; charset=utf-8", "cache-control": "no-store" });
  res.end(body);
}

function safeEqual(a: string, b: string): boolean {
  const x = Buffer.from(a);
  const y = Buffer.from(b);
  return x.length === y.length && timingSafeEqual(x, y);
}

async function readJson(req: IncomingMessage): Promise<any> {
  const type = req.headers["content-type"] ?? "";
  if (!type.includes("application/json")) throw new HttpError(415, "bad_content_type", "JSONで送信してください");
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of req) {
    size += (chunk as Buffer).length;
    if (size > 1024 * 1024) throw new HttpError(413, "too_large", "リクエストが大きすぎます");
    chunks.push(chunk as Buffer);
  }
  const text = Buffer.concat(chunks).toString("utf8");
  if (!text.trim()) return {};
  try {
    return JSON.parse(text);
  } catch {
    throw new HttpError(400, "bad_json", "JSONが不正です");
  }
}

export type HttpOptions = { edition?: string; app: AppContext; token: string; port: number; staticDir: string; workspaces?:AccountStorage; role?:SessionRole };

export function createHttpServer(options:HttpOptions):Server {
 if(!options.workspaces)return createServer(createRequestHandler(options));
 const spaces=options.workspaces,handlers=new Map<AppContext,RequestListener>();
 return createServer((req,res)=>{
  try{const role=spaces.auth.check(sessionToken(req.headers.cookie))?.role??'owner',app=spaces.get(role);
   let handler=handlers.get(app);if(!handler){handler=createRequestHandler({...options,app,role});handlers.set(app,handler);}
   handler(req,res);
  }catch{sendJson(res,503,{error:'保存先を開けません。アプリを再起動し、バックアップの記録を確認してください',code:'workspace_unavailable'});}
 });
}
function createRequestHandler(options:HttpOptions):RequestListener {
  const { app, token, staticDir } = options;
  const edition = options.edition ?? process.env.T3P_EDITION;
  const preferences=new UiPreferences(app.dataDir);
  const routes: Route[] = [];
  const route = (method: string, path: string, handler: Handler) => {
    const pattern = new RegExp("^" + path.replace(/:[a-zA-Z]+/g, "([^/]+)") + "$");
    routes.push({ method, pattern, handler });
  };

  const conversation = (id: string) => {
    const found = app.store.getConversation(id);
    if (!found) throw new HttpError(404, "not_found", "会話が見つかりません");
    return found;
  };

  route('GET','/api/local-auth',({req})=>{const session=app.localAuth.check(sessionToken(req.headers.cookie));return {configured:app.localAuth.configured(),session,stopping:app.loginStopping(),...(session?.role==='owner'?{account:app.localAuth.account()}:{})};});
  for(const action of ['setup','login'] as const)route('POST','/api/local-auth/'+action,({body,res})=>{
    if(app.loginStopping())throw new LocalAuthError('停止処理が終わるまでお待ちください',409);
    const result=action==='setup'?app.localAuth.setup(body.username,body.password,body.remember===true):app.localAuth.login(body.username,body.password,body.remember===true,body.otp);
    res.setHeader('Set-Cookie',sessionCookie(result.token,result.remember));
    return {ok:true,...('recoveryCodes' in result&&'recoveryCode' in result?{recoveryCode:result.recoveryCode,recoveryCodes:result.recoveryCodes}:{})};
  });
  route('POST','/api/local-auth/logout',async({res})=>{res.setHeader('Set-Cookie',sessionCookie(''));await app.logout();return {ok:true};});
  route('POST','/api/local-auth/recover',async({body,res})=>{
    const owner=options.workspaces?.get('owner')??app;
    if(owner.loginStopping())throw new LocalAuthError('停止処理が終わるまでお待ちください',409);
    const codes=app.localAuth.recoverAccount(body.username,body.recoveryCode,body.password);
    res.setHeader('Set-Cookie',sessionCookie(''));await owner.logout();return {ok:true,...codes};
  });
  route('POST','/api/local-auth/password',async({body,res})=>{
    app.localAuth.changePassword(body.currentPassword,body.password,body.otp);res.setHeader('Set-Cookie',sessionCookie(''));await app.logout();return {ok:true};
  });
  route('POST','/api/local-auth/id',async({body,res})=>{app.localAuth.changeId(body.username,body.currentPassword,body.otp);res.setHeader('Set-Cookie',sessionCookie(''));await app.logout();return {ok:true};});
  route('POST','/api/local-auth/totp/start',({body})=>app.localAuth.beginTotp(body.currentPassword));
  route('POST','/api/local-auth/totp/confirm',async({body,res})=>{const codes=app.localAuth.confirmTotp(body.currentPassword,body.otp);res.setHeader('Set-Cookie',sessionCookie(''));await app.logout();return {ok:true,...codes};});
  route('POST','/api/local-auth/totp/disable',async({body,res})=>{app.localAuth.disableTotp(body.currentPassword,body.otp);res.setHeader('Set-Cookie',sessionCookie(''));await app.logout();return {ok:true};});
  route('POST','/api/local-auth/recovery-codes',async({body,res})=>{const codes=app.localAuth.renewRecovery(body.currentPassword,body.otp);res.setHeader('Set-Cookie',sessionCookie(''));await app.logout();return {ok:true,...codes};});
  route('POST','/api/local-auth/delete',async({body,res})=>{if(!options.workspaces)throw new HttpError(409,'unsupported','保存先管理に対応した起動方法で開いてください');await options.workspaces.deleteRegistration(body.currentPassword,body.otp,body.confirmation);res.setHeader('Set-Cookie',sessionCookie(''));return {ok:true};});
  // 4.0.0：APIキーの有無（末尾4文字だけ）と、キーの保存・削除。キーそのものは返さない。
  route('GET','/api/keys',()=>app.keys());
  route('PUT','/api/keys/:vendor',({params,body})=>{
    if(!isVendor(params[0])||!body||typeof body!=='object'||Object.keys(body).some(k=>!['key','confirmation','overwrite','expectedLast4'].includes(k))||(body.key!==null&&typeof body.key!=='string'))throw new HttpError(400,'bad_key','枠とキーを正しく指定してください');
    return app.setKey(params[0],body.key===null||body.key.trim()===''?null:body.key,body);
  });
  route('POST','/api/keys/:vendor/probe',({params})=>{if(!isVendor(params[0]))throw new HttpError(400,'vendor','APIキーを選んでください');return app.probe(params[0]);});
  route('POST','/api/keys/migrate',async({body})=>{await app.migrateKeys(body.confirmed);return {ok:true};});
  route('GET','/api/desktop/storage',()=>app.desktop?app.desktop('storage.info'):({available:false}));
  route('POST','/api/desktop/storage',({body})=>{
    if(!app.desktop)throw new HttpError(409,'desktop_required','保存場所の変更はWindowsポータブル版で行ってください');
    if(app.isBusy())throw new HttpError(409,'busy','実行中の仕事が終わってから変更してください');
    if(!['default','portable','choose'].includes(body.mode))throw new HttpError(400,'storage_mode','保存先を選んでください');
    return app.desktop('storage.change',{mode:body.mode});
  });
  route("GET", "/api/ui-preferences",()=>preferences.read());
  route("PUT", "/api/ui-preferences",({body})=>{try{return preferences.save(body);}catch(e){throw new HttpError(400,"bad_preferences","表示の保存内容を確認してください");}});
  route("GET", "/api/state", () => {app.activate();return app.state();});
  route('GET','/api/diagnostics',async()=>new RawResponse(200,{'content-type':'application/zip','content-disposition':'attachment; filename="Heroes-diagnostics.zip"'},await app.diagnostics()));
  route('GET','/api/monthly-cost',({query})=>{const timeZone=query.get('timeZone')??'UTC';if(!validUsageQuery({period:'month',timeZone}))throw new HttpError(400,'time_zone','タイムゾーンを確認してください');return monthlyCost(app.store,timeZone);});
  route('GET', '/api/usage-statistics', ({query}) => {
    const input={period:query.get('period')??'today',timeZone:query.get('timeZone')??'UTC',...(query.has('vendor')?{vendor:query.get('vendor')}:{}),...(query.has('conversationId')?{conversationId:query.get('conversationId')}: {})} as UsageQuery;
    if([...query.keys()].some(k=>!['period','timeZone','vendor','conversationId'].includes(k)||query.getAll(k).length!==1)||!validUsageQuery(input))throw new HttpError(400,'bad_statistics_query','期間・タイムゾーン・絞り込みを確認してください');
    return aggregateUsage(readUsageSources(app.store),input,new Date());
  });
  route("GET", "/api/conversations", () => app.store.listConversations(200,false));
  route("POST", "/api/conversations", ({ body }) => {
    app.events.emit({ type: "conversations" });
    return app.store.createConversation(typeof body.title === "string" ? body.title.slice(0, 200) : "");
  });
  route("GET", "/api/conversations/:id", ({ params }) => {
    const c = conversation(params[0]!);
    // SPEC v3.0: a 3.0.0 first turn is marked so the screen can tell it from an old 2.17.x Multi record.
    const turns = app.store.listTurns(c.id).map((t) => {
      if (t.mode !== "multi") return t;
      if (app.store.getKv(COUNCIL_STATE_PREFIX + t.id)) return { ...t, council: true, v3: "council" as const };
      if (app.store.getKv(INSTRUCTION_STATE_PREFIX + t.id)) return { ...t, v3: "instruction" as const };
      // 3.0.x 検証結果の解析 (removed in 3.1.0): marked so the screen shows it as an old record.
      if (app.store.getKv(LEGACY_VERIFY_PREFIX + t.id)) return { ...t, v3: "verify" as const };
      return t;
    });
    return { conversation: c, turns, lead: app.engine.lead(c.id), messages: app.store.listMessages(c.id), runs: app.store.conversationRuns(c.id) };
  });
  route("PATCH", "/api/conversations/:id", ({ params, body }) => {
    const c = conversation(params[0]!);
    if (typeof body.title !== "string" || !body.title.trim()) throw new HttpError(400, "bad_title", "タイトルを入力してください");
    app.store.renameConversation(c.id, body.title);
    app.events.emit({ type: "conversations" });
    app.events.emit({ type: "conversation", conversationId: c.id });
    return app.store.getConversation(c.id);
  });
  route("DELETE", "/api/conversations/:id", ({ params }) => {
    const c = conversation(params[0]!);
    if (app.store.runningTurn(c.id) || app.engine.isConversationActive(c.id)) throw new HttpError(409, "busy", "実行中の会話は削除できません。先に停止してください");
    app.store.deleteConversation(c.id);
    app.events.emit({ type: "conversations" });
    return { ok: true };
  });
  route("POST", "/api/conversations/:id/messages", ({ params, body }) => {
    const c = conversation(params[0]!);
    const turn = app.engine.submit(c.id, {
      text: body.text,
      mode: body.mode,
      lead: body.lead,
      deep: body.deep,
      webSearch:body.webSearch,
      reviewer: body.reviewer,
      useKnowledge: false,
      expectedModels:body.expectedModels,
      ...(body.mode === "review" ? { review: body.review } : {}),
    });
    return { turn };
  });
  // SPEC v3.0 D3-02: the user picks the lead after the first turn (null clears it). No AI call.
  route("POST", "/api/conversations/:id/lead", ({ params, body }) => {
    const c = conversation(params[0]!);
    if (!body || typeof body !== "object" || Object.keys(body).some((k) => k !== "lead") || !(body.lead === null || body.lead === "gpt" || body.lead === "claude")) throw new HttpError(400, "bad_lead", "主導にするAIはGPTかClaudeを選んでください");
    return { lead: app.engine.setLead(c.id, body.lead) };
  });
  // SPEC v3.0 §A6: 「実装AI向け指示書を作る」 (2 AI calls, only when pressed).
  route("POST", "/api/conversations/:id/instruction", ({ params, body }) => {
    const c = conversation(params[0]!);
    if (body && typeof body === "object" && Object.keys(body).some((k) => k !== "expectedModels")) throw new HttpError(400, "bad_instruction", "指示書の指定を確認できません");
    return { turn: app.engine.createInstruction(c.id, body?.expectedModels) };
  });
  // SPEC v3.0 §A6: the export is made from the records each time; nothing is written to disk.
  const exportFiles = (id: string) => {
    if(app.store.isConnectionCheck(id))throw new HttpError(404,'not_found','書き出せる会話が見つかりません');
    return buildExport(app.store, id, { splitChars: app.settings.get().export.logSplitChars });
  };
  route("GET", "/api/conversations/:id/export", ({ params }) => {
    const c = conversation(params[0]!);
    return { files: exportFiles(c.id).map((f) => ({ name: f.name, chars: f.text.length })), zipName: exportZipName(c.title, new Date()) };
  });
  route("GET", "/api/conversations/:id/export/zip", ({ params }) => {
    const c = conversation(params[0]!);
    const zip = createZip(exportFiles(c.id).map((f) => ({ name: f.name, data: Buffer.from(f.text, "utf8") })));
    const name = exportZipName(c.title, new Date());
    return new RawResponse(200, { "content-type": "application/zip", "content-disposition": `attachment; filename="export.zip"; filename*=UTF-8''${encodeURIComponent(name)}` }, zip);
  });
  route("GET", "/api/conversations/:id/export/file", ({ params, query }) => {
    const c = conversation(params[0]!);
    const file = exportFiles(c.id).find((f) => f.name === query.get("name"));
    if (!file) throw new HttpError(404, "not_found", "そのファイルはありません");
    return new RawResponse(200, { "content-type": "text/markdown; charset=utf-8", "content-disposition": `attachment; filename="export.md"; filename*=UTF-8''${encodeURIComponent(file.name)}` }, Buffer.from(file.text, "utf8"));
  });
  route("GET", "/api/search", ({ query }) => {
    const q = (query.get("q") ?? "").trim();
    if (!q) return [];
    return app.store.searchConversations(q.slice(0, 200));
  });

  const turnAction = (name: string, fn: (id: string,body:any) => unknown) =>
    route("POST", `/api/turns/:id/${name}`, async ({ params,body }) => {
      return { turn: await fn(params[0]!,body) };
    });
  turnAction("retry", (id,body) => app.engine.retry(id,body.expectedModels));
  turnAction("finish", (id) => app.engine.finish(id));
  route('POST','/api/turns/:id/adopt-review',({params,body})=>{
    const turn=app.store.getTurn(params[0]!);
    if(!body||typeof body!=='object'||Object.keys(body).some(k=>!['finalRevision','finalHash','implementer','expectedModels','acknowledgeOpenIssues'].includes(k)))throw new HttpError(400,'bad_adopt','採用の指定を確認できません');
    return {turn:app.engine.adoptReview(params[0]!,body)};
  });
  turnAction("stop", async (id) => {
    await app.engine.stop(id);
    return app.store.getTurn(id);
  });

  route("GET", "/api/settings", () => app.settings.get());
  route("PUT", "/api/settings", ({ body }) => {
    const current=app.settings.get();validateSettings(mergeDeep(current,body));
    // 4.0.0：接続先・モデルは設定の「AI接続」で選ぶ（CLIのモデル一覧の確認はない）。
    return app.updateSettings(body);
  });
  route('POST','/api/providers/:vendor/enabled',({params,body})=>{
    if(!isVendor(params[0]) || typeof body?.enabled!=='boolean' || Object.keys(body).some(k=>k!=='enabled'))throw new HttpError(400,'bad_provider_toggle','AIとON／OFFを正しく指定してください');
    return app.setProviderEnabled(params[0],body.enabled);
  });

  const indexFile = join(staticDir, "index.html");

  const serveStatic = (req: IncomingMessage, res: ServerResponse, pathname: string) => {
    if (!existsSync(indexFile)) {
      res.writeHead(503, { ...SECURITY_HEADERS, "content-type": "text/html; charset=utf-8" });
      res.end("<!doctype html><meta charset=utf-8><title>Chat With AI Heroes</title><p>画面がビルドされていません。<code>npm run build</code> を実行してから再起動してください。</p>");
      return;
    }
    let file = resolve(staticDir, "." + decodeURIComponent(pathname));
    const rel = relative(staticDir, file);
    if (rel.startsWith("..") || isAbsolute(rel)) file = indexFile;
    if (!existsSync(file) || !statSync(file).isFile()) file = indexFile;
    const isIndex = file === indexFile;
    let body: Buffer | string = readFileSync(file);
    if (isIndex) {
      body = body.toString("utf8").replace("</head>", `<meta name="t3p-token" content="${token}">${edition === 'preview' ? `<meta name="heroes-preview-data" content="${encodeURIComponent(app.dataDir)}">` : ''}</head>`);
    }
    res.writeHead(200, {
      ...SECURITY_HEADERS,
      "content-type": MIME[extname(file)] ?? "application/octet-stream",
      "cache-control": isIndex ? "no-store" : "public, max-age=31536000, immutable",
      ...(isIndex ? { "content-security-policy": CSP } : {}),
    });
    res.end(req.method === "HEAD" ? undefined : body);
  };

  return async (req, res) => {
    try {
      const port=req.socket.localPort??options.port;
      const allowedHosts=new Set([`127.0.0.1:${port}`,`localhost:${port}`,`[::1]:${port}`]);
      const allowedOrigins=new Set([...allowedHosts].map(h=>`http://${h}`));
      const host = req.headers.host ?? "";
      if (!allowedHosts.has(host)) throw new HttpError(421, "bad_host", "このアプリは 127.0.0.1 からのみ利用できます");
      const origin = req.headers.origin;
      if (origin && !allowedOrigins.has(origin)) throw new HttpError(403, "bad_origin", "許可されていない送信元です");
      const url = new URL(req.url ?? "/", `http://${host}`);
      // A tokenless navigation receives only this inert shell. A query token is
      // exclusively an EventSource credential and never unlocks static HTML.
      const headerToken=req.headers['x-t3p-token'];
      if (!url.pathname.startsWith('/api/') && (!token || typeof headerToken!=='string' || !safeEqual(headerToken,token))) {
        if(req.method!=='GET'&&req.method!=='HEAD')throw new HttpError(405,'method','Method not allowed');
        res.writeHead(401,{...SECURITY_HEADERS,'content-type':'text/html; charset=utf-8','cache-control':'no-store','content-security-policy':CSP});
        res.end(req.method==='HEAD'?undefined:'<!doctype html><meta charset="utf-8"><title>Chat With AI Heroes</title><p>アプリから開いてください。</p>');
        return;
      }
      const supplied = (req.headers["x-t3p-token"] as string | undefined) ?? (url.pathname === "/api/events" ? url.searchParams.get("token") ?? "" : "");
      if (!token || !safeEqual(supplied, token)) throw new HttpError(401, "bad_token", "アプリの画面から開いてください（起動トークンが一致しません）");
      if (!url.pathname.startsWith("/api/")) {
        if (req.method !== "GET" && req.method !== "HEAD") throw new HttpError(405, "method", "Method not allowed");
        return serveStatic(req, res, url.pathname);
      }
      const publicAuth=(url.pathname==='/api/ui-preferences'&&['GET','PUT'].includes(req.method??''))||(req.method==='GET'&&url.pathname==='/api/local-auth')||(req.method==='POST'&&['/api/local-auth/setup','/api/local-auth/login','/api/local-auth/recover'].includes(url.pathname));
      const loggedIn=()=>!app.localAuth.configured()||app.localAuth.check(sessionToken(req.headers.cookie))?.role===(options.role??'owner');
      if(!publicAuth&&!loggedIn())throw new HttpError(401,'local_login_required','アプリにログインしてください');
      if (url.pathname === "/api/events" && req.method === "GET") {
        app.events.attach(res,loggedIn);
        return;
      }
      for (const r of routes) {
        if (r.method !== req.method) continue;
        const match = r.pattern.exec(url.pathname);
        if (!match) continue;
        const body = req.method === "GET" || req.method === "DELETE" ? {} : await readJson(req);
        if(!publicAuth&&!loggedIn())throw new HttpError(401,'local_login_required','アプリにログインしてください');
        const result = await r.handler({ req, res, params: match.slice(1).map(decodeURIComponent), query: url.searchParams, body: body ?? {} });
        if (result instanceof RawResponse) { res.writeHead(result.status, { ...SECURITY_HEADERS, "cache-control": "no-store", ...result.headers }); res.end(result.body); return; }
        return sendJson(res, 200, result ?? { ok: true });
      }
      throw new HttpError(404, "not_found", "見つかりません");
    } catch (error) {
      if (res.headersSent) {
        res.end();
        return;
      }
      if (error instanceof HttpError) return sendJson(res, error.status, { error: error.message, code: error.code });
      if(error instanceof LocalAuthError)return sendJson(res,error.status,{error:error.message,code:error.code});
      if (error instanceof EngineError) return sendJson(res, error.status, { error: error.message, code: error.code });
      if (error instanceof ManagedPathError) return sendJson(res,400,{error:error.message,code:'path'});
      if (error instanceof SettingsError) return sendJson(res, 400, { error: error.message, code: "settings" });
      // decodeURIComponent on a malformed escape such as "%E0%A4%A".
      if (error instanceof URIError) return sendJson(res, 400, { error: "URLが不正です", code: "bad_url" });
      console.error("[t3p] 内部エラー", error);
      return sendJson(res, 500, { error: "内部エラーが発生しました", code: "internal" });
    }
  };
}
