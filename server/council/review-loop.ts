import type { Settings } from "../config.ts";
import type { CallFailure, CallResult } from "../providers/contracts.ts";
import type { Store, Turn } from "../store.ts";
import { head, sha256, vendorLabel, type Vendor } from "../util.ts";
import {
  REVIEW_MAX_DRAFT_CHARS,
  REVIEW_STOP_LABELS,
  type ReviewDraft,
  type ReviewIssue,
  type ReviewLoopResult,
  type ReviewLoopState,
  type ReviewRole,
  type ReviewStopReason,
} from "../../shared/review-loop.ts";
import { parseAuthorReply, parseReviewerReply, ReviewParseError, type AuthorReply, type ReviewerReply } from "./review-parse.ts";
import { supportsStructuredOutput } from "../providers/api.ts";
import { AUTHOR_SCHEMA, authorSystemPrompt, draftPrompt, ledgerRows, REVIEWER_SCHEMA, reviewerSystemPrompt, reviewPrompt, revisionPrompt } from "./review-prompts.ts";

/**
 * 交互レビューモード（REVIEW-LOOP-SPEC v1.0）。
 * 役割固定（作成→指摘→改訂→再指摘）。終了判定はアプリが指摘の重要度で行い、採用は利用者が決める。
 * 呼び出しは逐次・自動再試行0・別AI／別モデルへの切替なし。
 */

export const REVIEW_STATE_PREFIX = "review-loop:";
const MAX_RAW_CHARS = 60000;

export class ReviewStateError extends Error {}

export function readReviewState(raw: string | null): ReviewLoopState {
  let value: any;
  try {
    value = raw ? JSON.parse(raw) : null;
  } catch {
    value = null;
  }
  if (!value || value.formatVersion !== 1 || !Array.isArray(value.drafts) || !Array.isArray(value.issues) || !value.preset) {
    throw new ReviewStateError("交互レビューの状態を確認できません");
  }
  return value as ReviewLoopState;
}

/** The turn's settings snapshot with one role's model and effort; the global settings are never changed. */
export function roleSettings(settings: Settings, role: ReviewRole): Settings {
  const next = structuredClone(settings);
  const cli = { ...next.cli[role.vendor], model: role.model };
  if (role.reasoningEffort) cli.reasoningEffort = role.reasoningEffort;
  else delete cli.reasoningEffort;
  next.cli[role.vendor] = cli;
  return next;
}

// ───────────── 指摘台帳と終了判定（純粋関数） ─────────────

const BLOCKING = new Set(["critical", "important"]);
const UNRESOLVED = new Set(["open", "accepted", "rejected"]);

export function ledgerCounts(state: Pick<ReviewLoopState, "issues" | "requirements">) {
  const openBlocking = state.issues.filter((i) => BLOCKING.has(i.severity) && UNRESOLVED.has(i.status)).length;
  const disputed = state.issues.filter((i) => i.status === "disputed").length;
  const disputedBlocking = state.issues.filter((i) => BLOCKING.has(i.severity) && i.status === "disputed").length;
  const minor = state.issues.filter((i) => i.severity === "minor" && UNRESOLVED.has(i.status)).length;
  const violated = state.requirements.filter((r) => r.status === "violated").length;
  return { openBlocking, disputed, disputedBlocking, minor, violated };
}

/** IDs the reviewer must check: everything still under discussion (§5.2). */
export function requiredCheckIds(state: ReviewLoopState): Set<string> {
  return new Set(state.issues.filter((i) => UNRESOLVED.has(i.status)).map((i) => i.id));
}

/** Issues handed to the author for revision: open ones and rejected ones the reviewer has not closed (§4.5). */
export function issuesForRevision(state: ReviewLoopState): ReviewIssue[] {
  return state.issues.filter((i) => i.status === "open" || i.status === "rejected");
}

export function applyRevision(state: ReviewLoopState, reply: AuthorReply, revision: number): { state: ReviewLoopState; unanswered: string[] } {
  const next = structuredClone(state);
  const passed = new Set(issuesForRevision(state).map((i) => i.id));
  const answered = new Set<string>();
  for (const response of reply.responses) {
    const issue = next.issues.find((i) => i.id === response.id);
    if (!issue || !passed.has(issue.id)) throw new ReviewParseError(`渡していない指摘ID ${response.id} への回答があります`);
    issue.authorResponses.push({ revision, decision: response.decision, reason: response.reason });
    issue.status = response.decision === "accept" ? "accepted" : "rejected";
    answered.add(issue.id);
  }
  // Silently ignored issues stay open and go to the next review as unanswered (§5.1).
  const unanswered = [...passed].filter((id) => !answered.has(id));
  for (const id of unanswered) next.issues.find((i) => i.id === id)!.status = "open";
  return { state: next, unanswered };
}

export function applyReview(state: ReviewLoopState, reply: ReviewerReply, reviewNo: number, draftRevision: number): { state: ReviewLoopState; newIssueIds: string[]; ignoredChecks: string[] } {
  const next = structuredClone(state);
  const required = requiredCheckIds(state);
  const ignoredChecks: string[] = [];
  for (const check of reply.checks) {
    const issue = next.issues.find((i) => i.id === check.id);
    if (!issue) throw new ReviewParseError(`台帳にない指摘ID ${check.id} への確認があります`);
    if (!required.has(issue.id)) {
      ignoredChecks.push(issue.id);
      continue;
    }
    issue.reviewerChecks.push({ reviewNo, result: check.result, note: check.note });
    issue.status = check.result === "resolved" ? "resolved" : check.result === "withdrawn" ? "withdrawn" : "open";
    const rejects = issue.authorResponses.filter((r) => r.decision === "reject").length;
    const stillOpen = issue.reviewerChecks.filter((c) => c.result === "still_open").length;
    if (issue.status === "open" && rejects >= 2 && stillOpen >= 2) issue.status = "disputed";
  }
  const newIssueIds: string[] = [];
  reply.issues.forEach((issue, index) => {
    const id = `R${reviewNo}-${index + 1}`;
    newIssueIds.push(id);
    next.issues.push({ id, severity: issue.severity, claim: issue.claim, suggestion: issue.suggestion, location: issue.location, raisedInReview: reviewNo, status: "open", authorResponses: [], reviewerChecks: [] });
  });
  next.requirements = reply.requirements;
  next.reviews = reviewNo;
  next.reviewedRevision = draftRevision;
  return { state: next, newIssueIds, ignoredChecks };
}

/**
 * §6.2 の 4〜8。停止・失敗・読取り不備（1〜3）は呼び出し側で先に判定する。
 * 対立した重大指摘が残るときは「レビュー担当が満足」とは扱わない（§13 に記録した変更）。
 */
export function decideAfterReview(state: ReviewLoopState): ReviewStopReason | null {
  const counts = ledgerCounts(state);
  if (state.questions.length > 0) return "awaiting_user";
  if (counts.openBlocking === 0 && counts.disputedBlocking === 0 && counts.violated === 0) return "reviewer_satisfied";
  if (counts.openBlocking === 0 && counts.disputedBlocking > 0) return "disputed";
  if (state.cycles >= state.preset.maxCycles) return "cycle_limit";
  if (state.calls + 2 > state.maxCalls) return "cycle_limit";
  return null;
}

export function reviewResult(state: ReviewLoopState, reason: ReviewStopReason): ReviewLoopResult {
  const final = state.drafts.at(-1);
  const counts = ledgerCounts(state);
  return {
    kind: "review_loop",
    reason,
    finalRevision: final?.revision ?? 0,
    finalHash: final?.hash ?? null,
    finalDraft: head(final?.body ?? "", 6000),
    openBlocking: counts.openBlocking,
    disputed: counts.disputed,
    minor: counts.minor,
    calls: state.calls,
  };
}

// ───────────── 実行本体 ─────────────

export type ReviewRunnerContext = {
  store: Store;
  call: (turn: Turn, settings: Settings, vendor: Vendor, round: number, system: string, prompt: string, signal: AbortSignal, outputSchema?: Record<string, unknown>) => Promise<CallResult>;
  history: (turn: Turn, settings: Settings) => string;
  failTurn: (turn: Turn, failures: Array<{ vendor: Vendor; failure: CallFailure }>) => void;
  stopped: (turn: Turn) => void;
  changed: (conversationId: string) => void;
  isEnabled: (vendor: Vendor) => boolean;
};

type Phase = "draft" | "review" | "revision";

export class ReviewLoopRunner {
  #ctx: ReviewRunnerContext;
  constructor(ctx: ReviewRunnerContext) {
    this.#ctx = ctx;
  }

  #save(turn: Turn, state: ReviewLoopState): void {
    this.#ctx.store.setKv(REVIEW_STATE_PREFIX + turn.id, JSON.stringify(state));
  }

  /** Requests of the turns this one builds on ("この最終案を土台に続ける"), oldest first. */
  #baseRequests(state: ReviewLoopState): string[] {
    const texts: string[] = [];
    let id = state.baseTurnId;
    for (let depth = 0; id && depth < 3; depth++) {
      const base = this.#ctx.store.getTurn(id);
      if (!base) break;
      texts.unshift(head(base.text, 2000));
      try {
        id = readReviewState(this.#ctx.store.getKv(REVIEW_STATE_PREFIX + base.id)).baseTurnId;
      } catch {
        id = null;
      }
    }
    return texts;
  }

  /** What the user answered in this continuation: the base turn's questions and its unresolved issues, for reference only. */
  #baseContinuation(state: ReviewLoopState): { questions: string[]; openIssues: Array<{ severity: string; claim: string; suggestion: string }> } {
    if (!state.baseTurnId) return { questions: [], openIssues: [] };
    try {
      const base = readReviewState(this.#ctx.store.getKv(REVIEW_STATE_PREFIX + state.baseTurnId));
      return {
        questions: [...base.questions, ...(base.optionalQuestions ?? [])].slice(0, 10).map((q) => head(q, 800)),
        openIssues: base.issues.filter((i) => UNRESOLVED.has(i.status)).slice(0, 20).map((i) => ({ severity: i.severity, claim: head(i.claim, 800), suggestion: head(i.suggestion, 800) })),
      };
    } catch {
      return { questions: [], openIssues: [] };
    }
  }

  async run(turn: Turn, settings: Settings, sourceText: string, signal: AbortSignal): Promise<void> {
    const { store } = this.#ctx;
    let state = readReviewState(store.getKv(REVIEW_STATE_PREFIX + turn.id));
    const { author, reviewer } = state.preset;
    const authorSettings = roleSettings(settings, author);
    const reviewerSettings = roleSettings(settings, reviewer);
    const baseRequests = this.#baseRequests(state);
    // 4.0.1（F-D）：会話の経緯は、初稿だけでなくレビューと改訂にも渡す（「ここまでの結論」を確かめられるように）。
    const history = this.#ctx.history(turn, settings);
    // 4.0.1（F-C）：対応モデルでは、答えの形を API の構造化出力で固定する（区切りの書き間違いで止まらない）。
    const structuredAuthor = supportsStructuredOutput(authorSettings.cli[author.vendor]);
    const structuredReviewer = supportsStructuredOutput(reviewerSettings.cli[reviewer.vendor]);

    const call = async (phase: Phase, prompt: string): Promise<{ ok: true; text: string; model: string | null } | { ok: false }> => {
      if (signal.aborted || !this.#ctx.isEnabled(author.vendor) || !this.#ctx.isEnabled(reviewer.vendor)) {
        this.#finish(turn, state, "stopped");
        return { ok: false };
      }
      if (state.calls >= state.maxCalls) {
        this.#finish(turn, state, "cycle_limit");
        return { ok: false };
      }
      const role = phase === "review" ? reviewer : author;
      state = { ...state, calls: state.calls + 1 };
      this.#save(turn, state);
      const system = phase === "review" ? reviewerSystemPrompt(reviewer.vendor, author.vendor) : authorSystemPrompt(author.vendor, reviewer.vendor);
      const schema = phase === "review" ? (structuredReviewer ? REVIEWER_SCHEMA : undefined) : (structuredAuthor ? AUTHOR_SCHEMA : undefined);
      const result = await this.#ctx.call(turn, phase === "review" ? reviewerSettings : authorSettings, role.vendor, state.calls, system, prompt, signal, schema);
      if (!result.ok) {
        const stoppedKind = result.kind === "stopped" && result.stopConfirmed !== false;
        this.#ctx.failTurn(turn, [{ vendor: role.vendor, failure: result }]);
        this.#finish(turn, state, stoppedKind ? "stopped" : "error", { statusWritten: true });
        return { ok: false };
      }
      return { ok: true, text: result.text, model: result.model };
    };

    const unreadable = (phase: Phase, raw: string, error: ReviewParseError, model: string | null, extra: Record<string, unknown>) => {
      const vendor = phase === "review" ? reviewer.vendor : author.vendor;
      const kind = phase === "draft" ? "draft" : phase;
      store.addMessage({
        conversationId: turn.conversationId, turnId: turn.id, round: state.calls, author: vendor, recipient: "user", kind, body: head(raw, MAX_RAW_CHARS),
        data: { parseFallback: true, parseError: error.reason, model, requestedModel: (phase === "review" ? reviewer : author).model || null, callNo: state.calls, ...extra },
      });
      this.#finish(turn, state, "format_unreadable");
    };

    const addDraft = (phase: "draft" | "revision", reply: AuthorReply, model: string | null, extra: Record<string, unknown>): boolean => {
      const revision = (state.drafts.at(-1)?.revision ?? 0) + 1;
      const tooLong = reply.draft.length > REVIEW_MAX_DRAFT_CHARS;
      const message = store.addMessage({
        conversationId: turn.conversationId, turnId: turn.id, round: state.calls, author: author.vendor, recipient: reviewer.vendor, kind: phase,
        body: head(reply.draft, MAX_RAW_CHARS),
        data: { revision, hash: sha256(reply.draft), chars: reply.draft.length, tooLong, questions: reply.questions, optionalQuestions: reply.optionalQuestions, model, requestedModel: author.model || null, requestedEffort: author.reasoningEffort || null, callNo: state.calls, parseFallback: false, ...extra },
      });
      if (tooLong) {
        this.#finish(turn, state, "draft_too_long");
        return false;
      }
      const draft: ReviewDraft = { revision, author: author.vendor, body: reply.draft, hash: sha256(reply.draft), messageId: message.id };
      state = { ...state, drafts: [...state.drafts, draft], questions: reply.questions, optionalQuestions: reply.optionalQuestions };
      this.#save(turn, state);
      this.#ctx.changed(turn.conversationId);
      return true;
    };

    // 1. AI初稿
    if (state.drafts.length === 0) {
      const prompt = draftPrompt({ request: turn.text, history, sources: sourceText, structured: structuredAuthor });
      const result = await call("draft", prompt);
      if (!result.ok) return;
      let reply: AuthorReply;
      try {
        reply = parseAuthorReply(result.text, { initial: true, expectedIds: [] });
      } catch (error) {
        if (error instanceof ReviewParseError) return unreadable("draft", result.text, error, result.model, { revision: 1 });
        throw error;
      }
      if (!addDraft("draft", reply, result.model, { responses: [] })) return;
    }

    // 1b. 土台からの続行（SPEC §39.3）：利用者の追加指示・回答を、レビューより先に作成担当が反映する。
    // 以前はレビューから始めたため、レビュー担当が新しい質問を出すと回答が作成担当へ届かないまま止まっていた。
    if (state.baseTurnId && state.drafts.length === 1 && state.reviews === 0 && state.calls === 0) {
      const carried = state.drafts[0]!;
      const prompt = revisionPrompt({
        request: turn.text,
        baseRequests,
        nextRevision: carried.revision + 1,
        draft: { revision: carried.revision, body: carried.body },
        issues: [],
        violated: [],
        continuation: this.#baseContinuation(state),
        history,
        structured: structuredAuthor,
      });
      const revised = await call("revision", prompt);
      if (!revised.ok) return;
      let reply: AuthorReply;
      try {
        reply = parseAuthorReply(revised.text, { initial: false, expectedIds: [] });
      } catch (error) {
        if (error instanceof ReviewParseError) return unreadable("revision", revised.text, error, revised.model, { revision: carried.revision + 1, continuation: true });
        throw error;
      }
      if (!addDraft("revision", reply, revised.model, { responses: [], continuation: true })) return;
      if (signal.aborted) return this.#stoppedAfterCall(turn, state);
    }

    let pendingUnanswered = new Set<string>();
    for (;;) {
      // 2. レビュー
      const reviewNo = state.reviews + 1;
      const latest = state.drafts.at(-1)!;
      const unanswered = new Set([...pendingUnanswered].filter((id) => state.issues.some((i) => i.id === id && i.status === "open")));
      const ledger = ledgerRows(state.issues, requiredCheckIds(state), unanswered);
      const prompt = reviewPrompt({
        request: turn.text,
        baseRequests,
        reviewNo,
        draft: { revision: latest.revision, body: latest.body, author: latest.author === "user" ? "利用者" : vendorLabel(latest.author) },
        ledger,
        previousRequirements: state.requirements,
        history,
        structured: structuredReviewer,
      });
      const result = await call("review", prompt);
      if (!result.ok) return;
      let applied: ReturnType<typeof applyReview>;
      let reply: ReviewerReply;
      try {
        reply = parseReviewerReply(result.text, { firstReview: reviewNo === 1 });
        applied = applyReview(state, reply, reviewNo, latest.revision);
      } catch (error) {
        if (error instanceof ReviewParseError) return unreadable("review", result.text, error, result.model, { reviewNo, draftRevision: latest.revision });
        throw error;
      }
      // Questions are the latest author's plus the reviewer's (§6.2-4). Optional ones never stop the loop (SPEC §40.2).
      state = { ...applied.state, questions: [...new Set([...state.questions, ...reply.questions])], optionalQuestions: [...new Set([...(state.optionalQuestions ?? []), ...reply.optionalQuestions])] };
      this.#save(turn, state);
      store.addMessage({
        conversationId: turn.conversationId, turnId: turn.id, round: state.calls, author: reviewer.vendor, recipient: author.vendor, kind: "review",
        body: reply.preface || `第${latest.revision}版のレビュー結果`,
        data: {
          reviewNo, draftRevision: latest.revision, requirements: reply.requirements, checks: reply.checks, ignoredChecks: applied.ignoredChecks, unanswered: [...unanswered],
          newIssueIds: applied.newIssueIds, issues: state.issues.filter((i) => applied.newIssueIds.includes(i.id)), questions: reply.questions, optionalQuestions: reply.optionalQuestions,
          model: result.model, requestedModel: reviewer.model || null, requestedEffort: reviewer.reasoningEffort || null, callNo: state.calls, parseFallback: false,
        },
      });
      this.#ctx.changed(turn.conversationId);

      if (signal.aborted) return this.#stoppedAfterCall(turn, state);
      const decision = decideAfterReview(state);
      if (decision) return this.#finish(turn, state, decision);

      // 3. 改訂
      const toRevise = issuesForRevision(state);
      const revisionPromptText = revisionPrompt({
        request: turn.text,
        baseRequests,
        nextRevision: latest.revision + 1,
        draft: { revision: latest.revision, body: latest.body },
        issues: ledgerRows(toRevise, new Set(), new Set()),
        violated: state.requirements.filter((r) => r.status === "violated"),
        history,
        structured: structuredAuthor,
      });
      const revised = await call("revision", revisionPromptText);
      if (!revised.ok) return;
      let authorReply: AuthorReply;
      let afterRevision: ReturnType<typeof applyRevision>;
      try {
        authorReply = parseAuthorReply(revised.text, { initial: false, expectedIds: toRevise.map((i) => i.id) });
        afterRevision = applyRevision(state, authorReply, latest.revision + 1);
      } catch (error) {
        if (error instanceof ReviewParseError) return unreadable("revision", revised.text, error, revised.model, { revision: latest.revision + 1 });
        throw error;
      }
      state = { ...afterRevision.state, cycles: state.cycles + 1 };
      pendingUnanswered = new Set(afterRevision.unanswered);
      store.updateTurn(turn.id, { roundsDone: state.cycles });
      if (!addDraft("revision", authorReply, revised.model, { responses: authorReply.responses, unanswered: afterRevision.unanswered })) return;
      if (signal.aborted) return this.#stoppedAfterCall(turn, state);
    }
  }

  #stoppedAfterCall(turn: Turn, state: ReviewLoopState): void {
    this.#ctx.stopped(turn);
    this.#finish(turn, state, "stopped", { statusWritten: true });
  }

  /** Terminal bookkeeping (§6.4). Stop/error statuses are written by the engine's existing helpers. */
  #finish(turn: Turn, state: ReviewLoopState, reason: ReviewStopReason, options: { statusWritten?: boolean } = {}): void {
    const { store } = this.#ctx;
    const final = { ...state, stopReason: reason };
    this.#save(turn, final);
    if (reason === "stopped" && !options.statusWritten) this.#ctx.stopped(turn);
    const result = reviewResult(final, reason);
    const counts = ledgerCounts(final);
    const finalDraft = final.drafts.at(-1) ?? null;
    store.addMessage({
      conversationId: turn.conversationId, turnId: turn.id, round: final.calls, author: "system", recipient: "user", kind: "review_summary",
      body: REVIEW_STOP_LABELS[reason] + (reason === "cycle_limit" && counts.openBlocking ? `（未解決の重大指摘 ${counts.openBlocking}件）` : ""),
      data: {
        ...result,
        finalDraft: finalDraft?.body ?? "",
        finalAuthor: finalDraft?.author ?? null,
        finalReviewed: !!finalDraft && final.reviewedRevision === finalDraft.revision,
        preset: final.preset, start: final.start, baseTurnId: final.baseTurnId,
        issues: final.issues, requirements: final.requirements, questions: final.questions, optionalQuestions: final.optionalQuestions ?? [],
        cycles: final.cycles, reviews: final.reviews, maxCalls: final.maxCalls, violated: counts.violated,
      },
    });
    const patch: Parameters<Store["updateTurn"]>[1] = { result, roundsDone: final.cycles };
    if (reason !== "stopped" && reason !== "error") {
      patch.status = "done";
      patch.outcome = reason === "awaiting_user" ? "awaiting_user" : "finished";
    }
    store.updateTurn(turn.id, patch);
  }
}
