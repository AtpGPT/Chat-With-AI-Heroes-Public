/**
 * SPEC §41.2: what a user must acknowledge before adopting a finished review's final draft, in addition to the
 * ledger (open/disputed/violated issues, required questions, an unreviewed final). Shared by the server check and
 * the adoption dialog so both list the same items.
 *
 * Placeholder detection is deliberately modest: a false hit only asks for an acknowledgement, and anything it misses
 * can still be caught by the unverified requirements or the unanswered optional questions.
 */
export type PlaceholderHit = { text: string; line: number };
export type AdoptionRequirement = { item: string; status: string; note: string };
export type AdoptionItems = { requirements: AdoptionRequirement[]; optionalQuestions: string[]; placeholders: PlaceholderHit[] };

const MAX_HITS = 30;
const KEYWORD = /記入|入力|未定|要確認|未確認|ここに|○○|〇〇|XX|TBD|TBA/;
const PATTERNS: Array<{ re: RegExp; keep?: (match: string, inner: string) => boolean }> = [
  // Full-width square brackets are used for blanks in Japanese drafts: ［宛先］, ［ ］.
  { re: /［[^］\n]{0,40}］/g },
  // 【…】 is also a common heading mark (【お知らせ】), so only empty ones or ones that say to fill something in.
  { re: /【([^】\n]{0,40})】/g, keep: (_m, inner) => !inner.trim() || KEYWORD.test(inner) },
  { re: /(?<![一二三四五六七八九十百千万])[○〇●◯□△]{2,}/g },
  // A single 〇 standing for a number in a date, time or amount (11月〇日（〇）〇時、約〇分). Not inside kanji numerals (一〇〇).
  { re: /(?<![一二三四五六七八九十百千〇○])[○〇](?:[年月日時分秒円人名回件枚個歳]|(?=[〜~～]))/g },
  { re: /[（(][○〇][）)]/g },
  // ASCII brackets around a Japanese label ([会社名]); not links, reference links, footnotes or task-list boxes.
  { re: /(?<![\]!\w])\[([^\[\]\n]{1,30})\](?![(\[:])/g, keep: (_m, inner) => /[\u3040-\u30ff\u3400-\u9fff]/.test(inner) },
  { re: /(?<![A-Za-z0-9])X{2,}(?![A-Za-z0-9])/g },
  { re: /[（(]\s*(?:未定|要確認|未確認|仮)\s*[）)]/g },
  { re: /(?<![A-Za-z0-9])(?:TBD|TBA)(?![A-Za-z0-9])/g },
  // {…} that is empty or a short description (not code: no quotes, colons, semicolons, equals, parentheses).
  { re: /\{\{?[^{}\n"':;=()]{0,30}\}\}?/g },
];

/** Code (fenced blocks and inline spans) is blanked out first so braces in code are never taken for blanks. */
function withoutCode(body: string): string {
  return body.replace(/```[\s\S]*?(?:```|$)/g, (m) => m.replace(/[^\n]/g, ' ')).replace(/`[^`\n]*`/g, (m) => ' '.repeat(m.length));
}

export function findPlaceholders(body: string): PlaceholderHit[] {
  if (typeof body !== 'string' || !body) return [];
  const text = withoutCode(body);
  const hits: Array<PlaceholderHit & { index: number }> = [];
  for (const { re, keep } of PATTERNS) {
    for (const m of text.matchAll(re)) {
      if (keep && !keep(m[0], m[1] ?? '')) continue;
      const index = m.index ?? 0;
      if (hits.some((h) => index >= h.index && index < h.index + h.text.length)) continue;
      hits.push({ text: m[0], index, line: text.slice(0, index).split('\n').length });
    }
  }
  return hits.sort((a, b) => a.index - b.index).slice(0, MAX_HITS).map(({ text: t, line }) => ({ text: t, line }));
}

export function reviewAdoptionItems(input: { requirements?: unknown; optionalQuestions?: unknown; finalDraft?: unknown }): AdoptionItems {
  const requirements = (Array.isArray(input.requirements) ? input.requirements : [])
    .filter((r): r is AdoptionRequirement => !!r && typeof r === 'object' && typeof (r as AdoptionRequirement).item === 'string' && ((r as AdoptionRequirement).status === 'unverified' || (r as AdoptionRequirement).status === 'violated'))
    .map((r) => ({ item: r.item, status: r.status, note: typeof r.note === 'string' ? r.note : '' }));
  const optionalQuestions = (Array.isArray(input.optionalQuestions) ? input.optionalQuestions : []).filter((q): q is string => typeof q === 'string' && !!q.trim());
  return { requirements, optionalQuestions, placeholders: findPlaceholders(typeof input.finalDraft === 'string' ? input.finalDraft : '') };
}

export function hasAdoptionItems(items: AdoptionItems): boolean {
  return items.requirements.length > 0 || items.optionalQuestions.length > 0 || items.placeholders.length > 0;
}
