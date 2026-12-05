import { existsSync, mkdirSync, readFileSync, renameSync, rmSync, unlinkSync, writeFileSync } from "node:fs";
import { uptime } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { assertManagedPath } from "./paths.ts";
import {createRequire} from "node:module";
const platformStorage=createRequire(import.meta.url)("../shared/platform-storage.cjs");

/** Repository root (the folder that holds package.json). */
export const APP_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");

import type { CliSettings, Settings } from "../shared/types.ts";
import {REASONING_EFFORTS} from '../shared/models.ts';
import {CLAUDE_REVIEW_EFFORTS,DEFAULT_REVIEW_PRESETS,DEFAULT_REVIEW_PRESET_ID,REVIEW_MAX_PRESETS,REVIEW_PRESET_NAME_MAX,REVIEW_VENDORS,type ReviewPreset,type ReviewRole} from '../shared/review-loop.ts';
import {isModelIdentifier} from '../shared/provider-call.ts';
import {isApiProvider} from '../shared/providers.ts';
import {isAbsolute} from 'node:path';
import {defaultWebSearch,type WebSearchSettings} from '../shared/web-search.ts';

export type { CliSettings, Settings };

const isWindows = process.platform === "win32";

export function defaultSettings(): Settings {
  return {
    webSearch: defaultWebSearch(),
    ui: { theme: "light" },
    port: 4317,
    cli: {
      gpt: { enabled: true, provider: "anthropic", model: "claude-haiku-5-5", maxOutputTokens: 16000 },
      claude: { enabled: true, provider: "anthropic", model: "claude-haiku-4-5-20251001", maxOutputTokens: 16000 },
      timeoutSec: 300,
      keyFile: "",
    },
    council: { maxRounds: 3, continueRounds: 3, historyChars: 12000 },
    kit: { allowedRoots: [] },
    reviewLoop: { presets: structuredClone([...DEFAULT_REVIEW_PRESETS]), defaultPresetId: DEFAULT_REVIEW_PRESET_ID },
    export: { logSplitChars: EXPORT_SPLIT_DEFAULT },
  };
}

/** SPEC v3.0 §A6: long conversation logs are split into files of at most this many characters. */
export const EXPORT_SPLIT_DEFAULT = 200000;

function reviewRoleSetting(value: unknown, field: string): ReviewRole {
  if (!value || typeof value !== "object" || Array.isArray(value)) throw new SettingsError(`${field} を指定してください`);
  const v = value as Record<string, unknown>;
  if (!REVIEW_VENDORS.includes(v.vendor as never)) throw new SettingsError(`${field}.vendor は gpt/claude で指定してください`);
  const model = str(v.model ?? "", `${field}.model`, 100).trim();
  if (model && (!isModelIdentifier(model) || !MODEL_RE.test(model))) throw new SettingsError(`${field}.model に使えない文字があります`);
  const effort = v.reasoningEffort ?? "";
  const allowed: readonly string[] = v.vendor === "claude" ? CLAUDE_REVIEW_EFFORTS : REASONING_EFFORTS;
  if (typeof effort !== "string" || (effort !== "" && !allowed.includes(effort))) throw new SettingsError(`${field}.reasoningEffort に対応しない推論レベルが指定されています`);
  return { vendor: v.vendor as ReviewRole["vendor"], model, reasoningEffort: effort as ReviewRole["reasoningEffort"] };
}

/** 交互レビューのプリセット（REVIEW-LOOP-SPEC §3.4）。保存前に全体を検証し、不正なら既存値を保つ。 */
export function validateReviewLoop(value: unknown): Settings["reviewLoop"] {
  if (value === undefined) return { presets: structuredClone([...DEFAULT_REVIEW_PRESETS]), defaultPresetId: DEFAULT_REVIEW_PRESET_ID };
  if (!value || typeof value !== "object" || Array.isArray(value)) throw new SettingsError("reviewLoop を指定してください");
  const v = value as Record<string, unknown>;
  if (!Array.isArray(v.presets) || v.presets.length < 1 || v.presets.length > REVIEW_MAX_PRESETS) throw new SettingsError(`交互レビューのプリセットは1〜${REVIEW_MAX_PRESETS}件にしてください`);
  const ids = new Set<string>();
  const presets = v.presets.map((raw: unknown, i: number): ReviewPreset => {
    const p = (raw ?? {}) as Record<string, unknown>;
    const field = `reviewLoop.presets[${i}]`;
    const id = str(p.id, `${field}.id`, 40).trim();
    if (!/^[A-Za-z0-9_-]{1,40}$/.test(id)) throw new SettingsError(`${field}.id は英数字・-・_ の1〜40文字にしてください`);
    if (ids.has(id)) throw new SettingsError(`プリセットのID「${id}」が重複しています`);
    ids.add(id);
    const name = str(p.name, `${field}.name`, 200).trim();
    if (name.length < 1 || name.length > REVIEW_PRESET_NAME_MAX) throw new SettingsError(`プリセットの名前は1〜${REVIEW_PRESET_NAME_MAX}文字にしてください`);
    const author = reviewRoleSetting(p.author, `${field}.author`);
    const reviewer = reviewRoleSetting(p.reviewer, `${field}.reviewer`);
    if (author.vendor === reviewer.vendor) throw new SettingsError(`プリセット「${name}」の作成担当とレビュー担当には異なるAIを選んでください`);
    const maxCycles = int(p.maxCycles, `${field}.maxCycles`, 1, 3) as 1 | 2 | 3;
    return { id, name, author, reviewer, maxCycles };
  });
  const defaultPresetId = str(v.defaultPresetId, "reviewLoop.defaultPresetId", 40);
  if (!ids.has(defaultPresetId)) throw new SettingsError("既定のプリセットが一覧にありません");
  return { presets, defaultPresetId };
}

export class SettingsError extends Error {}

const MODEL_RE = /^[\p{L}\p{N}_.:\/-]{0,100}$/u;

function str(value: unknown, field: string, max = 1000): string {
  if (typeof value !== "string") throw new SettingsError(`${field} は文字列で指定してください`);
  if (value.length > max) throw new SettingsError(`${field} が長すぎます`);
  return value;
}

function int(value: unknown, field: string, min: number, max: number): number {
  if (typeof value !== "number" || !Number.isInteger(value) || value < min || value > max) {
    throw new SettingsError(`${field} は ${min}〜${max} の整数で指定してください`);
  }
  return value;
}

function bool(value: unknown, field: string): boolean {
  if (typeof value !== "boolean") throw new SettingsError(`${field} は true/false で指定してください`);
  return value;
}

/** 4.0.0：1つの枠（API_1／API_2）。接続先・モデル・出力の上限。キーはここに入れない（keys.ts）。 */
export function validateCliSettings(value: unknown, field: string): CliSettings {
  const v = (value ?? {}) as Record<string, unknown>;
  if (!isApiProvider(v.provider)) throw new SettingsError(`${field}.provider は anthropic か openai を指定してください`);
  const model = str(v.model ?? "", `${field}.model`, 100).trim();
  if (!MODEL_RE.test(model) || (model && !isModelIdentifier(model))) throw new SettingsError(`${field}.model に使えない文字があります`);
  const maxOutputTokens = int(v.maxOutputTokens, `${field}.maxOutputTokens`, 256, 64000);
  const reasoningEffort = v.reasoningEffort ?? '';
  if (reasoningEffort !== '' && (typeof reasoningEffort !== 'string' || !REASONING_EFFORTS.includes(reasoningEffort as never))) throw new SettingsError(`${field}.reasoningEffort に対応しない推論レベルが指定されています`);
  return { enabled: bool(v.enabled, `${field}.enabled`), provider: v.provider, model, maxOutputTokens, ...(reasoningEffort ? { reasoningEffort: reasoningEffort as CliSettings['reasoningEffort'] } : {}) };
}

function keyFile(value: unknown): string {
  const file = str(value ?? "", "cli.keyFile", 1000).trim();
  if (file && !isAbsolute(file)) throw new SettingsError("cli.keyFile（APIキーのファイル）は絶対パスで指定してください");
  return file;
}

export function isLoopbackHost(hostname: string): boolean {
  const h = hostname.replace(/^\[|\]$/g, "").toLowerCase();
  return h === "localhost" || h === "::1" || /^127(\.\d{1,3}){3}$/.test(h);
}

/** Validate and normalize a full settings object. Throws SettingsError with a Japanese message. */
export function validateSettings(input: unknown): Settings {
  const s = (input ?? {}) as Record<string, any>;
  const c = s.cli ?? {};
  return {
    webSearch: validateWebSearch(s.webSearch),
    ui: { theme: theme(s.ui?.theme) },
    port: int(s.port, "port", 1024, 65535),
    cli: {
      gpt: validateCliSettings(c.gpt, "cli.gpt"),
      claude: validateCliSettings(c.claude, "cli.claude"),
      timeoutSec: int(c.timeoutSec, "cli.timeoutSec", 30, 7200),
      keyFile: keyFile(c.keyFile),
    },
    council: {
      maxRounds: int(s.council?.maxRounds, "council.maxRounds", 1, 3),
      continueRounds: int(s.council?.continueRounds, "council.continueRounds", 1, 3),
      historyChars: int(s.council?.historyChars, "council.historyChars", 0, 200000),
    },
    kit: { allowedRoots: [] },
    reviewLoop: validateReviewLoop(s.reviewLoop),
    export: { logSplitChars: int(s.export?.logSplitChars ?? EXPORT_SPLIT_DEFAULT, "export.logSplitChars", 20000, 2000000) },
  };
}

export function validateWebSearch(value:unknown):WebSearchSettings{
 if(value===undefined)return defaultWebSearch();
 if(!value||typeof value!=='object'||Array.isArray(value))throw new SettingsError('Web検索の設定を確認してください');
 const v=value as any;
 return {enabled:bool(v.enabled,'webSearch.enabled'),rounds:{round0:bool(v.rounds?.round0,'webSearch.rounds.round0'),round1:bool(v.rounds?.round1,'webSearch.rounds.round1'),round2:bool(v.rounds?.round2,'webSearch.rounds.round2'),single:bool(v.rounds?.single,'webSearch.rounds.single')},maxUses:int(v.maxUses,'webSearch.maxUses',1,10),sourcesOpen:bool(v.sourcesOpen,'webSearch.sourcesOpen')};
}

function theme(value: unknown): "dark" | "light" {
  if (value !== "dark" && value !== "light") throw new SettingsError("ui.theme は dark/light で指定してください");
  return value;
}

/** Deep-merge a partial object onto a base; arrays are replaced, not merged. */
export function mergeDeep<T>(base: T, patch: unknown): T {
  if (patch === undefined) return base;
  if (Array.isArray(base) || Array.isArray(patch) || typeof base !== "object" || base === null || typeof patch !== "object" || patch === null) {
    return patch as T;
  }
  const out: Record<string, unknown> = { ...(base as Record<string, unknown>) };
  for (const [key, value] of Object.entries(patch as Record<string, unknown>)) {
    if (key === "__proto__" || key === "constructor" || key === "prototype") continue;
    out[key] = key in out ? mergeDeep(out[key], value) : value;
  }
  return out as T;
}

/**
 * 3.0.0 で外した機能の設定（SPEC v3.0 §9）。読み込みでは使わず、保存するときも消さずにそのまま書き戻す。
 * 上位の項目名と、cli の中の項目名。
 */
export const LEGACY_SETTING_KEYS = ["obsidian", "knowledge", "kit"] as const;
export const LEGACY_CLI_KEYS = ["gemini", "grok", "allowUnverifiedAuth"] as const;

function legacySections(saved: unknown): { top: Record<string, unknown>; cli: Record<string, unknown> } {
  const top: Record<string, unknown> = {}, cli: Record<string, unknown> = {};
  if (!saved || typeof saved !== "object" || Array.isArray(saved)) return { top, cli };
  const v = saved as Record<string, any>;
  for (const key of LEGACY_SETTING_KEYS) if (key in v) top[key] = v[key];
  if (v.cli && typeof v.cli === "object" && !Array.isArray(v.cli)) for (const key of LEGACY_CLI_KEYS as readonly string[]) if (key in v.cli) cli[key] = v.cli[key];
  return { top, cli };
}

export class SettingsStore {
  readonly file: string;
  #current: Settings;
  #legacy: { top: Record<string, unknown>; cli: Record<string, unknown> } = { top: {}, cli: {} };

  constructor(dataDir: string) {
    assertManagedPath(dataDir,dataDir);
    mkdirSync(dataDir, { recursive: true });
    this.file = join(dataDir, "settings.json");
    assertManagedPath(this.file,dirname(this.file));
    this.#current = this.#load();
  }

  get(): Settings {
    return this.#current;
  }

  /** Apply a partial update, validate the whole result, then persist atomically. */
  update(patch: unknown): Settings {
    const next = validateSettings(mergeDeep(this.#current, patch));
    const tmp = this.file + ".tmp";
    assertManagedPath(this.file,dirname(this.file));
    assertManagedPath(tmp,dirname(this.file));
    const written = { ...next, ...this.#legacy.top, cli: { ...this.#legacy.cli, ...next.cli } };
    writeFileSync(tmp, JSON.stringify(written, null, 2), "utf8");
    renameSync(tmp, this.file);
    this.#current = next;
    return next;
  }

  #load(): Settings {
    const defaults = defaultSettings();
    if (!existsSync(this.file)) return defaults;
    try {
      const saved = JSON.parse(readFileSync(this.file, "utf8"));
      this.#legacy = legacySections(saved);
      // v2.17 made light the default for new installs; existing settings keep the dark look they had.
      if (saved?.ui?.theme === undefined) defaults.ui.theme = "dark";
      return validateSettings(mergeDeep(defaults, saved));
    } catch (error) {
      // A broken settings file must not silently reset the user's choices: keep it and refuse to start.
      throw new SettingsError(`設定ファイルを読み込めません（${this.file}）：${error instanceof SettingsError ? error.message : "JSONまたはファイル形式を確認してください"}`);
    }
  }
}

/**
 * One running app per data folder. A second start (e.g. double-clicking start.cmd) must not touch the
 * database, because startup marks running turns as interrupted. Returns a release function.
 */
export function acquireDataLock(dataDir: string, strictApi=false): () => void {
  assertManagedPath(dataDir,dataDir);
  mkdirSync(dataDir, { recursive: true });
  const file = join(dataDir, "app.lock");
  assertManagedPath(file,dataDir);
  const mine = JSON.stringify({ pid: process.pid, boot: bootTime() });
  for (let attempt = 0; attempt < 2; attempt++) {
    try {
      writeFileSync(file, mine, { flag: "wx" });
      return () => {
        try {
          if (readFileSync(file, "utf8") === mine) unlinkSync(file);
        } catch {
          // Already gone.
        }
      };
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error;
      const holder = readLock(file);
      // A pid from before the last reboot may now belong to an unrelated process.
      const sameBoot = holder.boot === null || Math.abs(holder.boot - bootTime()) < 120_000;
      if (holder.pid !== null && (strictApi || holder.pid !== process.pid) && (strictApi || sameBoot) && processAlive(holder.pid)) {
        throw new DataLockedError(holder.pid, file);
      }
      // Stale lock from a crashed run or an earlier boot.
      rmSync(file, { force: true });
    }
  }
  throw new Error(`ロックファイルを作成できません：${file}`);
}

function bootTime(): number {
  return Date.now() - uptime() * 1000;
}

function readLock(file: string): { pid: number | null; boot: number | null } {
  let text = "";
  try {
    text = readFileSync(file, "utf8").trim();
  } catch {
    return { pid: null, boot: null };
  }
  try {
    const parsed = JSON.parse(text);
    if (typeof parsed === "number") return { pid: Number.isInteger(parsed) && parsed > 0 ? parsed : null, boot: null };
    const pid = Number.isInteger(parsed?.pid) && parsed.pid > 0 ? parsed.pid : null;
    return { pid, boot: typeof parsed?.boot === "number" ? parsed.boot : null };
  } catch {
    return { pid: null, boot: null };
  }
}

export class DataLockedError extends Error {
  readonly pid: number;
  readonly file: string;
  constructor(pid: number, file: string) {
    super(`同じデータフォルダーで既に起動しています（PID ${pid}）`);
    this.pid = pid;
    this.file = file;
  }
}

function processAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === "EPERM";
  }
}

export function resolveDataDir(): string {
  return platformStorage.resolveLocation().dataDir;
}
