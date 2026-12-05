import { existsSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { isAbsolute, join } from "node:path";
import type { Settings, Vendor } from "../../shared/types.ts";
import { keyNameOf } from "../../shared/providers.ts";

/**
 * 4.0.0：APIキーのファイル。1行に1つ `API_1=...` `API_2=...`。キーは設定ファイル・DB・記録・画面に出さない
 * （画面には有無と末尾4文字だけ）。ファイルの場所は設定 cli.keyFile、空ならデータフォルダーの api-keys.txt。
 */
export const KEY_FILE_NAME = "api-keys.txt";
const KEY_RE = /^[A-Za-z0-9_\-]{20,400}$/;
const LINE_RE = /^(API_[12])\s*=\s*(.*)$/;

export function keyFilePath(settings: Settings, dataDir: string): string {
  const configured = settings.cli.keyFile.trim();
  return configured ? configured : join(dataDir, KEY_FILE_NAME);
}

/** Every well-formed `API_n=key` line. Malformed lines are ignored (never echoed). A missing file is no keys. */
export function readKeys(file: string): Map<string, string> {
  const keys = new Map<string, string>();
  if (!existsSync(file)) return keys;
  let text: string;
  try { text = readFileSync(file, "utf8").replace(/^﻿/, ""); } catch { return keys; }
  for (const raw of text.split(/\r?\n/)) {
    const match = LINE_RE.exec(raw.trim());
    if (!match) continue;
    const value = match[2]!.trim().replace(/^["']|["']$/g, "");
    if (KEY_RE.test(value)) keys.set(match[1]!, value);
  }
  return keys;
}

export function keyFor(vendor: Vendor, file: string): string | null {
  return readKeys(file).get(keyNameOf(vendor)) ?? null;
}

export type KeyStatus = { vendor: Vendor; keyName: string; configured: boolean; last4: string | null; unreadable?: boolean };
export function keyStatus(vendor: Vendor, file: string): KeyStatus {
  const key = keyFor(vendor, file);
  return { vendor, keyName: keyNameOf(vendor), configured: key !== null, last4: key ? key.slice(-4) : null };
}

export class KeyError extends Error {}

/** Save (or with null, remove) one slot's key, keeping the other lines. Written atomically. */
export function saveKey(vendor: Vendor, key: string | null, file: string): void {
  if (!isAbsolute(file)) throw new KeyError("キーのファイルの場所は絶対パスで指定してください");
  if (key !== null && !KEY_RE.test(key.trim())) throw new KeyError("APIキーの形式を確認してください（英数字・-・_ の20文字以上）");
  const name = keyNameOf(vendor);
  const lines = existsSync(file) ? readFileSync(file, "utf8").replace(/^﻿/, "").split(/\r?\n/).filter((line) => line.trim() && LINE_RE.exec(line.trim())?.[1] !== name) : [];
  if (key !== null) lines.push(`${name}=${key.trim()}`);
  lines.sort();
  const tmp = `${file}.tmp`;
  writeFileSync(tmp, lines.join("\r\n") + "\r\n", { encoding: "utf8", mode: 0o600 });
  renameSync(tmp, file);
}
