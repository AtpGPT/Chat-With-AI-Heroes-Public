import type { Mode, Vendor } from "../../../shared/types.ts";
import { VENDORS } from "../../../shared/providers.ts";
import { parseMention } from "../../../server/council/mention.ts";

export { parseMention };

export type Destination =
  | { kind: "one"; target: Vendor }
  | { kind: "ambiguous" }
  | { kind: "lead"; lead: Vendor; mode: Mode };

/** Same rule the server applies on submit, so the label always matches where the message will go. */
export function destinationOf(text: string, lead: Vendor, mode: Mode): Destination {
  const mention = parseMention(text);
  if (mention.kind === "one") return { kind: "one", target: mention.target };
  if (mention.kind === "ambiguous") return { kind: "ambiguous" };
  return { kind: "lead", lead, mode };
}

export type MentionRange = { start: number; end: number; vendor: Vendor };

const CANDIDATE_RE = /[@＠](?:api_?|キー)([12])/giu;
const SLOT_OF: Record<string, Vendor> = { "1": "gpt", "2": "claude" };
const HIGHLIGHT_LIMIT = 20000;

/**
 * Character ranges of @API_1 / @API_2 that the server treats as addressing (for highlighting in the composer).
 * Each candidate is checked on its own with parseMention, with every other @ neutralised, so mentions inside
 * code, quotes, URLs and e-mail addresses are skipped exactly as on the server.
 */
export function mentionRanges(text: string): MentionRange[] {
  if (text.length > HIGHLIGHT_LIMIT || !/[@＠]/.test(text)) return [];
  const ranges: MentionRange[] = [];
  for (const match of text.matchAll(CANDIDATE_RE)) {
    const start = match.index ?? 0;
    const isolated = text.replace(/[@＠]/g, (ch: string, offset: number) => (offset === start ? ch : "_"));
    if (parseMention(isolated).kind !== "one") continue;
    ranges.push({ start, end: start + match[0].length, vendor: SLOT_OF[match[1]!]! });
  }
  return ranges;
}

export type MentionQuery = { start: number; end: number; partial: string; options: Vendor[] };

// Same ASCII-only word boundary as the server's MENTION_RE: "図を@" offers suggestions, "hi@" does not.
const TRIGGER_RE = /(^|[^A-Za-z0-9_@＠.])([@＠])([A-Za-z_0-9キー]{0,6})$/u;

/** When the caret sits right after "@" or "@Cl…" at a word start, the suggestions to show. */
export function mentionQuery(text: string, caret: number): MentionQuery | null {
  const before = text.slice(0, caret);
  const match = TRIGGER_RE.exec(before);
  if (!match) return null;
  const partial = match[3]!.toLowerCase();
  const options = VENDORS.filter((vendor) => mentionToken(vendor).slice(1).toLowerCase().startsWith(partial));
  // A fully typed name needs no suggestion, and Enter should send rather than re-insert it.
  if (options.length === 0 || options.some((vendor) => mentionToken(vendor).slice(1).toLowerCase() === partial)) return null;
  const start = caret - match[2]!.length - match[3]!.length;
  return { start, end: caret, partial, options: [...options] };
}

export function mentionToken(vendor: Vendor): string {
  return { gpt: "@キー1", claude: "@キー2" }[vendor];
}
