import type { Vendor } from "../util.ts";

export type MentionResult =
  | { kind: "none" }
  | { kind: "one"; target: Vendor }
  | { kind: "ambiguous"; targets: Vendor[] };

/**
 * Blank out regions where an @ is not an addressing mention:
 * fenced and inline code, quoted lines, URLs and e-mail addresses.
 */
function maskNonAddressable(text: string): string {
  const blank = (m: string) => m.replace(/[^\n]/g, " ");
  return text
    .replace(/```[\s\S]*?(```|$)/g, blank)
    .replace(/~~~[\s\S]*?(~~~|$)/g, blank)
    .replace(/`[^`\n]*`/g, blank)
    .replace(/^[ \t]*[>＞].*$/gm, blank)
    .replace(/\b(?:https?|ftp|file):\/\/\S+/gi, blank)
    .replace(/[\p{L}\p{N}._%+-]+[@＠][\p{L}\p{N}_-]+(?:\.[\p{L}\p{N}_-]+)+/gu, blank);
}

// 4.0.0: the recipients are the slots @API_1 / @API_2 (also @API1 / @API2). Word boundaries are ASCII-only:
// Japanese has no spaces, so "@API_1図を" is a mention, while "@API_10" and "hi@api_1" are not.
const MENTION_RE = /(^|[^A-Za-z0-9_@＠.])[@＠](?:api_?|キー)([12])(?![A-Za-z0-9_])/giu;
const SLOT_OF: Record<string, Vendor> = { "1": "gpt", "2": "claude" };

/** Find @API_1 / @API_2 used as a one-time recipient. Both at once is ambiguous and must not be sent. */
export function parseMention(text: string): MentionResult {
  const masked = maskNonAddressable(text);
  const found = new Set<Vendor>();
  for (const match of masked.matchAll(MENTION_RE)) {
    found.add(SLOT_OF[match[2]!]!);
  }
  if (found.size === 0) return { kind: "none" };
  if (found.size === 1) return { kind: "one", target: [...found][0]! };
  return { kind: "ambiguous", targets: [...found] };
}
