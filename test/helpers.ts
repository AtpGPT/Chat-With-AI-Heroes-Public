import { chmodSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync, existsSync } from "node:fs";
import { dirname, join, relative, isAbsolute } from "node:path";
import { fileURLToPath } from "node:url";
import { spawn } from "node:child_process";
import type { AiCaller, CallResult } from "../server/providers/contracts.ts";
import { runProviderCall } from "../server/providers/call.ts";
import { API_ERROR_MESSAGES } from "../server/providers/api.ts";

export const FIXTURES = fileURLToPath(new URL("./fixtures/", import.meta.url));
const TEST_TEMP = fileURLToPath(new URL("../.tmp/tests/", import.meta.url));
/** A plan body with every heading the app requires before a plan can become the agreement candidate (SPEC §6.1). */
export function fullPlan(tag:string):string {
 return [tag,...['目的','ゴール（完了条件）','スコープ外','コンポーネント分割','MVP（範囲と合格条件）','本実装','検証コマンド','担当（PM・サブエージェントとモデル・レビュー担当）','リスク','停止条件（利用者に確認する場面）'].map(h=>`## ${h}\n${tag}`)].join('\n');
}
export function councilFixtureReply(text:string,prompt:string):string {
 const target=/# 同意対象（アプリ発行・完全版）\n([^\n]+)/.exec(prompt);
 if(!target)return text;
 try{const body=JSON.parse(text.replace(/^```json\s*\n|\n```$/g,''));const candidate=JSON.parse(target[1]!);
  const preserve=body.fixturePreserveProposal===true;delete body.fixturePreserveProposal;
  if(body.agreement===undefined)body.agreement={candidateId:candidate.id,revision:candidate.revision,hash:candidate.hash,decision:body.agree?'agree':'disagree',blockingIssues:body.agree?[]:body.open_points??[]};
  if(body.agree&&!preserve)body.proposal=candidate.body;
  return JSON.stringify(body);
 }catch{return text;}
}
mkdirSync(TEST_TEMP, { recursive: true });
process.env.TEMP = TEST_TEMP;
process.env.TMP = TEST_TEMP;

export function tempDir(prefix = "t3p-test-"): { path: string; cleanup: () => void } {
  const path = mkdtempSync(join(TEST_TEMP, prefix));
  return { path, cleanup: () => rmSync(path, { recursive: true, force: true }) };
}

/**
 * 4.0.0：偽のAI。旧版の偽CLI（fixtures/fake-ai.mjs）の答え方をそのまま使い、アプリには API の呼び出しと同じ形で返す。
 * fakeCli(dir) は記録の置き場所を決めるだけ（返す gpt／claude は旧版の試験との互換のための目印）。
 */
let currentFakeLog: string | null = null;
export function fakeCli(dir: string): { gpt: string; claude: string; log: string; readLog: () => any[]; readMetadataLog: () => any[] } {
  const log = join(dir, "fake-ai.log");
  currentFakeLog = log;
  return {
    gpt: "fake-api-1",
    claude: "fake-api-2",
    log,
    readLog: () =>
      existsSync(log)
        ? readFileSync(log, "utf8")
            .split("\n")
            .filter(Boolean)
            .map((line) => JSON.parse(line)).filter((entry) => !entry.probe)
        : [],
    readMetadataLog: () => existsSync(log) ? readFileSync(log, "utf8").split("\n").filter(Boolean).map((line) => JSON.parse(line)).filter((entry) => entry.probe) : [],
  };
}

/** Runs the fixture script once per call (stdin = prompt) and turns its output into an API-style result. */
export const fakeAiCaller: AiCaller = (input) => runProviderCall(input.vendor, input, (value) => new Promise<CallResult>((resolve) => {
  const started = performance.now();
  const script = join(FIXTURES, "fake-ai.mjs");
  const env = { ...process.env, FAKE_VENDOR: value.vendor, ...(currentFakeLog ? { FAKE_LOG: currentFakeLog } : {}) };
  const child = spawn(process.execPath, [script, "-p"], { env, stdio: ["pipe", "pipe", "pipe"], windowsHide: true });
  let stdout = "", stderr = "";
  child.stdout.on("data", (d) => (stdout += d));
  child.stderr.on("data", (d) => (stderr += d));
  const abort = () => child.kill();
  value.signal.addEventListener("abort", abort, { once: true });
  child.stdin.end(value.prompt);
  child.on("close", (code) => {
    value.signal.removeEventListener("abort", abort);
    const durationMs = Math.round(performance.now() - started);
    if (value.signal.aborted) return resolve({ ok: false, kind: "stopped", message: "停止しました。", detail: "", exitCode: null, durationMs, processStarted: true, stopConfirmed: true });
    let text = "";
    try {
      if (value.vendor === "gpt") {
        for (const line of stdout.split("\n")) { try { const e = JSON.parse(line); if (e.type === "item.completed" && e.item?.type === "agent_message") text = e.item.text; } catch { /* not an event */ } }
      } else {
        const j = JSON.parse(stdout.trim().split("\n").at(-1) ?? "{}");
        if (j.is_error) text = ""; else text = typeof j.result === "string" ? j.result : "";
      }
    } catch { text = ""; }
    if (code !== 0 || !text) {
      const all = stdout + stderr;
      const kind = /log ?in|Invalid API key/i.test(all) ? "auth" : /usage limit/i.test(all) ? "quota" : code === 0 ? "empty" : "other";
      return resolve({ ok: false, kind, message: API_ERROR_MESSAGES[kind], detail: `${API_ERROR_MESSAGES[kind]} (fake exit=${code})`, exitCode: code, durationMs, processStarted: true, stopConfirmed: true });
    }
    resolve({ ok: true, text, usage: { input: 10, output: 5 }, model: value.cli.model || null, durationMs, reportedModels: value.cli.model ? [value.cli.model] : [] });
  });
}));

export function setEnv(vars: Record<string, string | undefined>): () => void {
  const saved = new Map<string, string | undefined>();
  for (const [key, value] of Object.entries(vars)) {
    saved.set(key, process.env[key]);
    if (value === undefined) delete process.env[key];
    else process.env[key] = value;
  }
  return () => {
    for (const [key, value] of saved) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  };
}

/**
 * Whether a process is still running. On Linux a killed process whose parent is gone can linger as a zombie
 * until init reaps it; a zombie runs no code, so it counts as dead.
 */
export function pidAlive(pid: number): boolean {
  if (process.platform === "linux") {
    try {
      const stat = readFileSync(`/proc/${pid}/stat`, "utf8");
      const state = stat.slice(stat.lastIndexOf(")") + 2, stat.lastIndexOf(")") + 3);
      return state !== "Z" && state !== "X";
    } catch {
      return false;
    }
  }
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === "EPERM";
  }
}

/** A TCP port on 127.0.0.1 that was free a moment ago (the HTTP server needs its port before listening). */
export async function freePort(): Promise<number> {
  const { createServer } = await import("node:net");
  return new Promise((resolve, reject) => {
    const server = createServer();
    server.once("error", reject);
    server.listen(0, "127.0.0.1", () => {
      const address = server.address();
      const port = typeof address === "object" && address ? address.port : 0;
      server.close(() => resolve(port));
    });
  });
}

export async function waitFor<T>(fn: () => T | undefined | null | false, timeoutMs = 15000, label = "condition"): Promise<T> {
  const started = Date.now();
  for (;;) {
    const value = fn();
    if (value) return value;
    if (Date.now() - started > timeoutMs) throw new Error(`timed out waiting for ${label}`);
    await new Promise((r) => setTimeout(r, 25));
  }
}
