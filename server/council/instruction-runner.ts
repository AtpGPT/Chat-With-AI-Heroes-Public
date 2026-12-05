/**
 * SPEC v3.0 §A6: 「実装AI向け指示書を作る」. Only when the user presses it. The lead (GPT when no lead is chosen)
 * writes the instruction once and the other AI reviews it once: 2 calls, no automatic retry.
 * The reviewer returns its findings and, when needed, the corrected full text; the app keeps both.
 */
import type { Settings } from "../config.ts";
import type { CallFailure, CallResult } from "../providers/contracts.ts";
import type { Store, Turn } from "../store.ts";
import { head, vendorLabel, type Vendor } from "../util.ts";
import { findPlaceholders, type PlaceholderHit } from "../../shared/review-adopt.ts";
import { extractJson } from "./rounds.ts";
import { redactSecrets } from "../redact.ts";
import { INSTRUCTION_REVIEW_SCHEMA, INSTRUCTION_WRITE_SCHEMA, usesStructuredOpenAI } from './output-schemas.ts';
import { INSTRUCTION_HEADINGS, RETURN_RULE, appDataPathHits, environmentNote, readSections, renderInstruction, sectionProblems, sectionsFromMarkdown, targetLine, type InstructionSections } from "../../shared/instruction-doc.ts";

export { INSTRUCTION_HEADINGS, RETURN_RULE };

/** A review answer that could not be used is also kept as written (masked, capped) for checking later (SPEC v3.1 D31-03). */
const MAX_UNREAD_CHARS = 20000;

export const INSTRUCTION_STATE_PREFIX = "instruction-v3:";
export const INSTRUCTION_MAX_CHARS = 30000;

/** workspace: the conversation's work folder when the instruction was asked for (3.0.1; absent in 3.0.0 plans = none). */
export type InstructionPlan = { formatVersion: 1; author: Vendor; reviewer: Vendor; basis: string; workspace?: string | null };
export type InstructionResult = {
  kind: "instruction";
  formatVersion: 1;
  author: Vendor;
  reviewer: Vendor;
  /** The text to hand to the implementing AI: the reviewer's correction when it gave one, else the author's text. */
  instruction: string;
  /** Numbered acceptance criteria, used again when the verification results come back (SPEC §A7). */
  acceptance: string[];
  checkCommands: string[];
  /** corrected: the reviewer's version is the instruction. rejected (3.0.1): why the reviewer's version was not used. */
  /** unused (4.0.1): why the review could not be used (its answer was cut by the output limit or unreadable); the writer's draft is the instruction. */
  review: { verdict: "ok" | "fix" | "unknown"; issues: string[]; corrected: boolean; rejected?: string[]; unused?: string } | null;
  /** Blanks and placeholders the user should see before exporting (shared/review-adopt.ts), and the app data path (3.0.1). */
  placeholders: PlaceholderHit[];
  failedStep: "write" | "review" | null;
  /** 3.0.1: the section texts the instruction was assembled from, and what is still missing in them. Absent in 3.0.0 results. */
  sections?: InstructionSections;
  structureProblems?: string[];
};

export function instructionSystemPrompt(self: Vendor): string {
  return [
    `あなたは${vendorLabel(self)}です。利用者が別の実装AI（Codex や Claude Code など）に渡す指示書を扱います。`,
    "結論を先に、簡潔で具体的な日本語で書きます。事実・推測・提案を区別し、根拠のない断定をしません。",
    "この話し合いでは読み取りだけを行います。ファイルの変更・コマンドの実行による変更・外部への送信はしません。",
    "利用者が決めていないことを、決めたことにしません。決まっていない点は「未確定：理由」と書きます。",
    "見出し・合格条件の番号・「検証結果の返し方」の文はアプリが組み立てます。あなたは見出しごとの中身だけを書きます。",
  ].join("\n");
}

/** The JSON the writer and the reviewer return for the sections (3.0.1 A-6). */
export const SECTIONS_JSON = '{"purpose":"目的","scope":"範囲（作る・変えるもの）","untouchable":"触らないもの","acceptance":["確かめられる合格条件（番号は付けない）"],"check_commands":["そのまま実行できる検査コマンド"],"test_first":"テストを先に書き、失敗を確かめてから実装する手順","stop_conditions":"止めて利用者に確認する場面"}';

function sectionsGuide(): string[] {
  return [
    `アプリは、あなたが書いた中身から次の見出しの指示書を組み立てます：${INSTRUCTION_HEADINGS.map((h) => `「## ${h}」`).join("、")}。「## 検証結果の返し方」はアプリが次の文を入れるので、書きません：${RETURN_RULE}`,
    "合格条件は1つずつ、確かめられる形で書きます（番号はアプリが付けます）。検査コマンドは、そのまま実行できるコマンドを1つずつ書きます。",
    "各欄の中で改行するときは、JSONの文字列の改行（\\n）として書きます。",
  ];
}

export type BuiltInstruction = { sections: InstructionSections; problems: string[] };

/** Reads the writer's or reviewer's sections: the JSON `sections` (or `corrected_sections`), else the Markdown it wrote. */
export function sectionsOfAnswer(found: { value: Record<string, unknown>; body: string } | null, raw: string, key: "sections" | "corrected_sections"): BuiltInstruction | null {
  const fromJson = found ? readSections(found.value[key]) : null;
  let sections = fromJson;
  let fromMarkdown: string | undefined;
  if (!sections) {
    const markdown = key === "sections" ? (found ? str(found.value.instruction, INSTRUCTION_MAX_CHARS) || found.body : raw.trim()) : (found ? str(found.value.corrected, INSTRUCTION_MAX_CHARS) : "");
    if (!markdown) return null;
    sections = sectionsFromMarkdown(markdown);
    fromMarkdown = markdown;
    // An AI that wrote the Markdown and listed the criteria only in JSON: the list is still the one used everywhere.
    if (!sections.acceptance.length && found && key === "sections") sections.acceptance = strings(found.value.acceptance, 40);
    if (!sections.checkCommands.length && found && key === "sections") sections.checkCommands = strings(found.value.check_commands, 20, 400);
  }
  return { sections, problems: sectionProblems(sections, fromMarkdown) };
}

export function instructionWritePrompt(input: { basis: string; history: string; workspace?: string | null; structured?: boolean }): string {
  return [
    input.history,
    environmentNote(input.workspace ?? null),
    "",
    "# ここまでの結論（アプリが記録から作ったもの）",
    head(input.basis, 20000),
    "",
    "# この依頼でやること：実装AI向け指示書を書く",
    "上の結論をもとに、実装AIに1回貼れば最後まで自分で進められる指示書の中身を、完成形で書きます。利用者が空欄を埋めたり、組み立て直したりしなくてよい形にします。",
    ...sectionsGuide(),
    "テストを先に書き、失敗することを確かめてから実装するよう書きます。止める条件（利用者に確認する場面）を具体的に書きます。",
    "",
    "# 答えの形式",
    input.structured ? "次のJSONだけを返します。利用者への短い説明はmessageに、指示書の中身はsectionsに入れます。コードフェンスや外側の文章は付けません。" : "利用者への短い説明を書いたあと、最後に次のJSONを ```json と ``` で囲んで1つだけ書きます。",
    "```json",
    `{"message":"利用者への短い説明","sections":${SECTIONS_JSON}}`,
    "```",
  ].filter(Boolean).join("\n");
}

export function instructionReviewPrompt(input: { basis: string; author: Vendor; draft: string; workspace?: string | null; sections?: InstructionSections | null; structured?: boolean }): string {
  return [
    environmentNote(input.workspace ?? null),
    "",
    "# ここまでの結論（アプリが記録から作ったもの）",
    head(input.basis, 20000),
    "",
    `# ${vendorLabel(input.author)}が書いた実装AI向け指示書`,
    head(input.draft, INSTRUCTION_MAX_CHARS),
    ...(input.sections ? ["", "# 上の指示書の中身（JSON。直すときはこの形で返す）", "```json", JSON.stringify(sectionsJson(input.sections)), "```"] : []),
    "",
    "# この依頼でやること：指示書を1回だけレビューする",
    "結論と食い違う点、空の欄、確かめられない合格条件、実行できない検査コマンド、空欄や仮の値、実装AIが途中で止まってしまう書き方を探します。",
    ...sectionsGuide(),
    "直す必要があれば、直した中身を corrected_sections に、上と同じ形ですべての欄を書きます。直す必要がなければ corrected_sections は null にします。",
    "",
    "# 答えの形式",
    input.structured ? "次のJSONだけを返します。利用者への短い説明はmessageに入れます。修正が不要ならcorrected_sectionsはnullです。コードフェンスや外側の文章は付けません。" : "利用者への短い説明を書いたあと、最後に次のJSONを ```json と ``` で囲んで1つだけ書きます。",
    "```json",
    `{"message":"利用者への短い説明","verdict":"ok|fix","issues":["指摘"],"corrected_sections":${SECTIONS_JSON}}`,
    "```",
  ].join("\n");
}

const str = (v: unknown, max: number) => (typeof v === "string" ? head(v.trim(), max) : "");
export const sectionsJson = (x: InstructionSections) => ({ purpose: x.purpose, scope: x.scope, untouchable: x.untouchable, acceptance: x.acceptance, check_commands: x.checkCommands, test_first: x.testFirst, stop_conditions: x.stopConditions });

/**
 * The reviewer's version is used only when it is complete; otherwise the draft is, and why is kept (3.0.1 A-6: a review once
 * dropped the headings and the return rule, another turned every newline into the characters \n). Never regenerated.
 */
export function chooseVersion(draft: BuiltInstruction | null, corrected: BuiltInstruction | null): { chosen: BuiltInstruction | null; usedCorrection: boolean; rejected: string[] } {
  if (corrected && !corrected.problems.length) return { chosen: corrected, usedCorrection: true, rejected: [] };
  if (corrected) return { chosen: draft ?? corrected, usedCorrection: !draft, rejected: draft ? corrected.problems : [] };
  return { chosen: draft, usedCorrection: false, rejected: [] };
}

export function placeholdersOf(instruction: string): PlaceholderHit[] {
  // Code blocks are skipped by the blank check, but the app puts the check commands in one: those are checked line by line.
  const lines = instruction.split(/\r?\n/);
  const start = lines.findIndex((l) => /^##\s*検査コマンド/.test(l));
  const commandHits: PlaceholderHit[] = [];
  if (start >= 0) {
    for (let i = start + 1; i < lines.length && !/^##\s/.test(lines[i]!); i++) {
      if (/^\s*```/.test(lines[i]!)) continue;
      for (const h of findPlaceholders(lines[i]!)) commandHits.push({ text: h.text, line: i + 1 });
    }
  }
  return [...findPlaceholders(instruction), ...commandHits, ...appDataPathHits(instruction)];
}
const strings = (v: unknown, n: number, max = 800) => (Array.isArray(v) ? v.map((x) => str(x, max)).filter(Boolean).slice(0, n) : []);

/** Numbered items under 「## 合格条件」 when the AI did not give the list in JSON. */
export function acceptanceFromMarkdown(text: string): string[] {
  const lines = text.split(/\r?\n/);
  const start = lines.findIndex((l) => /^##\s*合格条件/.test(l.trim()));
  if (start < 0) return [];
  const out: string[] = [];
  for (const line of lines.slice(start + 1)) {
    if (/^#{1,2}\s/.test(line.trim())) break;
    const m = /^\s*(\d+)[.)．]\s+(.+)$/.exec(line);
    if (m) out.push(head(m[2]!.trim(), 800));
  }
  return out.slice(0, 40);
}

export type InstructionRunnerContext = {
  store: Store;
  call: (turn: Turn, settings: Settings, vendor: Vendor, round: number, system: string, prompt: string, signal: AbortSignal, outputSchema?: Record<string, unknown>) => Promise<CallResult>;
  history: (turn: Turn, settings: Settings) => string;
  failTurn: (turn: Turn, failures: Array<{ vendor: Vendor; failure: CallFailure }>) => void;
  stopped: (turn: Turn) => void;
  changed: (conversationId: string) => void;
};

export function readInstructionPlan(raw: string | null): InstructionPlan | null {
  try {
    const v = raw ? JSON.parse(raw) : null;
    if (v && v.formatVersion === 1 && (v.author === "gpt" || v.author === "claude") && (v.reviewer === "gpt" || v.reviewer === "claude") && typeof v.basis === "string") return v;
  } catch { /* not a plan */ }
  return null;
}

export class InstructionRunner {
  #ctx: InstructionRunnerContext;
  constructor(ctx: InstructionRunnerContext) { this.#ctx = ctx; }

  async run(turn: Turn, settings: Settings, signal: AbortSignal): Promise<void> {
    const { store } = this.#ctx;
    const plan = readInstructionPlan(store.getKv(INSTRUCTION_STATE_PREFIX + turn.id));
    if (!plan) throw new Error("指示書の準備の記録を読めません");
    const finish = (result: InstructionResult) => {
      store.addMessage({ conversationId: turn.conversationId, turnId: turn.id, round: 2, author: "system", recipient: "user", kind: "instruction_result", body: result.instruction, data: result });
      return result;
    };
    const fail = (step: "write" | "review", failure: CallFailure, vendor: Vendor, partial: { instruction: string; acceptance: string[]; checkCommands: string[]; sections?: InstructionSections; structureProblems?: string[] }) => {
      const result = finish({ kind: "instruction", formatVersion: 1, author: plan.author, reviewer: plan.reviewer, ...partial, review: null, placeholders: partial.instruction ? placeholdersOf(partial.instruction) : [], failedStep: step });
      store.updateTurn(turn.id, { result });
      this.#ctx.failTurn(turn, [{ vendor, failure }]);
    };

    if (signal.aborted) return this.#ctx.stopped(turn);
    const workspace = plan.workspace ?? null;
    const target = targetLine(workspace);
    const assemble = (b: BuiltInstruction | null) => (b ? renderInstruction(b.sections, { title: "実装AI向け指示書", target }) : "");
    const structuredWrite = usesStructuredOpenAI(settings.cli[plan.author]);
    const write = await this.#ctx.call(turn, settings, plan.author, 1, instructionSystemPrompt(plan.author), instructionWritePrompt({ basis: plan.basis, history: this.#ctx.history(turn, settings), workspace, structured: structuredWrite }), signal, structuredWrite ? INSTRUCTION_WRITE_SCHEMA : undefined);
    if (!write.ok) return fail("write", write, plan.author, { instruction: "", acceptance: [], checkCommands: [] });
    const found = extractJson(write.text);
    const draftBuilt = sectionsOfAnswer(found, write.text, "sections");
    const draft = assemble(draftBuilt) || write.text.trim();
    const authorAcceptance = draftBuilt?.sections.acceptance ?? [];
    const checkCommands = draftBuilt?.sections.checkCommands ?? [];
    store.addMessage({ conversationId: turn.conversationId, turnId: turn.id, round: 1, author: plan.author, recipient: plan.reviewer, kind: "instruction_draft", body: draft, data: { parseFallback: !found || !draftBuilt, note: found ? str(found.value.message, 2000) : "", model: write.model, problems: draftBuilt?.problems ?? [] } });
    store.updateTurn(turn.id, { roundsDone: 1 });
    this.#ctx.changed(turn.conversationId);
    const extra = (b: BuiltInstruction | null) => (b ? { sections: b.sections, structureProblems: b.problems } : { structureProblems: ["指示書の中身を読み取れませんでした（形式どおりではありません）。"] });

    if (signal.aborted) { finish({ kind: "instruction", formatVersion: 1, author: plan.author, reviewer: plan.reviewer, instruction: draft, acceptance: authorAcceptance, checkCommands, review: null, placeholders: placeholdersOf(draft), failedStep: "review", ...extra(draftBuilt) }); return this.#ctx.stopped(turn); }
    const structuredReview = usesStructuredOpenAI(settings.cli[plan.reviewer]);
    const review = await this.#ctx.call(turn, settings, plan.reviewer, 2, instructionSystemPrompt(plan.reviewer), instructionReviewPrompt({ basis: plan.basis, author: plan.author, draft, workspace, sections: draftBuilt?.sections ?? null, structured: structuredReview }), signal, structuredReview ? INSTRUCTION_REVIEW_SCHEMA : undefined);
    if (!review.ok) {
      // 4.0.1（George 決定 2026-10-28）：確認役の答えが出力の上限で切れたときは、作成役の初稿を指示書として完成させる。
      if (review.kind !== "stopped" && /stop=max_tokens/.test(review.detail)) {
        const unused = `${vendorLabel(plan.reviewer)}のレビューの回答が出力の上限で切れたため、レビューは使っていません。下は${vendorLabel(plan.author)}の初稿です。`;
        store.addMessage({ conversationId: turn.conversationId, turnId: turn.id, round: 2, author: plan.reviewer, recipient: "user", kind: "instruction_review", body: unused, data: { verdict: "unknown", issues: [], corrected: false, rejected: [], parseFallback: true, unused, model: null } });
        const result = finish({ kind: "instruction", formatVersion: 1, author: plan.author, reviewer: plan.reviewer, instruction: draft, acceptance: authorAcceptance, checkCommands, review: { verdict: "unknown", issues: [], corrected: false, unused }, placeholders: placeholdersOf(draft), failedStep: null, ...extra(draftBuilt) });
        if (signal.aborted) return this.#ctx.stopped(turn);
        store.updateTurn(turn.id, { status: "done", outcome: "answered", roundsDone: 2, result });
        return;
      }
      return fail("review", review, plan.reviewer, { instruction: draft, acceptance: authorAcceptance, checkCommands, ...extra(draftBuilt) });
    }
    const r = extractJson(review.text);
    const correctedBuilt = sectionsOfAnswer(r, review.text, "corrected_sections");
    const verdict = r?.value.verdict === "ok" ? "ok" : r?.value.verdict === "fix" ? "fix" : "unknown";
    const issues = r ? strings(r.value.issues, 20) : [];
    const choice = chooseVersion(draftBuilt, correctedBuilt);
    store.addMessage({ conversationId: turn.conversationId, turnId: turn.id, round: 2, author: plan.reviewer, recipient: "user", kind: "instruction_review", body: r ? str(r.value.message, 4000) || r.body : review.text.trim(), data: { verdict, issues, corrected: choice.usedCorrection, rejected: choice.rejected, parseFallback: !r, model: review.model, ...(!r || choice.rejected.length ? { raw: redactSecrets(head(review.text, MAX_UNREAD_CHARS)) } : {}) } });
    const instruction = assemble(choice.chosen) || draft;
    const unused = r ? undefined : `${vendorLabel(plan.reviewer)}のレビューの回答を読み取れなかったため、レビューは使っていません。下は${vendorLabel(plan.author)}の初稿です。`;
    const result = finish({ kind: "instruction", formatVersion: 1, author: plan.author, reviewer: plan.reviewer, instruction, acceptance: choice.chosen?.sections.acceptance ?? [], checkCommands: choice.chosen?.sections.checkCommands ?? [], review: { verdict, issues, corrected: choice.usedCorrection, ...(choice.rejected.length ? { rejected: choice.rejected } : {}), ...(unused ? { unused } : {}) }, placeholders: placeholdersOf(instruction), failedStep: null, ...extra(choice.chosen) });
    if (signal.aborted) return this.#ctx.stopped(turn);
    store.updateTurn(turn.id, { status: "done", outcome: "answered", roundsDone: 2, result });
  }
}
