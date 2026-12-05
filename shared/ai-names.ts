/**
 * 4.1.5 作業3：利用者が読む表示でのAIの名前。そのターンの記録に保存されたモデル名から出し、無ければキーの名前
 * （APIキー1／APIキー2）。AIに送る文の名前（API_1・API_2）と、設定・キーの ON/OFF の表示には使わない。
 */
import type { Vendor } from "./types.ts";
import { displayVendorLabel } from "./providers.ts";
import { modelDisplayName } from "./model-pricing.ts";

type RoundRecord = { turnId: string | null; author: string; kind: string; data?: Record<string, any> | null };
type RunRecord = { turnId: string; vendor: Vendor; model: string | null; observation?: { transport?: string } | null };
const VENDORS: readonly Vendor[] = ["gpt", "claude"];

/**
 * The model of each AI in one turn: its last round record's model, else its last run's model. A turn run through the
 * 3.x subscription CLI is an old record: no model names (the key names are kept, as on its read-only card).
 */
export function turnModels(turnId: string | null | undefined, messages: readonly RoundRecord[], runs: readonly RunRecord[] = []): Partial<Record<Vendor, string>> {
  const out: Partial<Record<Vendor, string>> = {};
  if (!turnId || runs.some((r) => r.turnId === turnId && r.observation?.transport === "subscription-cli")) return out;
  for (const vendor of VENDORS) {
    const fromRound = messages.filter((m) => m.turnId === turnId && m.kind === "council_round" && m.author === vendor && modelDisplayName(m.data?.model)).at(-1)?.data?.model;
    const fromRun = runs.filter((r) => r.turnId === turnId && r.vendor === vendor && modelDisplayName(r.model)).at(-1)?.model;
    const model = fromRound ?? fromRun;
    if (typeof model === "string") out[vendor] = model;
  }
  return out;
}

/** Names for the reader. Only when both resolve to the same name is the key number added. */
export function aiDisplayNames(models: Partial<Record<Vendor, string | null | undefined>>): Record<Vendor, string> {
  const named = Object.fromEntries(VENDORS.map((v) => [v, modelDisplayName(models[v])])) as Record<Vendor, string | null>;
  const out = Object.fromEntries(VENDORS.map((v) => [v, named[v] ?? displayVendorLabel(v)])) as Record<Vendor, string>;
  if (named.gpt && named.gpt === named.claude) { out.gpt = `${named.gpt}（キー1）`; out.claude = `${named.claude}（キー2）`; }
  return out;
}

export const turnAiNames = (turnId: string | null | undefined, messages: readonly RoundRecord[], runs: readonly RunRecord[] = []): Record<Vendor, string> =>
  aiDisplayNames(turnModels(turnId, messages, runs));
