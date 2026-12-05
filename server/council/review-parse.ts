import {
  REVIEW_MAX_ISSUES,
  REVIEW_MAX_QUESTIONS,
  REVIEW_MAX_REQUIREMENTS,
  REVIEW_MAX_TEXT_CHARS,
  type IssueSeverity,
  type RequirementCheck,
} from "../../shared/review-loop.ts";

/**
 * 交互レビューの応答を読む（REVIEW-LOOP-SPEC §5）。
 * 案は普通のMarkdown、機械的に読むのは区切りと小さなJSONだけ。読めない場合は ReviewParseError を投げ、
 * 呼び出し側は原文を保存して format_unreadable で止める（自動再試行しない）。
 */
export class ReviewParseError extends Error {
  readonly reason: string;
  constructor(reason: string) {
    super("AIの回答形式を読めませんでした：" + reason);
    this.reason = reason;
  }
}

export type AuthorResponse = { id: string; decision: "accept" | "reject"; reason: string };
/** `questions` are the required ones (the loop waits for the user); `optionalQuestions` are shown with the draft only (SPEC §40.2). */
export type AuthorReply = { draft: string; responses: AuthorResponse[]; questions: string[]; optionalQuestions: string[] };
export type ReviewerCheck = { id: string; result: "resolved" | "still_open" | "withdrawn"; note: string };
export type ReviewerIssue = { severity: IssueSeverity; claim: string; suggestion: string; location: string };
export type ReviewerReply = { requirements: RequirementCheck[]; checks: ReviewerCheck[]; issues: ReviewerIssue[]; questions: string[]; optionalQuestions: string[]; preface: string };

const MARKERS = ["<<<DRAFT>>>", "<<<RESPONSES>>>", "<<<QUESTIONS>>>", "<<<END>>>"] as const;
const MAX_RESPONSES = 100;

function fail(reason: string): never {
  throw new ReviewParseError(reason);
}

function enumValue<T extends string>(value: unknown, allowed: readonly T[], field: string): T {
  if (typeof value !== "string") fail(`${field} が文字列ではありません`);
  const normalized = value.trim().toLowerCase();
  if (!(allowed as readonly string[]).includes(normalized)) fail(`${field} に未知の値があります`);
  return normalized as T;
}

function text(value: unknown, field: string, options: { required?: boolean; max?: number } = {}): string {
  if (value === undefined || value === null) {
    if (options.required) fail(`${field} がありません`);
    return "";
  }
  if (typeof value !== "string") fail(`${field} が文字列ではありません`);
  const trimmed = value.trim();
  if (options.required && !trimmed) fail(`${field} が空です`);
  if (trimmed.length > (options.max ?? REVIEW_MAX_TEXT_CHARS)) fail(`${field} が${options.max ?? REVIEW_MAX_TEXT_CHARS}文字を超えています`);
  return trimmed;
}

function plainObject(value: unknown, field: string): Record<string, unknown> {
  if (!value || typeof value !== "object" || Array.isArray(value)) fail(`${field} がオブジェクトではありません`);
  return value as Record<string, unknown>;
}

/** Section JSON may be wrapped in a code fence; nothing else is tolerated. */
function sectionJson(raw: string, field: string): unknown {
  let body = raw.trim();
  const fenced = /^```(?:json)?\s*\n([\s\S]*?)\n?```$/i.exec(body);
  if (fenced) body = fenced[1]!.trim();
  try {
    return JSON.parse(body);
  } catch {
    fail(`${field} のJSONが不正です`);
  }
}

/**
 * Questions for the user. A plain string (the format before SPEC §40.2) is a required question; an object
 * `{text, required}` says whether the loop must wait for the answer (`required` missing → required, the safe reading).
 */
function questionList(value: unknown, field: string): { required: string[]; optional: string[] } {
  if (value === undefined) return { required: [], optional: [] };
  if (!Array.isArray(value)) fail(`${field} が配列ではありません`);
  if (value.length > REVIEW_MAX_QUESTIONS) fail(`${field} が${REVIEW_MAX_QUESTIONS}件を超えています`);
  const required: string[] = [];
  const optional: string[] = [];
  value.forEach((q, i) => {
    if (q && typeof q === "object" && !Array.isArray(q)) {
      const v = q as Record<string, unknown>;
      const item = text(v.text ?? v.question, `${field}[${i}].text`, { required: true });
      if (v.required !== undefined && typeof v.required !== "boolean") fail(`${field}[${i}].required が真偽値ではありません`);
      (v.required === false ? optional : required).push(item);
      return;
    }
    const item = text(q, `${field}[${i}]`);
    if (item) required.push(item);
  });
  return { required: [...new Set(required)], optional: [...new Set(optional)].filter((q) => !required.includes(q)) };
}

/**
 * 作成担当（初稿・改訂）の応答。
 * @param expectedIds 改訂で渡した指摘ID。初稿では空。返されたIDはこの中に限る（重複・未知IDは読取り不備）。
 */
export function parseAuthorReply(raw: string, options: { initial: boolean; expectedIds: readonly string[] }): AuthorReply {
  if (typeof raw !== "string" || !raw.trim()) fail("応答が空です");
  // 4.0.1（F-C）：構造化出力（JSON の型を API が固定）の答え。区切りの形式はこれに対応しないモデル用に残す。
  if (raw.trimStart().startsWith("{") && !raw.includes(MARKERS[0])) {
    let value: unknown;
    try { value = JSON.parse(raw); } catch { fail("JSONが不正です"); }
    const body = plainObject(value, "作成担当の答え");
    if (typeof body.draft !== "string") fail("draft が文字列ではありません");
    const draft = body.draft.replace(/\s+$/, "");
    if (!draft.trim()) fail("案の本文が空です");
    // 初稿の responses は使わない（指摘がまだ無い）。区切りの形式と違い、JSON では空でないだけで止めない。
    return authorParts(draft, options.initial ? [] : body.responses ?? [], body.questions ?? [], options);
  }
  const positions = MARKERS.map((marker) => {
    const first = raw.indexOf(marker);
    if (first < 0) fail(`区切り ${marker} がありません`);
    if (raw.indexOf(marker, first + marker.length) >= 0) fail(`区切り ${marker} が複数あります`);
    return first;
  });
  for (let i = 1; i < positions.length; i++) if (positions[i]! <= positions[i - 1]!) fail("区切りの順序が不正です");
  const section = (i: number) => raw.slice(positions[i]! + MARKERS[i]!.length, positions[i + 1]!);
  const draft = section(0).replace(/^\s*\n/, "").replace(/\s+$/, "");
  if (!draft.trim()) fail("案の本文が空です");
  return authorParts(draft, sectionJson(section(1), "RESPONSES"), sectionJson(section(2), "QUESTIONS"), options);
}

/** The checks shared by both answer shapes (structured JSON and the delimiter format). */
function authorParts(draft: string, responsesValue: unknown, questionsValue: unknown, options: { initial: boolean; expectedIds: readonly string[] }): AuthorReply {
  if (!Array.isArray(responsesValue)) fail("RESPONSES が配列ではありません");
  if (responsesValue.length > MAX_RESPONSES) fail("RESPONSES が多すぎます");
  if (options.initial && responsesValue.length > 0) fail("初稿の RESPONSES は空配列にしてください");
  const expected = new Set(options.expectedIds);
  const seen = new Set<string>();
  const responses = responsesValue.map((item, i): AuthorResponse => {
    const value = plainObject(item, `RESPONSES[${i}]`);
    const id = text(value.id, `RESPONSES[${i}].id`, { required: true, max: 40 });
    if (!expected.has(id)) fail(`RESPONSES に渡していない指摘ID ${id} があります`);
    if (seen.has(id)) fail(`RESPONSES の指摘ID ${id} が重複しています`);
    seen.add(id);
    const decision = enumValue(value.decision, ["accept", "reject"] as const, `RESPONSES[${i}].decision`);
    const reason = text(value.reason, `RESPONSES[${i}].reason`, { required: decision === "reject" });
    return { id, decision, reason };
  });
  const questions = questionList(questionsValue, "QUESTIONS");
  return { draft, responses, questions: questions.required, optionalQuestions: questions.optional };
}

/** Index of the brace matching the one at `start`, aware of JSON strings; -1 when unbalanced. */
function matchingBrace(source: string, start: number): number {
  let depth = 0;
  let inString = false;
  for (let i = start; i < source.length; i++) {
    const c = source[i]!;
    if (inString) {
      if (c === "\\") i++;
      else if (c === '"') inString = false;
      continue;
    }
    if (c === '"') inString = true;
    else if (c === "{") depth++;
    else if (c === "}") {
      depth--;
      if (depth === 0) return i;
    }
  }
  return -1;
}

/** The last ```json fence; without one, the first `{` to its matching `}` is tried once. */
function reviewerJson(raw: string): { value: unknown; preface: string } {
  const fences = [...raw.matchAll(/```json[ \t]*\r?\n([\s\S]*?)```/gi)];
  const last = fences.at(-1);
  if (last) {
    try {
      return { value: JSON.parse(last[1]!), preface: raw.slice(0, last.index).trim() };
    } catch {
      fail("JSONが不正です");
    }
  }
  const start = raw.indexOf("{");
  if (start < 0) fail("JSONがありません");
  const end = matchingBrace(raw, start);
  if (end < 0) fail("JSONの括弧が閉じていません");
  try {
    return { value: JSON.parse(raw.slice(start, end + 1)), preface: raw.slice(0, start).trim() };
  } catch {
    fail("JSONが不正です");
  }
}

/** レビュー担当の応答。初回は checks を空にする。requirements が空なら根拠のない合格を許さず読取り不備。 */
export function parseReviewerReply(raw: string, options: { firstReview: boolean }): ReviewerReply {
  if (typeof raw !== "string" || !raw.trim()) fail("応答が空です");
  const { value, preface } = reviewerJson(raw);
  const body = plainObject(value, "レビュー結果");
  if (!Array.isArray(body.requirements)) fail("requirements が配列ではありません");
  if (body.requirements.length === 0) fail("requirements が空です（要件確認のない合格は受け付けません）");
  if (body.requirements.length > REVIEW_MAX_REQUIREMENTS) fail(`requirements が${REVIEW_MAX_REQUIREMENTS}件を超えています`);
  const requirements = body.requirements.map((item, i): RequirementCheck => {
    const v = plainObject(item, `requirements[${i}]`);
    return {
      item: text(v.item, `requirements[${i}].item`, { required: true }),
      status: enumValue(v.status, ["verified", "unverified", "violated"] as const, `requirements[${i}].status`),
      note: text(v.note, `requirements[${i}].note`),
    };
  });
  if (!Array.isArray(body.issues)) fail("issues が配列ではありません");
  if (body.issues.length > REVIEW_MAX_ISSUES) fail(`issues が${REVIEW_MAX_ISSUES}件を超えています`);
  const issues = body.issues.map((item, i): ReviewerIssue => {
    const v = plainObject(item, `issues[${i}]`);
    return {
      severity: enumValue(v.severity, ["critical", "important", "minor"] as const, `issues[${i}].severity`),
      claim: text(v.claim, `issues[${i}].claim`, { required: true }),
      suggestion: text(v.suggestion, `issues[${i}].suggestion`),
      location: text(v.location, `issues[${i}].location`),
    };
  });
  const checksValue = body.checks ?? [];
  if (!Array.isArray(checksValue)) fail("checks が配列ではありません");
  if (options.firstReview && checksValue.length > 0) fail("初回レビューの checks は空配列にしてください");
  if (checksValue.length > 100) fail("checks が多すぎます");
  const seen = new Set<string>();
  const checks = checksValue.map((item, i): ReviewerCheck => {
    const v = plainObject(item, `checks[${i}]`);
    const id = text(v.id, `checks[${i}].id`, { required: true, max: 40 });
    if (seen.has(id)) fail(`checks の指摘ID ${id} が重複しています`);
    seen.add(id);
    return {
      id,
      result: enumValue(v.result, ["resolved", "still_open", "withdrawn"] as const, `checks[${i}].result`),
      note: text(v.note, `checks[${i}].note`),
    };
  });
  const questions = questionList(body.questions, "questions");
  // 4.0.1（F-C）：構造化出力では説明文が summary に入る。
  const summary = typeof body.summary === "string" ? body.summary.trim() : "";
  return { requirements, checks, issues, questions: questions.required, optionalQuestions: questions.optional, preface: (preface || summary).slice(0, 4000) };
}
