import type { Message, Run, Turn, Vendor } from "../../../shared/types.ts";
import { isVendor } from "../../../shared/providers.ts";
import { dateKey } from "./format.ts";

/** How an AI took part in a turn: 主導 (lead), 確認役 (peer), or the only AI of a one-message turn. */
export type AiRole = "lead" | "peer" | "solo";
export type AiVariant = "answer" | "independent" | "exchange" | "step";

export type Row =
  | { kind: "date"; key: string; iso: string }
  | { kind: "user"; key: string; message: Message; turn: Turn | undefined }
  | { kind: "ai"; key: string; message: Message; turn: Turn | undefined; vendor: Vendor; role: AiRole; variant: AiVariant; legacy: boolean }
  | { kind: "pending"; key: string; turn: Turn; vendor: Vendor; role: AiRole; startedAt: string | null; round: number }
  /** 3.0.0 first turn: every AI answer of every round, folded behind one row; open while the turn runs. */
  | { kind: "council_rounds"; key: string; turn: Turn | undefined; messages: Message[]; live: boolean }
  /** 3.0.0 実装AI向け指示書 (SPEC v3.0 §A6): the app's result card. */
  | { kind: "instruction"; key: string; message: Message; turn: Turn | undefined; messages: Message[]; latest: boolean }
  /** 3.0.0 first turn: the app's tally (推奨・案・自分が主導なら). */
  | { kind: "council_result"; key: string; message: Message; turn: Turn | undefined; messages: Message[]; latest: boolean }
  /** An old 2.17.x result (agreement, no agreement, plan document, kit export): shown read-only, body only. */
  | { kind: "legacy"; key: string; message: Message; turn: Turn | undefined }
  /** 交互レビューの最終案を利用者が採用した記録（AI呼び出しなし）。 */
  | { kind: "adopted"; key: string; message: Message; turn: Turn | undefined }
  | { kind: "error"; key: string; message: Message; turn: Turn | undefined; actionable: boolean }
  | { kind: "notice"; key: string; message: Message;turn?:Turn }
  | { kind: "turn_actions"; key: string; turn: Turn }
  /** 交互レビュー：初稿・レビュー・改訂（作成担当とレビュー担当の1呼び出しずつ）。 */
  | { kind: "review_step"; key: string; message: Message; turn: Turn | undefined }
  | { kind: "review_summary"; key: string; message: Message; turn: Turn | undefined; latest: boolean };

const AI_KINDS: Partial<Record<Message["kind"], AiVariant>> = {
  answer: "answer",
  independent: "independent",
  exchange: "exchange",
  instruction_draft: "step",
  instruction_review: "step",
  verify_judgement: "step",
  verify_fix: "step",
};

/** Steps shown while they run and folded into the result card once it exists (SPEC v3.0 D3-07). */
const FOLDED_STEPS = new Set<Message["kind"]>(["instruction_draft", "instruction_review"]);

/** Label of a 3.0.0 step message (instruction; the verification steps are 3.0.x old records). */
export const STEP_LABELS: Partial<Record<Message["kind"], string>> = {
  instruction_draft: "指示書の案",
  instruction_review: "指示書のレビュー（1回）",
  verify_judgement: "検証結果の判定",
  verify_fix: "次の修正指示書",
};

/**
 * A turn kept from 2.17.x that 3.0.0 no longer runs: a Multi turn of the old agreement (votes and candidates), or a
 * plan-document turn. A 交互レビュー final draft the user adopted (mode review, purpose plan) is not old.
 */
export function isLegacyTurn(turn: Turn | undefined): boolean {
  if (!turn) return false;
  return (turn.mode === "multi" && !turn.council && !turn.v3) || turn.v3 === "verify" || (turn.purpose === "plan" && turn.mode !== "review");
}

/** The version an old record comes from: 3.0.x for the removed 検証結果の解析 (SPEC v3.1 D31-01), else 2.17.x. */
export function legacyVersion(turn: Turn | undefined): string {
  return turn?.v3 === "verify" ? "3.0.x" : "2.17.x";
}

/** 3.0.1 U-02: the notice of a stopped turn. First turns, instructions and verifications are never retried, so they say so. */
export function stoppedNotice(turn: Turn): string {
  if (turn.status === "error") return turn.error?.message ?? "この入力は途中で止まりました。";
  if (turn.mode === "review") return "交互レビューの途中で停止しました。ここまでの版・指摘・呼び出し記録は残しています。";
  if (turn.council || turn.v3) return "応答の途中で停止しました。終わった分までを残しています。この入力は再試行しません。続けるときは新しい入力で送ります。";
  return "応答の途中で停止しました。再試行すると、同じ入力をもう一度送ります。";
}

/** The rounds done (or where it stopped) and 標準／深く of a first turn's result; a 3.0.x result is an old record. */
export function councilHeadline(result: { roundsDone: number[]; failedRound: number | null; deep: boolean; formatVersion?: number }): { rounds: string; mode: string } {
  return {
    rounds: result.roundsDone.length ? `第${result.roundsDone.join("・")}回` : `第${result.failedRound ?? 0}回で停止`,
    mode: result.formatVersion === 2 ? (result.deep ? "深く" : "標準") : "旧版の記録（3.0.x）",
  };
}

/** The rounds of a 3.1.0 first turn from its planned number of rounds (SPEC v3.1 D31-04: 標準 2, 深く 3). */
export function councilRounds(maxRounds: number): number[] {
  return maxRounds >= 3 ? [0, 1, 2] : [0, 1];
}
export const COUNCIL_ROUND_NAMES: Record<number, string> = { 0: "独立の答え", 1: "採否", 2: "直し" };
/** Round names of 3.0.x records (their council_round messages have no data.format). */
export const OLD_COUNCIL_ROUND_NAMES: Record<number, string> = { 0: "独立意見", 1: "採否", 2: "多角度の案", 3: "最大5案に絞る" };
export const councilRoundName = (message: Message | undefined, round: number): string => ((message?.data?.format === 2 ? COUNCIL_ROUND_NAMES : OLD_COUNCIL_ROUND_NAMES)[round] ?? "");

/**
 * SPEC v3.0 §A5: 実行中は「第n回／全体の回数」. What the AI is doing in a 3.0.0 turn, from the run's round
 * (runs count rounds from 1). Null for turns without fixed steps (1通だけ, 交互レビュー, old records).
 */
export function stepProgress(turn: Turn, round: number): { label: string; position: string } | null {
  if (turn.council) {
    const plan = councilRounds(turn.maxRounds);
    const no = Math.max(0, round - 1);
    return { label: `第${no}回（${COUNCIL_ROUND_NAMES[no] ?? ""}）`, position: `全${plan.length}回中${Math.max(1, plan.indexOf(no) + 1)}回目` };
  }
  if (turn.v3 === "instruction") return round <= 1 ? { label: "指示書を書く", position: "全2回中1回目" } : { label: "指示書のレビュー", position: "全2回中2回目" };
  return null;
}

/** 経過時間 for the running display (SPEC v3.0 §A5). */
export function elapsedText(fromIso: string, nowMs: number): string {
  const s = Math.max(0, Math.floor((nowMs - Date.parse(fromIso)) / 1000));
  const h = Math.floor(s / 3600), m = Math.floor((s % 3600) / 60), sec = s % 60;
  return h ? `${h}時間${m}分` : m ? `${m}分${sec}秒` : `${sec}秒`;
}

/** 主導 / 確認役 of `vendor` in `turn`. One-message turns, first turns without a lead (and unknown turns): "solo". */
export function roleOf(turn: Turn | undefined, vendor: Vendor): AiRole {
  if (!turn || turn.mode === "single" || turn.council || turn.v3) return "solo";
  return turn.lead === vendor ? "lead" : "peer";
}

/** A turn that stopped with an error (or was stopped) and can still be retried or closed. Old records cannot. */
export function isActionable(turn: Turn | undefined): boolean {
  return !!turn && !isLegacyTurn(turn) && turn.outcome !== "finished" && (turn.status === "error" || (turn.status === "stopped" && turn.outcome === "stopped"));
}

export function runningTurn(turns: Turn[]): Turn | undefined {
  return turns.find((turn) => turn.status === "running");
}

/** Round the running turn is working on: the newest running call, else the next round to start. */
export function currentRound(turn: Turn, runs: Run[]): number {
  const own = runs.filter((run) => run.turnId === turn.id);
  if (turn.mode === "review") return Math.max(0, ...own.map((run) => run.round));
  if (turn.mode !== "multi") return 1;
  const running = own.filter((run) => run.status === "running").map((run) => run.round);
  return Math.max(turn.roundsDone + 1, ...running);
}

export function latestRun(runs: Run[], turnId: string, round: number, vendor: Vendor): Run | undefined {
  let found: Run | undefined;
  for (const run of runs) if (run.turnId === turnId && run.round === round && run.vendor === vendor) found = run;
  return found;
}

const LEGACY_KINDS = new Set<Message["kind"]>(["conclusion", "no_agreement"]);

/**
 * Lay out the conversation as one column of rows, oldest first: your messages, each AI's reply (with its role),
 * and result cards. Old 2.17.x records are shown read-only.
 */
export function buildRows(messages: Message[], turns: Turn[], runs: Run[]): Row[] {
  const legacyIds = new Set(runs.filter(r => r.observation?.transport === "subscription-cli").map(r => r.turnId));
  const turnById = new Map(turns.map((turn) => [turn.id, turn]));
  const latest = turns.at(-1);
  const actionable = isActionable(latest) && !legacyIds.has(latest!.id) ? latest : undefined;
  const running = runningTurn(turns);
  const lastOf = (turnId: string | undefined, kind: Message["kind"]) =>
    turnId ? messages.filter((m) => m.turnId === turnId && m.kind === kind).at(-1)?.id : undefined;
  const lastErrorId = lastOf(actionable?.id, "error");
  const lastReviewSummaryId = lastOf(latest?.id, "review_summary");
  const lastCouncilResultId = messages.filter((m) => m.kind === "council_result").at(-1)?.id;
  const councilRows = new Map<string, Extract<Row, { kind: "council_rounds" }>>();
  // 4.1.5: once a 4.x result exists, its rounds are read inside the result card (会話の内容詳細), not in a row above it.
  const resultInCard = new Set(messages.filter((m) => m.kind === "council_result" && m.data?.kind === "council" && m.data?.formatVersion === 2).map((m) => m.turnId));
  // A finished instruction shows its steps folded inside the result card (SPEC v3.0 §A7: 根拠は折りたたむ).
  const verified = new Set(messages.filter((m) => m.kind === "instruction_result").map((m) => m.turnId));

  const rows: Row[] = [];
  let lastDay: string | null = null;
  for (const message of messages) {
    if (FOLDED_STEPS.has(message.kind) && verified.has(message.turnId)) continue;
    const day = dateKey(message.createdAt);
    if (day !== lastDay) {
      rows.push({ kind: "date", key: `date-${message.id}`, iso: message.createdAt });
      lastDay = day;
    }
    const turn = message.turnId ? turnById.get(message.turnId) : undefined;
    if ((message.turnId && legacyIds.has(message.turnId)) || ['gemini', 'grok'].includes(message.author) || message.data?.workspace || message.data?.kit || isLegacyTurn(turn)) {
      rows.push({ kind: "legacy", key: message.id, message, turn }); continue;
    }
    const variant = AI_KINDS[message.kind];
    if (variant && isVendor(message.author)) {
      rows.push({ kind: "ai", key: message.id, message, turn, vendor: message.author, role: roleOf(turn, message.author), variant, legacy: (variant === "independent" || variant === "exchange") || isLegacyTurn(turn) });
      continue;
    }
    switch (message.kind) {
      case "user":
        rows.push({ kind: "user", key: message.id, message, turn });
        break;
      case "shared":
        // 2.17.x: "both answers were shared" separator; nothing to act on.
        break;
      case "conclusion":
        rows.push(message.data?.source === "user_adopted_review_loop" ? { kind: "adopted", key: message.id, message, turn } : { kind: "legacy", key: message.id, message, turn });
        break;
      case "error":
        rows.push({ kind: "error", key: message.id, message, turn, actionable: message.id === lastErrorId });
        break;
      case "draft":
      case "review":
      case "revision":
        rows.push({ kind: "review_step", key: message.id, message, turn });
        break;
      case "review_summary":
        rows.push({ kind: "review_summary", key: message.id, message, turn, latest: message.id === lastReviewSummaryId });
        break;
      case "council_round": {
        if (resultInCard.has(message.turnId)) break;
        const id = message.turnId ?? "";
        const existing = councilRows.get(id);
        if (existing) existing.messages.push(message);
        else {
          const row = { kind: "council_rounds" as const, key: `council-${message.id}`, turn, messages: [message], live: !!running && running.id === message.turnId };
          councilRows.set(id, row);
          rows.push(row);
        }
        break;
      }
      case "instruction_result":
        rows.push({ kind: "instruction", key: message.id, message, turn, messages: messages.filter((m) => m.turnId === message.turnId), latest: message.id === messages.filter((m) => m.kind === "instruction_result").at(-1)?.id });
        break;
      case "verify_result":
        // 3.0.x 検証結果の解析 (removed in 3.1.0, SPEC v3.1 B5): the stored text only, read-only.
        rows.push({ kind: "legacy", key: message.id, message, turn });
        break;
      case "verify_submission":
        rows.push({ kind: "user", key: message.id, message, turn });
        break;
      case "council_result":
        rows.push({ kind: "council_result", key: message.id, message, turn, messages: messages.filter((m) => m.turnId === message.turnId), latest: message.id === lastCouncilResultId });
        break;
      default:
        if (LEGACY_KINDS.has(message.kind) || message.data?.kit) rows.push({ kind: "legacy", key: message.id, message, turn });
        else rows.push({ kind: "notice", key: message.id, message,...(turn?.webSearch?.enabled?{turn}:{}) });
    }
  }

  if (actionable && !lastErrorId) rows.push({ kind: "turn_actions", key: `actions-${actionable.id}`, turn: actionable });

  // Placeholders for AIs that are still answering, at the end of the conversation.
  if (running?.mode === "review") {
    // Calls are sequential: only the AI whose call is running gets a placeholder.
    const active = runs.filter((run) => run.turnId === running.id && run.status === "running").at(-1);
    if (active) rows.push({ kind: "pending", key: `pending-${running.id}-${active.round}`, turn: running, vendor: active.vendor, role: active.vendor === running.lead ? "lead" : "peer", startedAt: active.startedAt, round: active.round });
  } else if (running?.council || running?.v3) {
    // Both AIs of a round are called at the same time: a placeholder for each call still running.
    for (const run of runs.filter((r) => r.turnId === running.id && r.status === "running")) {
      rows.push({ kind: "pending", key: `pending-${running.id}-${run.round}-${run.vendor}`, turn: running, vendor: run.vendor, role: "solo", startedAt: run.startedAt, round: run.round });
    }
  } else if (running) {
    const round = currentRound(running, runs);
    const vendors: Vendor[] = running.participants ?? [running.target ?? running.lead];
    const answered = new Set(
      messages
        .filter((m) => m.turnId === running.id && m.round === round && AI_KINDS[m.kind] && isVendor(m.author))
        .map((m) => m.author),
    );
    for (const vendor of vendors.filter((v) => !answered.has(v))) {
      const run = latestRun(runs, running.id, round, vendor);
      rows.push({ kind: "pending", key: `pending-${running.id}-${round}-${vendor}`, turn: running, vendor, role: roleOf(running, vendor), startedAt: run?.status === "running" ? run.startedAt : null, round });
    }
  }
  return rows;
}
