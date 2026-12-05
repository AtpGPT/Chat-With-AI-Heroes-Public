import {displayVendorLabel as vendorLabel, vendorLabel as promptVendorLabel} from '../../shared/providers.ts';
/**
 * SPEC v3.0 §A6: the Markdown files of one conversation, made by the app from its own records (no AI call).
 * Every file is passed through the masking (server/redact.ts) before it leaves the app; that is a best effort, not a
 * guarantee. Nothing is written to the app's data folder or to the work folder: the files are only returned.
 */
import { LEGACY_VERIFY_PREFIX, type Store, type Turn, type Message } from "../store.ts";
import { councilAnswerView, councilView, councilResultText as rankedResultText, type CouncilResult, type TallyItem } from "../../shared/council.ts";
import {webSourcesText,messagesWebSourcesText} from '../../shared/web-search.ts';
import type { ReviewLoopState } from "../../shared/review-loop.ts";
import { REVIEW_STOP_LABELS } from "../../shared/review-loop.ts";
import { splitTrailingControl } from "../../shared/fallback-text.ts";
import { redactSecrets } from "../redact.ts";
import { head, isVendor, type Vendor } from "../util.ts";
import { REVIEW_STATE_PREFIX, readReviewState, ledgerCounts } from "../council/review-loop.ts";
import type { InstructionResult } from "../council/instruction-runner.ts";
import { RETURN_RULE } from "../../shared/instruction-doc.ts";
import { COUNCIL_LEAD_PREFIX } from "../council/council-runner.ts";
import { turnAiNames } from "../../shared/ai-names.ts";
import type { Run } from "../../shared/types.ts";

export type ExportFile = { name: string; text: string };

export const EXPORT_NAMES = {
  conclusion: "結論.md",
  instruction: "実装AI向け指示書.md",
  summary: "会話ログ_要点.md",
  full: "会話ログ_全文.md",
} as const;

/** Round names of a first turn: 3.1.0 (data.format 2) and the 3.0.x ones of old records. */
const ROUND_NAMES: Record<number, string> = { 0: "独立の答え", 1: "採否", 2: "直し" };
const OLD_ROUND_NAMES: Record<number, string> = { 0: "独立意見", 1: "採否", 2: "多角度の案", 3: "最大5案に絞る" };

function stamp(iso: string): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso;
  const p = (n: number) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}`;
}

const who = (author: string) => (author === "user" ? "あなた" : author === "system" ? "アプリ" : isVendor(author) ? vendorLabel(author) : author);

/** Body for reading: control JSON (```json blocks and trailing control objects) is taken out (§A6 「処理用のJSONは外す」). */
export function readableBody(text: string): string {
  const withoutFences = text.replace(/```json\s*\n[\s\S]*?```/gi, "").trim();
  return splitTrailingControl(withoutFences).body.trim();
}

function isLegacy(turn: Turn, store: Store): boolean {
  return (turn.mode === "multi" && !store.getKv("council-v3:" + turn.id) && !store.getKv("instruction-v3:" + turn.id) && !store.getKv(LEGACY_VERIFY_PREFIX + turn.id)) || (turn.purpose === "plan" && turn.mode !== "review");
}

function itemLines(items: TallyItem[], withNote = false, label = vendorLabel): string[] {
  // A 3.0.x item may be a 「同じ」 match or carry a 条件つき mark; both are written as recorded.
  return items.map((i) => `- ${i.text}（${label(i.by)}の${i.id}${i.sameAs?.length ? `・${i.sameAs.join("・")}と同じ` : ""}${i.conditional ? "・条件つき" : ""}）${withNote && i.note ? `：${i.judgedBy ? label(i.judgedBy) + "「" : "「"}${i.note}」` : ""}`);
}

/** 「深く」 or 「標準」 for a 3.1.0 first turn; 3.0.x results are old records. */
function councilLabel(r: CouncilResult): string {
  return r.formatVersion === 2 ? (r.deep ? "深く" : "標準") : "旧版の記録・3.0.x";
}

function reviewState(store: Store, turn: Turn): ReviewLoopState | null {
  try { return readReviewState(store.getKv(REVIEW_STATE_PREFIX + turn.id)); } catch { return null; }
}

type Collected = {
  title: string;
  turns: Turn[];
  messages: Message[];
  council: { turn: Turn; result: CouncilResult } | null;
  review: { turn: Turn; state: ReviewLoopState } | null;
  adopted: Message | null;
  instruction: { turn: Turn; result: InstructionResult; message: Message } | null;
  lead: Vendor | null;
  runs: Run[];
};

const KEY_NAMES = (): Record<Vendor, string> => ({ gpt: vendorLabel("gpt"), claude: vendorLabel("claude") });
/** 4.1.5: the model names of a first turn for the reader; 3.0.x and old CLI records keep the key names. */
function councilNames(c: Pick<Collected, "messages" | "runs">, turnId: string): Record<Vendor, string> {
  const result = c.messages.find((m) => m.turnId === turnId && m.kind === "council_result")?.data as CouncilResult | undefined;
  if (result?.kind === "council" && result.formatVersion !== 2) return KEY_NAMES();
  return turnAiNames(turnId, c.messages, c.runs);
}

function collect(store: Store, conversationId: string): Collected {
  const conversation = store.getConversation(conversationId);
  const turns = store.listTurns(conversationId);
  const messages = store.listMessages(conversationId);
  const lastCouncil = [...messages].reverse().find((m) => m.kind === "council_result" && (m.data as CouncilResult | undefined)?.kind === "council");
  const councilTurn = lastCouncil ? turns.find((t) => t.id === lastCouncil.turnId) : undefined;
  const reviewTurn = [...turns].reverse().find((t) => t.mode === "review" && t.purpose === "discuss" && reviewState(store, t)?.drafts.length);
  const adopted = [...messages].reverse().find((m) => m.kind === "conclusion" && m.data?.source === "user_adopted_review_loop") ?? null;
  const lastInstruction = [...messages].reverse().find((m) => m.kind === "instruction_result" && (m.data as InstructionResult | undefined)?.instruction);
  const instructionTurn = lastInstruction ? turns.find((t) => t.id === lastInstruction.turnId) : undefined;
  const leadRaw = store.getKv(COUNCIL_LEAD_PREFIX + conversationId);
  return {
    title: conversation?.title ?? "",
    turns,
    messages,
    council: lastCouncil && councilTurn ? { turn: councilTurn, result: lastCouncil.data as CouncilResult } : null,
    review: reviewTurn ? { turn: reviewTurn, state: reviewState(store, reviewTurn)! } : null,
    adopted,
    instruction: lastInstruction && instructionTurn ? { turn: instructionTurn, result: lastInstruction.data as InstructionResult, message: lastInstruction } : null,
    lead: isVendor(leadRaw) ? leadRaw : null,
    runs: store.conversationRuns(conversationId),
  };
}

/** forAi: 結論.md as the instruction writer's material keeps the AI names API_1・API_2 (4.1.5 does not change what the AI sees). */
export function conclusionMarkdown(c: Collected, now: Date, label = vendorLabel, forAi = false): string {
  const lines: string[] = [`# 結論：${c.title || "（無題の会話）"}`, "", `作成：${stamp(now.toISOString())}（このアプリが会話の記録から作りました。AIは呼んでいません）`, ""];
  const users = c.messages.filter((m) => m.kind === "user");
  lines.push("## 依頼と目的", users[0] ? `- 最初の依頼：${head(users[0].body, 2000)}` : "- （依頼の記録がありません）");
  for (const m of users.slice(1, 20)) lines.push(`- その後の入力（${stamp(m.createdAt)}）：${head(m.body.replace(/\s+/g, " "), 300)}`);
  lines.push("");
  const council = c.council?.result;
  if (council?.formatVersion === 2) {
    lines.push(rankedResultText(council, forAi ? { gpt: label("gpt"), claude: label("claude") } : councilNames(c, c.council!.turn.id)).replace(/^#/gm, "##"));
  } else {
    lines.push(council ? "## 推奨（3.0.x の記録：「同じ」の対応づけと条件つきを含む）" : "## 話し合いの結果");
    if (!council) lines.push("- 1回目の話し合いの記録がありません。");
    else if (!council.tally.tableOk) lines.push(`- 表を作れませんでした（${council.failedRound !== null ? `第${council.failedRound}回で止まり、採否の回までそろっていません` : "形式どおりに読めない回答がありました"}）。各AIの答えは会話ログを見てください。`);
    else if (!council.tally.recommended.length) lines.push("- 推奨はありませんでした。");
    else lines.push(...itemLines(council.tally.recommended, true, label));
    if (council?.tally.tableOk) for (const note of councilAnswerView(council.tally, c.council!.turn.participants, {gpt:label("gpt"),claude:label("claude")}).unreadableNotes) lines.push(`- 注意：${note}`);
  }
  lines.push("", "## 決めたこと");
  lines.push(`- 主導：${c.lead ? `${label(c.lead)}（あなたが選択）` : "未選択"}`);
  if (c.adopted) lines.push(`- 採用した最終案：交互レビューの第${c.adopted.data?.finalRevision ?? "?"}版（あなたが採用。${stamp(c.adopted.createdAt)}）`);
  else if (c.review) lines.push(`- 交互レビューの最終案：第${c.review.state.drafts.at(-1)!.revision}版（まだ採用していません）`);
  lines.push(`- 実装AI向け指示書：${c.instruction ? `作成済み（${stamp(c.instruction.message.createdAt)}、${label(c.instruction.result.author)}が書き、${label(c.instruction.result.reviewer)}がレビュー）` : "未作成"}`);
  const finalDraft = c.adopted?.body ?? c.review?.state.drafts.at(-1)?.body;
  if (finalDraft) lines.push("", "### 最終案の本文", "", finalDraft.trim());
  lines.push("", "## 未決定・相違点");
  const open: string[] = [];
  if (council?.tally.tableOk && council.formatVersion !== 2) {
    if (council.tally.partial.length) open.push("### 条件つき（相手が条件つき採用）", ...itemLines(council.tally.partial, true, label));
    if (council.tally.rejected.length) open.push("### 意見が割れた（相手が不採用）", ...itemLines(council.tally.rejected, true, label));
    if (council.tally.unjudged.length) open.push("### 判定なし・読めなかった", ...itemLines(council.tally.unjudged, false, label));
  }
  if (council?.formatVersion === 2 && council.tally.tableOk && (council.tally.partial.length || council.tally.rejected.length || council.tally.unjudged.length)) {
    open.push(councilView(council)?.conclusion ? "- 条件つき・不採用・判定なしの候補とその理由は、上の「結論以外の候補」と「議論の内容」のTier2・Tier3を確認してください。" : "- 条件つき・不採用・判定なしの候補とその理由は、上の「議論の内容」のTier2・Tier3を確認してください。");
  }
  if (c.review) {
    const issues = c.review.state.issues.filter((i) => !["resolved", "withdrawn"].includes(i.status));
    if (issues.length) open.push("### 交互レビューで残った指摘", ...issues.map((i) => `- [${i.severity}・${i.status}] ${i.claim}${i.suggestion ? `（提案：${i.suggestion}）` : ""}`));
  }
  lines.push(...(open.length ? open : ["- 記録された未決定・相違点はありません。"]));
  lines.push("", "## 次にやること");
  if (c.instruction) lines.push("1. 「実装AI向け指示書.md」をそのまま、あなたが契約している実装AIに貼ります。", `2. 実装AIが返した結果を、${c.lead ? "この会話" : "主導を選んでから、この会話"}の入力欄にそのまま貼ります。主導が次の指示を書きます。実装AIには次のように返してもらいます：${RETURN_RULE}`);
  else if (!c.lead && council) lines.push("1. 結果を確認し、主導にするAIを選びます（または続けて質問します）。", "2. 方針が決まったら「実装AI向け指示書を作る」を押します。");
  else lines.push("1. 方針が決まったら「実装AI向け指示書を作る」を押します。");
  lines.push("", "## 前提と未確認の点");
  const assumptions: string[] = [];
  if (council?.formatVersion === 2 && council.roundsDone.includes(2)) assumptions.push("- 各AIの「自分が主導なら」は、第2回（直し）の答えにあります（会話ログ_全文.md）。4.1.4以降は結論・進め方・最初に確かめること・前提・やらないこと・相手から取り入れる点の6項目です。");
  if (c.review) {
    for (const r of c.review.state.requirements.filter((x) => x.status !== "verified")) assumptions.push(`- 交互レビューで未確認の要件：${r.item}（${r.status === "violated" ? "満たしていない" : "未確認"}）`);
    for (const q of [...c.review.state.questions, ...(c.review.state.optionalQuestions ?? [])]) assumptions.push(`- 未回答の質問：${q}`);
  }
  lines.push(...(assumptions.length ? assumptions : ["- 記録された前提・未確認の点はありません。"]));
  return redactSecrets(lines.join("\n")) + "\n";
}

export const UNREVIEWED_NOTE = "> 注意：この指示書は、もう一方のAIのレビューを受けていません（途中で止まりました）。渡す前に内容を確かめてください。";

export function instructionMarkdown(c: Collected): string | null {
  if (!c.instruction) return null;
  const r = c.instruction.result;
  // SPEC §A6: the lead writes and the other AI reviews once. A draft whose review did not happen says so in the file.
  const unreviewed = r.failedStep || !r.review ? `${UNREVIEWED_NOTE}\n\n` : "";
  return redactSecrets(unreviewed + instructionNotes(r) + r.instruction.trim()) + "\n";
}

/** 3.0.1 (SPEC v3.0.1 §A6): a reviewer's version that was not used, and what is still missing, are written into the file too. */
export function instructionNotes(r: { review?: { rejected?: string[]; issues?: string[]; unused?: string } | null; structureProblems?: string[] }): string {
  const lines: string[] = [];
  if (r.review?.unused) lines.push(`> 注意：${r.review.unused}`);
  if (r.review?.rejected?.length) lines.push(`> 注意：レビュー役の直した版は形式を満たさないため使っていません（${r.review.rejected.join(" ")}）。レビューの指摘（未反映）：${(r.review.issues ?? []).join("／") || "なし"}`);
  if (r.structureProblems?.length) lines.push(`> 注意：そのまま渡せない所があります：${r.structureProblems.join(" ")}`);
  return lines.length ? lines.join("\n>\n") + "\n\n" : "";
}

function turnLabel(store: Store, turn: Turn, messages: Message[]): string {
  if (isLegacy(turn, store)) return "旧版（2.17.x）の記録";
  if (store.getKv("instruction-v3:" + turn.id)) return "実装AI向け指示書の作成";
  if (store.getKv(LEGACY_VERIFY_PREFIX + turn.id)) return "旧版の記録（3.0.x の検証結果の解析）";
  if (turn.mode === "multi") {
    const r = messages.find((m) => m.kind === "council_result")?.data as CouncilResult | undefined;
    return `話し合い（主導なし${r ? `・${councilLabel(r)}` : ""}）`;
  }
  if (turn.mode === "review") return turn.purpose === "plan" ? "交互レビューの最終案の採用" : `交互レビュー（${vendorLabel(turn.lead)}が書く）`;
  return `1通の回答（${vendorLabel(turn.target ?? turn.lead)}）`;
}

export function summaryMarkdown(store: Store, c: Collected): string {
  const lines: string[] = [`# 会話ログ（要点）：${c.title || "（無題の会話）"}`, "", "各入力の結論と採否、最終案、相違点だけをまとめています。全文は「会話ログ_全文.md」にあります。", ""];
  c.turns.forEach((turn, index) => {
    const own = c.messages.filter((m) => m.turnId === turn.id);
    const user = own.find((m) => m.kind === "user" || m.kind === "verify_submission");
    lines.push(`## ${index + 1}. ${stamp(turn.createdAt)} ${turnLabel(store, turn, own)}`);
    if (user) lines.push(`- あなた：${head(user.body.replace(/\s+/g, " "), 400)}`);
    const council = own.find((m) => m.kind === "council_result")?.data as CouncilResult | undefined;
    if (council) {
      const names = councilNames(c, turn.id);
      if (council.formatVersion === 2) lines.push(rankedResultText(council, names).replace(/^#/gm, "###"));
      else {
        if (!council.tally.tableOk) lines.push("- 推奨：表を作れませんでした。");
        else lines.push(`- 推奨：${council.tally.recommended.map((r) => r.text).join("／") || "なし"}`);
        if (council.tally.partial.length) lines.push(`- 条件つき：${council.tally.partial.map((r) => r.text).join("／")}`);
        if (council.tally.rejected.length) lines.push(`- 意見が割れた：${council.tally.rejected.map((r) => r.text).join("／")}`);
        if (council.tally.unjudged.length) lines.push(`- 判定なし・読めなかった：${council.tally.unjudged.length}件`);
      }
      // Per judging AI, from the app's count (only verdicts on a real partner ID count), so the numbers match the card.
      if (council.tally.tableOk && council.formatVersion === 2) for (const v of turn.participants) {
        const by = (list: TallyItem[]) => list.filter((x) => x.judgedBy === v).length;
        const unread = council.tally.unreadable?.[v] ?? 0;
        lines.push(`- ${names[v]}の採否：採用${by(council.tally.recommended)}・条件つき${by(council.tally.partial)}・不採用${by(council.tally.rejected)}${unread ? `・数えなかった${unread}` : ""}`);
      }
      if (council.failedRound !== null) lines.push(`- 第${council.failedRound}回で止まりました（それまでの結果）。`);
    }
    const answer = own.find((m) => m.kind === "answer");
    if (answer) lines.push(`- ${who(answer.author)}の回答：${head(readableBody(answer.body).replace(/\s+/g, " "), 600)}`);
    if (turn.mode === "review" && turn.purpose === "discuss") {
      const state = reviewState(store, turn);
      const summary = own.filter((m) => m.kind === "review_summary").at(-1);
      if (state?.drafts.length) {
        const counts = ledgerCounts(state);
        lines.push(`- 最終案：第${state.drafts.at(-1)!.revision}版（${summary?.data?.reason ? REVIEW_STOP_LABELS[summary.data.reason as keyof typeof REVIEW_STOP_LABELS] ?? summary.data.reason : "途中"}）`);
        lines.push(`- 残った指摘：重大${counts.openBlocking}件・対立${counts.disputed}件・軽微${counts.minor}件`);
      }
    }
    const instruction = own.find((m) => m.kind === "instruction_result")?.data as InstructionResult | undefined;
    if (instruction) lines.push(`- 指示書：${vendorLabel(instruction.author)}が書き、${vendorLabel(instruction.reviewer)}がレビュー（${instruction.review?.corrected ? "レビューで直した版" : instruction.review?.rejected?.length ? "レビュー役の直した版は形式を満たさないため使っていません" : "直しなし"}・合格条件${instruction.acceptance.length}件${instruction.placeholders.length ? `・空欄や仮の値${instruction.placeholders.length}件` : ""}）`);
    // 3.0.x 検証結果の解析 (removed in 3.1.0): only the stored summary text, as an old record.
    const verify = own.find((m) => m.kind === "verify_result");
    if (verify) lines.push(`- 旧版の結果：${head(readableBody(verify.body).replace(/\s+/g, " "), 600)}`);
    const conclusion = own.find((m) => m.kind === "conclusion" || m.kind === "no_agreement");
    if (conclusion && isLegacy(turn, store)) lines.push(`- 旧版の結果：${head(readableBody(conclusion.body).replace(/\s+/g, " "), 600)}`);
    if (turn.status === "error") lines.push(`- 止まりました：${turn.error?.message ?? ""}`);
    lines.push("");
  });
  return redactSecrets(lines.join("\n")) + "\n";
}

/** Full log, split by size (setting export.logSplitChars). Control JSON is taken out. */
export function fullLogMarkdown(c: Collected, splitChars: number): ExportFile[] {
  const header = `# 会話ログ（全文）：${c.title || "（無題の会話）"}\n\n話者・時刻・回ごとの全文です。処理用のJSONは外しています。伏せ字の処理は完全な保証ではありません。\n\n`;
  const blocks: string[] = [];
  for (const m of c.messages) {
    const round = m.kind === "council_round" ? `第${m.round}回 ${(m.data?.format === 2 ? ROUND_NAMES : OLD_ROUND_NAMES)[m.round] ?? ""}` : m.round > 0 ? `第${m.round}回` : "";
    const to = m.recipient === "both" ? "両方のAI" : m.recipient === "user" ? "あなた" : who(m.recipient);
    // 4.1.5: a first turn's rounds and result use the model names of that turn.
    const names = (m.kind === "council_round" || m.kind === "council_result") && m.turnId ? councilNames(c, m.turnId) : null;
    const speaker = names && isVendor(m.author) ? names[m.author] : who(m.author);
    const body = (m.kind === "council_result" ? councilResultText(m.data as CouncilResult, names ?? KEY_NAMES()) : readableBody(m.body))+webSourcesText(m.data?.webSources);
    blocks.push(`### ${stamp(m.createdAt)} ${speaker} → ${to}（${m.kind}${round ? `・${round}` : ""}）\n\n${body || "（本文なし）"}\n`);
  }
  const parts: string[] = [];
  let current = header;
  for (const block of blocks) {
    const safe = redactSecrets(block);
    if (current.length + safe.length > splitChars && current.length > header.length) { parts.push(current); current = header; }
    current += safe + "\n";
  }
  parts.push(current);
  if (parts.length === 1) return [{ name: EXPORT_NAMES.full, text: parts[0]! }];
  return parts.map((text, i) => ({ name: `会話ログ_全文_${String(i + 1).padStart(2, "0")}.md`, text: text.replace(/^# 会話ログ（全文）：/, `# 会話ログ（全文 ${i + 1}/${parts.length}）：`) }));
}

function councilResultText(r: CouncilResult | undefined, names: Record<Vendor, string>): string {
  if (!r || r.kind !== "council") return "";
  if (r.formatVersion === 2) return rankedResultText(r, names);
  if (!r.tally.tableOk) return `話し合いの結果（${councilLabel(r)}）：表を作れませんでした`;
  const t = r.tally;
  return [
    `話し合いの結果（${councilLabel(r)}）`,
    `推奨：${t.recommended.map((x) => x.text).join("／") || "なし"}`,
    ...(t.partial.length ? [`条件つき：${t.partial.map((x) => x.text).join("／")}`] : []),
    ...(t.rejected.length ? [`意見が割れた：${t.rejected.map((x) => x.text).join("／")}`] : []),
    ...(t.unjudged.length ? [`判定なし・読めなかった：${t.unjudged.length}件`] : []),
  ].join("\n");
}

/** All files of the export, in the order of the table in §A6. */
export function buildExport(store: Store, conversationId: string, options: { splitChars: number; now?: Date }): ExportFile[] {
  if(store.isConnectionCheck(conversationId))return [];
  const c = collect(store, conversationId);
  const now = options.now ?? new Date();
  const files: ExportFile[] = [{ name: EXPORT_NAMES.conclusion, text: conclusionMarkdown(c, now) }];
  const instruction = instructionMarkdown(c);
  if (instruction) files.push({ name: EXPORT_NAMES.instruction, text: instruction });
  files.push({ name: EXPORT_NAMES.summary, text: summaryMarkdown(store, c) });
  files.push(...fullLogMarkdown(c, options.splitChars));
  const sources=messagesWebSourcesText(c.messages);
  return sources?files.map(file=>file.name.startsWith('会話ログ_全文')?file:{...file,text:redactSecrets(file.text+sources)}):files;
}

/** 結論.md of a conversation: the basis the lead writes the instruction from (SPEC §A6). */
export function conclusionForConversation(store: Store, conversationId: string, now = new Date()): string {
  return conclusionMarkdown(collect(store, conversationId), now, promptVendorLabel, true);
}

/** A file name for the ZIP: the conversation title with only letters, digits and a few marks. */
export function exportZipName(title: string, now: Date): string {
  const base = title.replace(/[^\p{L}\p{N}ー・\-_ ]+/gu, "").trim().replace(/\s+/g, "_").slice(0, 40) || "会話";
  const p = (n: number) => String(n).padStart(2, "0");
  return `${base}_${now.getFullYear()}${p(now.getMonth() + 1)}${p(now.getDate())}.zip`;
}
