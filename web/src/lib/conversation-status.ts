import type { ConversationDetail, Message, Mode, Run, Turn, Vendor } from "../../../shared/types.ts";
import { REVIEW_STOP_LABELS, type ReviewStopReason } from "../../../shared/review-loop.ts";
import { isVendor, displayVendorLabel as vendorLabel } from "../../../shared/providers.ts";
import { isActionable, isLegacyTurn, legacyVersion, runningTurn, stepProgress } from "./timeline.ts";
import { councilAgreementLabel, councilView, rankCouncil, type CouncilResult } from "../../../shared/council.ts";
import { turnAiNames } from "../../../shared/ai-names.ts";

/**
 * Plain-language status of a conversation for the header, the summary panel and 次にすること.
 * Everything is derived from saved records; nothing here calls an AI or guesses missing facts.
 * 3.0.0: the agreement, plan document, roadmap and B execution states of 2.17.x are shown only as old records.
 */

const name = (vendor: Vendor) => vendorLabel(vendor);
const hm = (iso: string | null | undefined) => {
  if (!iso) return "";
  const date = new Date(iso);
  return Number.isNaN(date.getTime()) ? "" : `${String(date.getHours()).padStart(2, "0")}:${String(date.getMinutes()).padStart(2, "0")}`;
};

export const MODE_LABELS: Record<Mode, string> = { single: "1通だけ", multi: "話し合い", review: "交互レビュー" };

function councilStatusText(result: CouncilResult): string {
  if (!result.tally.tableOk) return "話し合いの結果（表は作れませんでした）";
  const view = councilView(result);
  if (view?.conclusion) return `最終結論あり（${councilAgreementLabel(view.conclusion)}）・ほかの候補 ${view.others.length}件（話し合いの結果）`;
  const r = view?.ranking ?? rankCouncil(result.tally);
  return `Tier1 ${r.tiers[1].length}件・Tier2 ${r.tiers[2].length}件・Tier3 ${r.tiers[3].length}件（話し合いの結果）`;
}

export type StatusTone = "live" | "ok" | "warn" | "danger" | "idle";
export type ConversationStatus = { tone: StatusTone; text: string; mode: Mode | null; running: Turn | undefined };

export function conversationStatus(turns: Turn[], messages: Message[], runs: Run[]): ConversationStatus {
  const running = runningTurn(turns);
  const latest = turns.at(-1);
  if (running) {
    const active = runs.filter((run) => run.turnId === running.id && run.status === "running");
    const since = active.reduce<string | null>((min, run) => (!min || run.startedAt < min ? run.startedAt : min), null);
    const who = [...new Set(active.map((run) => run.vendor))].map(name).join("・");
    if (running.mode === "review") {
      const last = active.at(-1);
      const step = !last ? "交互レビュー" : last.vendor === running.lead ? `${name(last.vendor)}が書いています` : `${name(last.vendor)}が確認しています`;
      return { tone: "live", text: last ? `交互レビュー · ${step}（${hm(last.startedAt)}〜）` : `${step} · 次の工程を準備中`, mode: "review", running };
    }
    const progress = stepProgress(running, Math.max(1, ...active.map((run) => run.round)));
    if (progress) {
      const what = running.council ? "話し合い" : "実装AI向け指示書";
      return { tone: "live", text: `${what} · ${progress.label} · ${progress.position}${who ? ` · ${who}が応答中（${hm(since)}〜）` : ""}`, mode: "multi", running };
    }
    return { tone: "live", text: who ? `${who}が応答中（${hm(since)}〜）` : "応答の準備中", mode: running.mode, running };
  }
  if (!latest) return { tone: "idle", text: "まだ依頼はありません", mode: null, running };
  const mode = latest.mode;
  if (latest.error?.kind === "stop_unconfirmed") return { tone: "danger", text: "停止を確認できていません", mode, running };
  if (isLegacyTurn(latest)) return { tone: "idle", text: `旧版の記録（${legacyVersion(latest)}）`, mode, running };
  const council = latest.council ? (latest.result as CouncilResult | null) : null;
  if (latest.status === "error") return { tone: "danger", text: council?.failedRound != null ? `第${council.failedRound}回で止まりました（それまでの結果あり）` : "エラーで止まりました", mode, running };
  if (latest.status === "stopped" && latest.outcome !== "finished") return { tone: "warn", text: "途中で停止しました", mode, running };
  if (latest.mode === "review" && latest.purpose === "discuss") {
    const summary = messages.filter((m) => m.turnId === latest.id && m.kind === "review_summary").at(-1);
    const reason = summary?.data?.reason as ReviewStopReason | undefined;
    const short: Partial<Record<ReviewStopReason, string>> = { reviewer_satisfied: "確認役の重大指摘がなくなりました", cycle_limit: "往復上限で終了しました", disputed: "指摘が対立したまま終了しました", awaiting_user: "あなたへの質問があります" };
    return { tone: reason === "reviewer_satisfied" ? "ok" : "warn", text: reason ? short[reason] ?? REVIEW_STOP_LABELS[reason] : "交互レビューが終わりました", mode, running };
  }
  if (latest.v3 === "instruction" && latest.status === "done") return { tone: "ok", text: "実装AI向け指示書ができました", mode, running };
  if (council && latest.status === "done") return { tone: "ok", text: council.formatVersion === 2 ? councilStatusText(council) : "話し合いの結果（旧版の記録・3.0.x）", mode, running };
  switch (latest.outcome) {
    case "agreed":
      return { tone: "ok", text: "最終案を採用しました", mode, running };
    case "awaiting_user":
      return { tone: "warn", text: "AIがあなたの回答を待っています", mode, running };
    case "answered":
      return { tone: "ok", text: "回答がありました", mode, running };
    case "finished":
      return { tone: "idle", text: "この入力は終了しました", mode, running };
    default:
      return { tone: "idle", text: "待機中", mode, running };
  }
}

const firstLine = (text: string, max = 80) => {
  const line = text.split("\n").map((l) => l.replace(/^[#>*\-\s]+/, "").trim()).find(Boolean) ?? "";
  return line.length > max ? line.slice(0, max) + "…" : line;
};

export type Summary = { topic: string; conclusion: { text: string; tone: StatusTone; key: string } | null };

/** 議題・結論. Only from saved records. */
export function conversationSummary(title: string, detail: Pick<ConversationDetail, "turns" | "messages">): Summary {
  const firstUser = detail.messages.find((m) => m.kind === "user");
  const topic = title && title !== "新しいチャット" ? title : firstUser ? firstLine(firstUser.body, 60) : "";
  let conclusion: Summary["conclusion"] = null;
  for (let i = detail.messages.length - 1; i >= 0 && !conclusion; i--) {
    const m = detail.messages[i]!;
    if (m.kind === "conclusion") conclusion = m.data?.source === "user_adopted_review_loop" ? { text: "交互レビューの最終案を採用（あなたが採用）", tone: "ok", key: m.id } : { text: "旧版の記録の結論（2.17.x）", tone: "idle", key: m.id };
    else if (m.kind === "council_result" && m.data?.kind === "council") conclusion = { text: m.data.formatVersion !== 2 ? `推奨 ${m.data.tally?.recommended?.length ?? 0}件（旧版の記録・3.0.x の話し合い）` : councilStatusText(m.data as CouncilResult), tone: m.data.tally?.tableOk ? "ok" : "warn", key: m.id };
    else if (m.kind === "review_summary" && (m.data?.finalRevision ?? 0) > 0) conclusion = { text: `交互レビューの最終案 第${m.data.finalRevision}版（${m.data?.reason === "reviewer_satisfied" ? "重大指摘なし" : "未解決の点あり"}）`, tone: m.data?.reason === "reviewer_satisfied" ? "ok" : "warn", key: m.id };
  }
  return { topic, conclusion };
}

/** Who wrote an adopted 交互レビュー final draft: the recorded author, else the source turn's records; null when unknown. */
export function adoptedAuthor(conclusion: Message, messages: Message[]): Vendor | "user" | null {
  const data = conclusion.data ?? {};
  if (data.finalAuthor === "user" || isVendor(data.finalAuthor)) return data.finalAuthor;
  const from = data.fromTurnId;
  const revision = data.finalRevision;
  const draft = messages.filter((m) => m.turnId === from && (m.kind === "draft" || m.kind === "revision") && m.data?.revision === revision).at(-1);
  if (draft) {
    const author = draft.author === "system" ? draft.data?.originalAuthor : draft.author;
    return author === "user" || isVendor(author) ? author : null;
  }
  const request = messages.find((m) => m.turnId === from && m.kind === "user")?.data?.review;
  return revision === 1 && request?.start === "user_draft" && !request?.baseTurnId ? "user" : null;
}

/** name (4.1.5): the model name of that AI in the turn (key name for old records or when no model is recorded). */
export type Stance = { vendor: Vendor; role: "lead" | "peer" | "solo"; text: string; name: string };

/** Where each AI of the latest turn stands, from saved replies only. */
export function aiStances(turns: Turn[], messages: Message[], runs: Run[]): Stance[] {
  const turn = turns.at(-1);
  if (!turn) return [];
  const own = messages.filter((m) => m.turnId === turn.id);
  const vendors: Vendor[] = turn.mode === "single" ? [turn.target ?? turn.lead] : turn.participants;
  const runningNow = (vendor: Vendor) => turn.status === "running" && runs.some((r) => r.turnId === turn.id && r.vendor === vendor && r.status === "running");
  const oldRecord = isLegacyTurn(turn) || (turn.council && (turn.result as CouncilResult | null)?.kind === "council" && (turn.result as CouncilResult).formatVersion !== 2);
  const names = oldRecord ? { gpt: name("gpt"), claude: name("claude") } : turnAiNames(turn.id, messages, runs);
  const stanceOf = (vendor: Vendor): Omit<Stance, "name"> => {
    const role: Stance["role"] = turn.mode === "single" || turn.council || turn.v3 ? "solo" : vendor === turn.lead ? "lead" : "peer";
    if (runningNow(vendor)) return { vendor, role, text: "応答中" };
    if (turn.council) {
      const mine = own.filter((m) => m.kind === "council_round" && m.author === vendor);
      const last = mine.at(-1);
      // 3.1.1: a failure is shown the moment it happens; the turn then ends once the other AI has finished.
      if (turn.status === "running" && own.some((m) => m.kind === "error" && m.data?.vendor === vendor)) return { vendor, role, text: "失敗（相手の回答を残して止めます）" };
      const peerRunning = vendors.some((v) => v !== vendor && runningNow(v));
      if (!last) return { vendor, role, text: turn.status === "running" ? "準備中" : "回答なし" };
      return { vendor, role, text: `第${last.round}回まで回答${mine.some((m) => m.data?.parseFallback) ? "（形式外あり）" : ""}${peerRunning ? "・相手の回答待ち" : ""}` };
    }
    if (turn.v3 === "instruction") {
      const steps = own.filter((m) => m.author === vendor && (m.kind === "instruction_draft" || m.kind === "instruction_review"));
      const last = steps.at(-1);
      if (!last) return { vendor, role, text: turn.status === "running" ? "順番待ち" : "記録なし" };
      return { vendor, role, text: `${last.kind === "instruction_draft" ? "指示書を作成" : "指示書をレビュー"}（${hm(last.createdAt)}）` };
    }
    if (turn.mode === "review" && turn.purpose === "plan") {
      // 交互レビューの最終案をあなたが採用した記録。採用ではAIを呼ばない。作成者は記録から判断し、断定しない。
      const conclusion = own.find((m) => m.kind === "conclusion");
      const author = conclusion ? adoptedAuthor(conclusion, messages) : null;
      return { vendor, role, text: author === vendor ? "最終案の作成者（採用ではAIを呼んでいません）" : "採用ではAIを呼んでいません" };
    }
    if (turn.mode === "review") {
      const writer = vendor === turn.lead;
      const steps = own.filter((m) => m.author === vendor && (writer ? m.kind === "draft" || m.kind === "revision" : m.kind === "review"));
      const last = steps.at(-1);
      return { vendor, role, text: `${writer ? "書く役" : "直す役"} · ${last ? `${writer ? `第${last.data?.revision ?? "?"}版を作成` : `レビュー${steps.length}回`}（${hm(last.createdAt)}）` : turn.status === "running" ? "順番待ち" : "記録なし"}` };
    }
    if (isLegacyTurn(turn)) return { vendor, role, text: "旧版の記録" };
    const last = own.filter((m) => m.author === vendor && m.kind === "answer").at(-1);
    if (!last) return { vendor, role, text: turn.status === "running" ? "順番待ち" : "回答なし" };
    if (last.data?.reply?.clarification?.required) return { vendor, role, text: "あなたへの質問あり" };
    return { vendor, role, text: `回答済み（${hm(last.createdAt)}）` };
  };
  return vendors.map((vendor) => ({ ...stanceOf(vendor), name: names[vendor] }));
}

export type NextStepAction =
  | { type: "stop" }
  | { type: "review_continue"; revision: number }
  | { type: "review_adopt" }
  | { type: "jump"; key: string; label: string }
  | { type: "focus" };
export type NextStep = { text: string; action: NextStepAction | null; label: string | null; turn: Turn | undefined; message: Message | undefined };

/** One sentence and at most one primary button: what the owner would most likely do next. */
export function nextStep(detail: Pick<ConversationDetail, "turns" | "messages"> & { lead?: Vendor | null }): NextStep {
  const { turns, messages } = detail;
  const latest = turns.at(-1);
  const step = (text: string, action: NextStepAction | null = null, label: string | null = null, message?: Message): NextStep => ({ text, action, label, turn: latest, message });
  if (!latest) return step("下の入力欄に依頼を書いて送信します。", { type: "focus" }, "入力欄へ");
  if (latest.status === "running") return step("AIの応答を待っています。止めたいときは停止できます。", { type: "stop" }, "停止");
  const own = messages.filter((m) => m.turnId === latest.id);
  if (latest.error?.kind === "stop_unconfirmed") return step("停止を確認できません。実行元が終わったことを確かめてから、新しく送信します。", jumpTo(own, "error"), "止まった箇所へ");
  if (isLegacyTurn(latest)) return step(`これは旧版（${legacyVersion(latest)}）の記録です。続けるときは新しい入力で依頼します。`, { type: "focus" }, "入力欄へ");
  if (isActionable(latest)) return step(latest.mode === "review" ? "止まった理由を確認し、続けるなら新しい入力で指示します。" : latest.council ? "止まった理由と終わった回までの結果を確認し、続けるなら新しい入力で送ります（再試行はしません）。" : latest.v3 === "instruction" ? "止まった理由を確認し、必要なら「実装AI向け指示書を作る」をもう一度押します（再試行はしません）。" : "止まった理由を確認し、再試行するか、ここで終えるかを選びます。", jumpTo(own, "error") ?? { type: "jump", key: `actions-${latest.id}`, label: "" }, "止まった箇所へ");
  if (latest.mode === "review" && latest.purpose === "discuss") {
    const summary = own.filter((m) => m.kind === "review_summary").at(-1);
    const revision = summary?.data?.finalRevision ?? 0;
    // SPEC v3.1 D31-06: continuing needs a lead (an old manual review may have none).
    if (latest.status === "done" && latest.outcome === "awaiting_user" && revision > 0) return detail.lead === null ? step("質問に答えて続けるには、先に主導を選びます（交互レビューは主導を選んだ会話だけで行います）。入力欄の「主導」から選べます。", { type: "focus" }, "入力欄へ") : step("質問に答えるため、最終案を土台にして続けます。", { type: "review_continue", revision }, "この最終案を土台に続ける", summary);
    if (latest.status === "done" && latest.outcome === "finished" && revision > 0) return step("最終案と残った指摘を確認し、採用するか、土台にして続けるかを選びます。", { type: "review_adopt" }, "最終案を採用する", summary);
    return step("記録を確認し、続けるなら新しい入力で指示します。");
  }
  if (latest.v3 === "instruction" && latest.status === "done") {
    const result = own.find((m) => m.kind === "instruction_result");
    return step(detail.lead ? "指示書を確認して書き出し、実装AIに渡します。結果が返ったら、この会話の入力欄にそのまま貼ります（主導が次の指示を書きます）。" : "指示書を確認して書き出し、実装AIに渡します。結果が返ったら、主導を選んでから、この会話の入力欄にそのまま貼ります。", result ? { type: "jump", key: result.id, label: "" } : null, result ? "指示書へ" : null, result);
  }
  if (latest.council && latest.status === "done") {
    const result = own.find((m) => m.kind === "council_result");
    const council = (latest.result ?? result?.data) as CouncilResult | undefined;
    const hasConclusion = council?.formatVersion === 2 && !!councilView(council)?.conclusion;
    if (council && council.formatVersion !== 2) return step("両方が賛成した点と、あなたが決める点を確認し、主導を選ぶか、続けて質問します。", result ? { type: "jump", key: result.id, label: "" } : { type: "focus" }, result ? "結果へ" : "入力欄へ", result);
    return step(hasConclusion ? "最終結論と、ほかの候補を確認し、主導を選ぶか、続けて質問します。" : council?.tally.tableOk ? "Tier を確認し、主導を選ぶか、続けて質問します。" : "各AIの答えを確認し、主導を選ぶか、続けて質問します。", result ? { type: "jump", key: result.id, label: "" } : { type: "focus" }, result ? "結果へ" : "入力欄へ", result);
  }
  if (latest.outcome === "awaiting_user") return step("AIの質問に、下の入力欄で答えます。", { type: "focus" }, "回答を入力する");
  if (latest.outcome === "finished") return step("この入力は終了しました。次の依頼を入力できます。", { type: "focus" }, "入力欄へ");
  return step("回答を確認し、必要なら続けて質問します。", { type: "focus" }, "続けて質問する");
}

function jumpTo(own: Message[], kind: Message["kind"]): NextStepAction | null {
  const found = own.filter((m) => m.kind === kind).at(-1);
  return found ? { type: "jump", key: found.id, label: "" } : null;
}
