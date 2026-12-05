import {assertManagedPath} from '../paths.ts';
import type { ImplementationAssignment } from "../../shared/types.ts";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { isVendor } from "../../shared/providers.ts";
import type { Settings } from "../config.ts";
import {searchForCall,withWebSearchPrompt,sanitizeWebSources} from '../../shared/web-search.ts';
import type { EventHub } from "../events.ts";
import type { AiCaller, CallFailure, CallResult } from "../providers/contracts.ts";
import { LEGACY_VERIFY_PREFIX, type Store, type Turn } from "../store.ts";
import { head, vendorLabel, VENDORS, type Vendor } from "../util.ts";
import { parseMention } from "./mention.ts";
import { hasAdoptionItems, reviewAdoptionItems } from "../../shared/review-adopt.ts";
import { redactSecrets } from "../redact.ts";
import { REVIEW_MAX_DRAFT_CHARS, reviewMaxCalls, type ReviewLoopState, type ReviewPreset, type ReviewRole, type ReviewStart } from "../../shared/review-loop.ts";
import { ledgerCounts, readReviewState, ReviewLoopRunner, ReviewStateError, REVIEW_STATE_PREFIX, roleSettings } from "./review-loop.ts";
import { COUNCIL_LEAD_PREFIX, COUNCIL_STATE_PREFIX, CouncilRunner, councilHistoryText, type CouncilPlan } from "./council-runner.ts";
import { councilRounds, type CouncilResult } from "../../shared/council.ts";
import { INSTRUCTION_STATE_PREFIX, InstructionRunner, type InstructionPlan, type InstructionResult } from "./instruction-runner.ts";
import { conclusionForConversation } from "../export/conversation-export.ts";
import { parseCouncilReply, replyControlDiagnostic, type CouncilReply } from "./parse.ts";
import { SINGLE_REPLY_SCHEMA, usesStructuredOpenAI } from './output-schemas.ts';
import {
  historySection,
  userHistoryText,
  singlePrompt,
  singleSystemPrompt,
  sourcesSection,
  type HistoryEntry,
  type PromptSource,
} from "./prompts.ts";

export class EngineError extends Error {
  readonly code: string;
  readonly status: number;
  constructor(code: string, message: string, status = 400) {
    super(message);
    this.code = code;
    this.status = status;
  }
}

export type EngineDeps = {
  store: Store;
  runtimeDir?: string;
  /** App data folder: a conversation's work folder must not overlap it (SPEC §34.2). */
  dataDir?: string;
  events: EventHub;
  getSettings: () => Settings;
  callAi: AiCaller;
  /** Login check against the turn's settings snapshot (the command that will actually be run). */
  ensureAuth: (vendor: Vendor, settings: Settings, signal?:AbortSignal, effectiveModels?:readonly string[]) => Promise<string | null>;
};

export type SubmitInput = {
  text: string;
  /**
   * council = the 3.0.0 conversation (SPEC v3.0 §A3): the first turn has no lead; after the user picks a lead, the next
   * inputs are 交互レビュー with that lead as the author. single = one AI only (also what an @mention becomes).
   */
  mode: "single" | "council" | "review";
  /** council only: 深く (SPEC v3.1 D31-04: round 2 直し, 6 calls). Absent or false: 標準 (4 calls). */
  deep?: boolean;
  webSearch?:boolean;
  /** Review mode only: { baseTurnId } of 「この最終案を土台に続ける」. Roles, models and cycles come from the lead and the settings (SPEC v3.1 D31-06). */
  review?: unknown;
  /** single: the AI to talk to. council: ignored (the lead is the one the user chose for the conversation). */
  lead?: Vendor;
  reviewer?: Vendor;
  sources?: PromptSource[];
  /** Always false since 3.0.0 (book search was removed); kept for old clients. */
  useKnowledge?: boolean;
  expectedModels?:unknown;
};

const MAX_INPUT_CHARS = 50000;
/**
 * SPEC v3.1 B6: the implementation result (test output, git diff, new files) is pasted unsummarised into the lead's
 * 交互レビュー, so that input may be longer (the removed verification accepted 250,000 characters in total).
 */
const MAX_LEAD_INPUT_CHARS = 200000;

/**
 * Runs the turns of a conversation (SPEC v3.0). The program — not the AIs — counts rounds and calls,
 * and stops on the first error without retrying on its own. 3.0.0 removed the AI-to-AI agreement (votes,
 * candidates, plan documents, roadmap, workflow); old records of those kinds are kept and shown read-only.
 */
export class CouncilEngine {
  #deps: EngineDeps;
  #active = new Map<string, { conversationId: string; controller: AbortController; promise: Promise<void> }>();

  constructor(deps: EngineDeps) {
    this.#deps = deps;
  }

  isActive(turnId: string): boolean {
    return this.#active.has(turnId);
  }

  /** True while any turn of the conversation is running in this process (the database alone can be stale). */
  isConversationActive(conversationId: string): boolean {
    for (const item of this.#active.values()) if (item.conversationId === conversationId) return true;
    return false;
  }

  #assertIdle(conversationId: string, message = "この会話は実行中です"): void {
    if (this.isConversationActive(conversationId) || this.#deps.store.runningTurn(conversationId)) {
      throw new EngineError("busy", message, 409);
    }
  }

  /** Resolves when the turn's background work has finished (used by tests and shutdown). */
  async idle(turnId: string): Promise<void> {
    await this.#active.get(turnId)?.promise;
  }

  async stopAll(): Promise<void> {
    const pending = [...this.#active.values()];
    for (const item of pending) item.controller.abort();
    await Promise.allSettled(pending.map((item) => item.promise));
  }

  submit(conversationId: string, input: SubmitInput): Turn {
    const { store, getSettings } = this.#deps;
    const conversation = store.getConversation(conversationId);
    if (!conversation) throw new EngineError("not_found", "会話が見つかりません", 404);
    const text = typeof input.text === "string" ? input.text.trim() : "";
    if (!text) throw new EngineError("empty", "メッセージが空です");
    if(input.webSearch!==undefined&&typeof input.webSearch!=='boolean')throw new EngineError('bad_web_search','Web検索のON/OFFを確認してください');
    if (text.length > MAX_LEAD_INPUT_CHARS) throw new EngineError("too_long", `メッセージは${MAX_LEAD_INPUT_CHARS.toLocaleString("en-US")}文字以内にしてください（実装の結果が長いときは、テストの出力・差分・新しいファイルに分けて送ってください）`);
    if (input.mode === "review") return this.#submitReview(conversationId, text, input);
    if (input.mode !== "single" && input.mode !== "council") throw new EngineError("bad_mode", "モードが不正です");
    const mention = parseMention(text);
    if (mention.kind === "ambiguous") {
      throw new EngineError("ambiguous_target", "宛先が複数あります。@キー1 / @キー2 のどちらか1つにしてください。");
    }
    this.#assertIdle(conversationId, "この会話は実行中です。停止するか終わるまで待ってください。");

    const target = mention.kind === "one" ? mention.target : null;
    const settings = structuredClone(getSettings());
    const on = VENDORS.filter((v) => settings.cli[v].enabled);
    if (input.mode === "council" && !target) {
      const lead = this.lead(conversationId);
      // After the user chose a lead: 交互レビュー with that lead writing and the other AI reviewing (D3-03).
      if (lead && on.length === 2) return this.#submitReview(conversationId, text, input, this.#leadReview(lead, settings));
    }
    // Every other send is read by the AIs as a question: the longer limit is only for the lead's 交互レビュー.
    if (text.length > MAX_INPUT_CHARS) throw new EngineError("too_long", `メッセージは${MAX_INPUT_CHARS.toLocaleString("en-US")}文字以内にしてください（実装の結果を貼るときは、主導を選んでから送ってください）`);
    if (input.mode === "council" && !target && on.length === 2) return this.#submitCouncil(conversationId, text, input, settings);
    // One AI only: an @mention, a Single send, or a council send with only one AI ON (its answer is the reply).
    let one: Vendor | null = target;
    if (!one && input.mode === "single") one = isVendor(input.lead) ? input.lead : null;
    if (!one && input.mode === "council") {
      const chosen = this.lead(conversationId);
      one = chosen && on.includes(chosen) ? chosen : (on[0] ?? null);
      if (!one) throw new EngineError("disabled_provider", "使えるAIがありません。「接続」でAIをONにしてください。");
    }
    if (!one) throw new EngineError("bad_lead", "主導AIが不正です");
    const lead: Vendor = isVendor(input.lead) ? input.lead : one;
    const participants = [one];
    this.#validateParticipants(participants, false, settings);
    this.#assertExpectedModels(participants,settings,input.expectedModels);
    if (store.listTurns(conversationId).length === 0 && conversation.title === "新しいチャット") {
      store.renameConversation(conversationId, head(text.replace(/\s+/g, " "), 40));
    }
    const turn = store.createTurn({
      conversationId,
      text,
      mode: "single",
      lead,
      target: one,
      purpose: "discuss",
      useKnowledge: Boolean(input.useKnowledge),
      maxRounds: 1,
      participants,
      webSearch:{enabled:settings.webSearch.enabled&&input.webSearch===true,rounds:{...settings.webSearch.rounds},maxUses:settings.webSearch.maxUses},
    });
    store.addMessage({
      conversationId,
      turnId: turn.id,
      round: 0,
      author: "user",
      recipient: turn.target!,
      kind: "user",
      body: text,
      data: { mode: turn.mode, lead: turn.lead, target: turn.target, oneTime: target !== null, useKnowledge: turn.useKnowledge, purpose: "discuss", participants, ...(input.sources ? { sources: input.sources } : {}) },
    });
    this.#start(turn.id);
    return turn;
  }

  /**
   * 交互レビュー（REVIEW-LOOP-SPEC §4.2、SPEC v3.1 D31-06）。主導を選んだ会話だけで行う。主導が書き、もう一方が指摘し、
   * 主導が直す。役割・モデル・推論は主導と設定の値、往復の上限は設定の既定のプリセット。送信で決められるのは
   * 「この最終案を土台に続ける」の土台（baseTurnId）だけ。検証に失敗したら turn を作らず、AIを呼ばない。
   */
  #submitReview(conversationId: string, text: string, input: SubmitInput, derived?: ReviewSubmit): Turn {
    const { store, getSettings } = this.#deps;
    const conversation = store.getConversation(conversationId)!;
    if (parseMention(text).kind !== "none") throw new EngineError("mention_not_allowed", "交互レビューでは @宛先 を使えません。宛先の指定を外して送信してください。");
    this.#assertIdle(conversationId, "この会話は実行中です。停止するか終わるまで待ってください。");
    // SPEC v3.1 B6: implementation results (test output, diffs, files) are pasted here; secret-looking text is masked
    // before it is saved or sent to the AIs, as the removed verification did (best effort, not a guarantee).
    text = redactSecrets(text);
    const settings = structuredClone(getSettings());
    if (!derived) {
      // D31-06: the manual review (roles and models chosen in the composer) was removed; without a lead nothing is sent.
      const chosen = this.lead(conversationId);
      if (!chosen || VENDORS.filter((v) => settings.cli[v].enabled).length !== 2) throw new EngineError("lead_required", "交互レビューは、主導を選んだ会話だけで行います（APIキー1とAPIキー2の両方をONにして、1回目の結果から主導を選んでください）。AIは呼んでいません。", 409);
      derived = { ...this.#leadReview(chosen, settings), baseTurnId: parseReviewBase(input.review) };
    }
    const review = derived;
    const participants = VENDORS.filter((v) => v === review.author.vendor || v === review.reviewer.vendor);
    this.#validateParticipants(participants, true, settings, review.author.vendor);
    // The lead's review uses the models already chosen in the settings; the send-time model check covers them.
    this.#assertExpectedModels(participants, settings, input.expectedModels);
    let base: { turn: Turn; draft: ReviewLoopState["drafts"][number] } | null = null;
    if (review.baseTurnId) {
      const baseTurn = store.getTurn(review.baseTurnId);
      if (!baseTurn || baseTurn.conversationId !== conversationId || baseTurn.mode !== "review" || baseTurn.purpose !== "discuss" || baseTurn.status !== "done") {
        throw new EngineError("bad_base", "土台にする交互レビューの結果が見つかりません。画面を開き直してください。");
      }
      let baseState: ReviewLoopState;
      try { baseState = readReviewState(store.getKv(REVIEW_STATE_PREFIX + baseTurn.id)); } catch { throw new EngineError("review_state", "土台にする交互レビューの記録を確認できません。"); }
      const draft = baseState.drafts.at(-1);
      if (!draft) throw new EngineError("bad_base", "土台にする最終案がありません。");
      base = { turn: baseTurn, draft };
    }
    // The lead writes the first draft; a continuation starts from the carried final draft (revision 1).
    const start: ReviewStart = base ? "user_draft" : "ai_draft";
    // §4.5: 本の検索結果・抜粋を渡すのはAI初稿だけ。利用者の初稿・土台からの続行では渡さないので、受け付けない（表示と実際を一致させる）。
    if (start === "user_draft" && (Boolean(input.useKnowledge) || (Array.isArray(input.sources) && input.sources.length > 0))) {
      throw new EngineError("sources_not_used", "最終案を土台に続ける場合は、資料（個人資料・抜粋）をAIへ渡しません。資料を外して送信してください。");
    }
    const preset: ReviewPreset = { id: review.presetId, name: review.presetName, author: review.author, reviewer: review.reviewer, maxCycles: review.maxCycles };
    const maxCalls = reviewMaxCalls(start, review.maxCycles, !!base);
    if (store.listTurns(conversationId).length === 0 && conversation.title === "新しいチャット") {
      store.renameConversation(conversationId, head(text.replace(/\s+/g, " "), 40));
    }
    const turn = store.createTurn({ conversationId, text, mode: "review", lead: review.author.vendor, target: null, purpose: "discuss", useKnowledge: Boolean(input.useKnowledge), maxRounds: review.maxCycles, participants });
    store.addMessage({
      conversationId, turnId: turn.id, round: 0, author: "user", recipient: "both", kind: "user", body: text,
      data: { mode: "review", lead: review.author.vendor, target: null, oneTime: false, useKnowledge: turn.useKnowledge, purpose: "discuss", participants, review: { presetId: preset.id, presetName: preset.name, author: preset.author, reviewer: preset.reviewer, maxCycles: preset.maxCycles, start, baseTurnId: base?.turn.id ?? null, maxCalls }, ...(derived ? { council: "lead" } : {}), ...(input.sources ? { sources: input.sources } : {}) },
    });
    const drafts: ReviewLoopState["drafts"] = [];
    if (base) {
      const carried = store.addMessage({
        conversationId, turnId: turn.id, round: 0, author: "system", recipient: review.reviewer.vendor, kind: "draft", body: base.draft.body,
        data: { revision: 1, hash: base.draft.hash, chars: base.draft.body.length, carriedFrom: base.turn.id, carriedRevision: base.draft.revision, originalAuthor: base.draft.author, parseFallback: false },
      });
      drafts.push({ revision: 1, author: base.draft.author, body: base.draft.body, hash: base.draft.hash, messageId: carried.id });
    }
    const state: ReviewLoopState = { formatVersion: 1, preset, start, baseTurnId: base?.turn.id ?? null, drafts, issues: [], requirements: [], reviews: 0, cycles: 0, calls: 0, maxCalls, questions: [], stopReason: null };
    store.setKv(REVIEW_STATE_PREFIX + turn.id, JSON.stringify(state));
    this.#start(turn.id);
    return turn;
  }

  /** 1ターン目（主導なし、SPEC v3.1 B3）。2つのAIがONのときだけ。標準は AI 4回、深くは 6回。回はアプリが数える。 */
  #submitCouncil(conversationId: string, text: string, input: SubmitInput, settings: Settings): Turn {
    const { store } = this.#deps;
    const conversation = store.getConversation(conversationId)!;
    const participants = VENDORS.filter((v) => settings.cli[v].enabled);
    this.#validateParticipants(participants, true, settings, participants[0]);
    this.#assertExpectedModels(participants, settings, input.expectedModels);
    if (input.deep !== undefined && typeof input.deep !== "boolean") throw new EngineError("bad_deep", "「標準／深く」の指定が不正です");
    const plan: CouncilPlan = { formatVersion: 2, deep: input.deep === true };
    if (store.listTurns(conversationId).length === 0 && conversation.title === "新しいチャット") {
      store.renameConversation(conversationId, head(text.replace(/\s+/g, " "), 40));
    }
    const turn = store.createTurn({ conversationId, text, mode: "multi", lead: participants[0]!, target: null, purpose: "discuss", useKnowledge: false, maxRounds: councilRounds(plan.deep).length, participants,webSearch:{enabled:settings.webSearch.enabled&&input.webSearch===true,rounds:{...settings.webSearch.rounds},maxUses:settings.webSearch.maxUses} });
    store.setKv(COUNCIL_STATE_PREFIX + turn.id, JSON.stringify(plan));
    store.addMessage({ conversationId, turnId: turn.id, round: 0, author: "user", recipient: "both", kind: "user", body: text, data: { mode: "multi", council: true, deep: plan.deep, lead: null, target: null, oneTime: false, useKnowledge: false, purpose: "discuss", participants } });
    this.#start(turn.id);
    return turn;
  }

  /** The review the chosen lead runs (D3-03): the default preset's cycles, the models chosen in the settings. */
  #leadReview(lead: Vendor, settings: Settings): ReviewSubmit {
    const preset = settings.reviewLoop.presets.find((p) => p.id === settings.reviewLoop.defaultPresetId) ?? settings.reviewLoop.presets[0]!;
    const role = (vendor: Vendor): ReviewRole => ({ vendor, model: settings.cli[vendor].model, reasoningEffort: (settings.cli[vendor].reasoningEffort ?? "") as ReviewRole["reasoningEffort"] });
    const reviewer: Vendor = lead === "gpt" ? "claude" : "gpt";
    return { presetId: preset.id, presetName: `${vendorLabel(lead)}が主導`, author: role(lead), reviewer: role(reviewer), maxCycles: preset.maxCycles, start: "ai_draft", baseTurnId: null };
  }

  /**
   * 「実装AI向け指示書を作る」（SPEC v3.0 §A6）. Only on the user's request: the lead (GPT when no lead is chosen)
   * writes, the other AI reviews once (2 calls). Needs both AIs ON.
   */
  createInstruction(conversationId: string, expectedModels?: unknown): Turn {
    const { store, getSettings } = this.#deps;
    const conversation = store.getConversation(conversationId);
    if (!conversation) throw new EngineError("not_found", "会話が見つかりません", 404);
    this.#assertIdle(conversationId, "実行中は指示書を作れません。終わってから押してください。");
    if (store.listTurns(conversationId).length === 0) throw new EngineError("nothing_to_write", "まだ会話がありません。話し合ってから指示書を作ってください。");
    const settings = structuredClone(getSettings());
    const participants = VENDORS.filter((v) => settings.cli[v].enabled);
    if (participants.length !== 2) throw new EngineError("pair_required", "指示書は、主導が書きもう一方がレビューします。APIキー1とAPIキー2の両方をONにしてください。");
    const author: Vendor = this.lead(conversationId) ?? "gpt";
    const reviewer: Vendor = author === "gpt" ? "claude" : "gpt";
    this.#validateParticipants(participants, true, settings, author);
    this.#assertExpectedModels(participants, settings, expectedModels);
    let workspace: string | null = null;
    try { workspace = this.#workspace(conversationId, settings); } catch { workspace = null; }
    const plan: InstructionPlan = { formatVersion: 1, author, reviewer, basis: conclusionForConversation(store, conversationId), workspace };
    const text = "実装AI向け指示書を作る";
    const turn = store.createTurn({ conversationId, text, mode: "multi", lead: author, target: null, purpose: "discuss", useKnowledge: false, maxRounds: 2, participants });
    store.setKv(INSTRUCTION_STATE_PREFIX + turn.id, JSON.stringify(plan));
    store.addMessage({ conversationId, turnId: turn.id, round: 0, author: "user", recipient: "both", kind: "user", body: text, data: { mode: "multi", instruction: true, lead: author, target: null, oneTime: false, useKnowledge: false, purpose: "discuss", participants } });
    this.#start(turn.id);
    return turn;
  }

  /** The lead the user chose for this conversation, or null (SPEC v3.0 D3-02). */
  lead(conversationId: string): Vendor | null {
    const raw = this.#deps.store.getKv(COUNCIL_LEAD_PREFIX + conversationId);
    return isVendor(raw) ? raw : null;
  }

  /** The user picks (or clears) the lead after a first turn. No AI call. */
  setLead(conversationId: string, vendor: Vendor | null): Vendor | null {
    const { store } = this.#deps;
    if (!store.getConversation(conversationId)) throw new EngineError("not_found", "会話が見つかりません", 404);
    if (vendor !== null && !isVendor(vendor)) throw new EngineError("bad_lead", "主導にするAIはAPI_1かAPI_2を選んでください");
    this.#assertIdle(conversationId, "実行中は主導を変更できません。終わってから選んでください。");
    if (vendor === null) store.setKv(COUNCIL_LEAD_PREFIX + conversationId, "");
    else store.setKv(COUNCIL_LEAD_PREFIX + conversationId, vendor);
    this.#changed(conversationId);
    return this.lead(conversationId);
  }

  /**
   * 「最終案を採用」（§9）。AIを呼ばない。記録の形（purpose=plan・outcome=agreed・conclusion・implementation）は
   * 2.17.x と同じにする（交互レビューの既存の試験と古い記録の表示が、この形を前提にしているため）。
   */
  adoptReview(turnId: string, input: { finalRevision?: unknown; finalHash?: unknown; implementer?: unknown; expectedModels?: unknown; acknowledgeOpenIssues?: unknown }): Turn {
    const { store, getSettings } = this.#deps;
    const from = this.#requireTurn(turnId);
    if (from.mode !== "review" || from.purpose !== "discuss" || from.status !== "done" || from.outcome !== "finished") {
      throw new EngineError("not_adoptable", "採用できるのは、終了した交互レビューの最終案だけです。");
    }
    this.#assertIdle(from.conversationId);
    if (store.listTurns(from.conversationId).at(-1)?.outcome === "awaiting_user") throw new EngineError("awaiting_user", "必須の質問への回答を待っています", 409);
    let state: ReviewLoopState;
    try { state = readReviewState(store.getKv(REVIEW_STATE_PREFIX + from.id)); } catch { throw new EngineError("review_state", "交互レビューの記録を確認できません。"); }
    const final = state.drafts.at(-1);
    if (!final || input.finalRevision !== final.revision || input.finalHash !== final.hash) throw new EngineError("final_changed", "最終案の版が一致しません。画面を開き直してください。", 409);
    if (final.body.length > REVIEW_MAX_DRAFT_CHARS) throw new EngineError("plan_budget", "最終案が共有予算を超えています。分割・短縮を相談してください");
    if (input.acknowledgeOpenIssues !== undefined && typeof input.acknowledgeOpenIssues !== "boolean") throw new EngineError("bad_ack", "了承の指定が不正です");
    const counts = ledgerCounts(state);
    // SPEC §41.2: unverified/violated requirements, unanswered optional questions and blank markers also need the user's acknowledgement.
    const items = reviewAdoptionItems({ requirements: state.requirements, optionalQuestions: state.optionalQuestions ?? [], finalDraft: final.body });
    const open = { openBlocking: counts.openBlocking, disputed: counts.disputed, violated: counts.violated, questions: state.questions.length, unreviewed: state.reviewedRevision !== final.revision, uncheckedRequirements: items.requirements.length, optionalQuestions: items.optionalQuestions.length, placeholders: items.placeholders.length };
    const needsAck = open.openBlocking > 0 || open.disputed > 0 || open.violated > 0 || open.questions > 0 || open.unreviewed || hasAdoptionItems(items);
    if (needsAck && input.acknowledgeOpenIssues !== true) throw new EngineError("ack_required", "未解決・対立・未確認の点が残っています。内容を確認し、了承してから採用してください。", 409);
    const vendor = input.implementer;
    if (vendor !== "gpt" && vendor !== "claude") throw new EngineError("implementer_required", "実装担当（API_1かAPI_2）を指定してください");
    const reviewer = vendor === "gpt" ? "claude" : "gpt";
    const settings = getSettings();
    if (!settings.cli[vendor].enabled || !settings.cli[reviewer].enabled) throw new EngineError("disabled_implementer", "実装・レビューを担当するAIをONにしてください");
    this.#assertExpectedModels([...new Set<Vendor>([...from.participants, vendor, reviewer])], settings, input.expectedModels);
    this.#validateParticipants(from.participants, true, settings, from.lead);
    const implementation: ImplementationAssignment = {vendor,model:settings.cli[vendor].model,implementerModel:"",testerModel:"",reviewer,reviewerModel:settings.cli[reviewer].model,...(settings.cli[vendor].reasoningEffort?{reasoningEffort:settings.cli[vendor].reasoningEffort}:{}),...(settings.cli[reviewer].reasoningEffort?{reviewerReasoningEffort:settings.cli[reviewer].reasoningEffort}:{})};
    const text = `交互レビューの最終案（第${final.revision}版）を採用します。`;
    const source = "user_adopted_review_loop";
    const turn = store.createTurn({ conversationId: from.conversationId, text, mode: "review", lead: from.lead, target: null, purpose: "plan", useKnowledge: false, maxRounds: from.maxRounds, participants: from.participants, implementation });
    store.addMessage({ conversationId: from.conversationId, turnId: turn.id, round: 0, author: "user", recipient: "both", kind: "user", body: text, data: { mode: "review", lead: from.lead, target: null, purpose: "plan", fromTurnId: from.id, participants: from.participants, implementation, source } });
    store.addMessage({
      conversationId: from.conversationId, turnId: turn.id, round: 0, author: "user", recipient: "user", kind: "conclusion", body: final.body,
      data: { source, fromTurnId: from.id, finalRevision: final.revision, finalHash: final.hash, acknowledgedOpenIssues: needsAck, openAtAdoption: open, acknowledgedItems: needsAck ? items : { requirements: [], optionalQuestions: [], placeholders: [] }, round: 0, purpose: "plan", proposedBy: final.author === "user" ? from.lead : final.author, finalAuthor: final.author, participants: from.participants, questions: [] },
    });
    const next = store.updateTurn(turn.id, { status: "done", outcome: "agreed", result: { kind: "agreed", purpose: "plan", lead: from.lead, proposal: final.body, questions: [], round: 0, source, fromTurnId: from.id } });
    this.#changed(from.conversationId);
    return next;
  }

  retry(turnId: string,expectedModels?:unknown): Turn {
    const { store,getSettings } = this.#deps;
    const turn = this.#requireTurn(turnId);
    if (turn.mode !== "review" && turn.error?.kind === 'stop_unconfirmed') throw new EngineError('stop_unconfirmed', '以前の処理の停止を確認できないため、この入力は再試行できません。', 409);
    if (turn.mode === "multi" && this.#deps.store.getKv(INSTRUCTION_STATE_PREFIX + turn.id)) throw new EngineError("instruction_no_retry", "指示書づくりは再試行しません。もう一度「実装AI向け指示書を作る」を押してください。", 409);
    if (turn.mode === "multi" && this.#deps.store.getKv(LEGACY_VERIFY_PREFIX + turn.id)) throw new EngineError("verify_no_retry", "検証結果の解析は 3.1.0 で外しました。この記録は読むだけです。実装の結果は、主導を選んだ会話の入力欄に貼ってください。", 409);
    if (turn.mode === "multi" && this.#deps.store.getKv(COUNCIL_STATE_PREFIX + turn.id)) throw new EngineError("council_no_retry", "1ターン目の話し合いは再試行しません。終わった回までの記録は残っています。続けるときは新しい入力で送ってください。", 409);
    if (turn.mode === "multi" || (turn.purpose === "plan" && turn.mode !== "review")) this.#validateResume(turn);
    if (turn.mode === "review") throw new EngineError("review_no_retry", "交互レビューは再試行しません。記録を確認し、新しい入力で続けてください。", 409);
    if (turn.error?.kind === 'stop_unconfirmed') throw new EngineError('stop_unconfirmed', '以前の処理の停止を確認できないため、この入力は再試行できません。', 409);
    if (turn.status !== "error" && turn.status !== "stopped") throw new EngineError("cannot_retry", "再試行できる状態ではありません");
    this.#assertIdle(turn.conversationId);
    this.#validateResume(turn);
    this.#assertExpectedModels(turn.participants,getSettings(),expectedModels);
    const next = store.updateTurn(turnId, { status: "running", outcome: null, error: null });
    this.#start(turnId);
    return next;
  }

  /** "ここで終える": close an errored or stopped turn without running more. */
  finish(turnId: string): Turn {
    const turn = this.#requireTurn(turnId);
    if (turn.status === "running") throw new EngineError("running", "実行中です。先に停止してください", 409);
    if (turn.status === "done") return turn;
    const next = this.#deps.store.updateTurn(turnId, { status: turn.error?.kind === 'stop_unconfirmed' ? 'error' : 'stopped', outcome: "finished" });
    this.#changed(turn.conversationId);
    return next;
  }

  async stop(turnId: string): Promise<void> {
    const active = this.#active.get(turnId);
    if (!active) return;
    active.controller.abort();
    await active.promise;
  }

  async stopVendor(vendor: Vendor): Promise<void> {
    const pending = [...this.#active].filter(([id])=>this.#deps.store.getTurn(id)?.participants.includes(vendor));
    for (const [,active] of pending) active.controller.abort();
    await Promise.all(pending.map(([,active])=>active.promise));
  }

  #assertExpectedModels(participants:Vendor[],settings:Settings,expected:unknown):void {
    if(expected===undefined)return; // Older local clients may explicitly use current defaults.
    if(!expected||typeof expected!=='object'||Array.isArray(expected)||Object.keys(expected).some(v=>!isVendor(v)))throw new EngineError('bad_model_selection','モデル・推論設定の形式を確認できません。画面を開き直してください');
    for(const vendor of participants){
      const choice=(expected as Record<string,any>)[vendor];
      if(!choice||typeof choice!=='object'||Array.isArray(choice)||typeof choice.model!=='string'||typeof choice.reasoningEffort!=='string'||Object.keys(choice).some(k=>!['model','reasoningEffort'].includes(k)))throw new EngineError('bad_model_selection','送信先のモデル・推論設定を確認できません。画面を開き直してください');
      if(choice.model!==settings.cli[vendor].model||choice.reasoningEffort!==(settings.cli[vendor].reasoningEffort??''))throw new EngineError('model_changed','別画面でモデル・推論設定が変わりました。現在の設定を確認してから、もう一度送信してください。',409);
    }
  }
  #validateParticipants(participants: Vendor[], multi:boolean, settings:Settings, lead?:Vendor):void {
    if(participants.length !== (multi?2:1) || new Set(participants).size!==participants.length || !participants.every(isVendor) || (lead && !participants.includes(lead))) throw new EngineError("bad_participants", "異なる2種類の参加AIを指定してください");
    if(participants.some(v=>!settings.cli[v]?.enabled)) throw new EngineError("disabled_provider", "無効なAIには送信できません");
    if(participants.some(v=>this.#deps.store.hasUnconfirmedCouncil(v)))throw new EngineError('stop_unconfirmed','前回のAI処理の停止を確認できません。アプリを再起動してから新しい入力で確認してください。',409);
  }
  #validateResume(turn:Turn):void {
    // 3.0.0: Multi turns of 2.17.x (votes/candidates) and plan-document turns are old records; they are kept but never resumed.
    if(turn.mode==='multi'||turn.purpose==='plan')throw new EngineError('legacy_agreement','旧方式（2.17.x）の入力は記録として保持しています。再試行はできません。新しい入力で続けてください');
    this.#validateParticipants(turn.participants,false,this.#deps.getSettings());
  }
  /** 4.0.0: the work folder feature is off (the API cannot open files). Kept as a function so old plans read the same. */
  #workspace(_conversationId: string, _settings: Settings): string | null {
    return null;
  }


  #requireTurn(turnId: string): Turn {
    const turn = this.#deps.store.getTurn(turnId);
    if (!turn) throw new EngineError("not_found", "対象が見つかりません", 404);
    return turn;
  }

  #changed(conversationId: string): void {
    this.#deps.events.emit({ type: "conversation", conversationId });
    this.#deps.events.emit({ type: "conversations" });
  }

  #start(turnId: string): void {
    const controller = new AbortController();
    const turn = this.#deps.store.getTurn(turnId)!;
    const settings = structuredClone(this.#deps.getSettings());
    const promise = (async () => {
      try {
        await this.#execute(turnId, controller.signal, settings);
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        const kind = error instanceof EngineError ? error.code : "internal";
        try {
          this.#deps.store.addMessage({
            conversationId: turn.conversationId,
            turnId,
            round: 0,
            author: "system",
            recipient: "user",
            kind: "error",
            body: kind === "internal" ? `内部エラーで止まりました：${message}` : message,
            data: { kind },
          });
          this.#deps.store.updateTurn(turnId, { status: "error", error: { kind, message } });
        } catch (secondary) {
          // The turn may be gone (e.g. its conversation was deleted); never let this become an unhandled rejection.
          console.error("[t3p] 内部エラーを記録できませんでした", message, secondary);
        }
      } finally {
        this.#active.delete(turnId);
        this.#changed(turn.conversationId);
      }
    })();
    this.#active.set(turnId, { conversationId: turn.conversationId, controller, promise });
    this.#changed(turn.conversationId);
  }

  async #execute(turnId: string, signal: AbortSignal, settings: Settings): Promise<void> {
    const { store } = this.#deps;
    const turn = store.getTurn(turnId)!;
    // One settings snapshot per run: the login check and every call use the same CLI command.
    const vendors = turn.participants;
    const paired = turn.mode !== "single";
    this.#validateParticipants(vendors,paired,settings,paired?turn.lead:undefined);
    let review: ReviewLoopState | null = null;
    if (turn.mode === "review") {
      try { review = readReviewState(store.getKv(REVIEW_STATE_PREFIX + turn.id)); } catch (error) { if (error instanceof ReviewStateError) throw new EngineError("review_state", error.message); throw error; }
    }
    for (const vendor of vendors) {
      if (signal.aborted) return this.#stopped(turn);
      const role = review ? (review.preset.author.vendor === vendor ? review.preset.author : review.preset.reviewer) : null;
      // Review roles carry their own model/effort; the login and model check use exactly those values.
      const reason = role ? await this.#deps.ensureAuth(vendor, roleSettings(settings, role), signal, [role.model]) : await this.#deps.ensureAuth(vendor, settings, signal);
      if (signal.aborted) return this.#stopped(turn);
      if (reason) {
        this.#failTurn(turn, [{ vendor, failure: { ok: false, kind: "other", message: reason, detail: "", exitCode: null, durationMs: 0 } }], "auth_gate");
        return;
      }
    }
    if (signal.aborted) return this.#stopped(turn);
    const sources = await this.#sources(turn);
    if (turn.mode === "review") return this.#runReview(turn, settings, sources, signal);
    if (turn.mode === "multi" && store.getKv(COUNCIL_STATE_PREFIX + turn.id)) return this.#runCouncil(turn, settings, signal);
    if (turn.mode === "multi" && store.getKv(INSTRUCTION_STATE_PREFIX + turn.id)) return this.#runInstruction(turn, settings, signal);
    if (turn.mode === "multi" || turn.purpose === "plan") throw new EngineError("legacy_agreement", "旧方式（2.17.x）の入力は実行できません。新しい入力で続けてください");
    await this.#runSingle(turn, settings, sources, signal);
  }

  /** 交互レビューは ReviewLoopRunner に委譲するだけ。Single／Multi の経路は変えない。 */
  async #runReview(turn: Turn, settings: Settings, sources: PromptSource[], signal: AbortSignal): Promise<void> {
    const runner = new ReviewLoopRunner({
      store: this.#deps.store,
      call: (t, s, vendor, round, system, prompt, sig, outputSchema) => this.#call(t, s, vendor, round, system, prompt, sig, outputSchema),
      history: (t, s) => this.#history(t, s),
      failTurn: (t, failures) => this.#failTurn(t, failures),
      stopped: (t) => this.#stopped(t),
      changed: (id) => this.#changed(id),
      isEnabled: (vendor) => !!this.#deps.getSettings().cli[vendor]?.enabled,
    });
    await runner.run(turn, settings, sourcesSection(sources), signal);
  }

  async #runCouncil(turn: Turn, settings: Settings, signal: AbortSignal): Promise<void> {
    const runner = new CouncilRunner({
      store: this.#deps.store,
      call: (t, s, vendor, round, system, prompt, sig, schema) => this.#call(t, s, vendor, round, system, prompt, sig, schema),
      history: (t, s) => this.#history(t, s),
      failTurn: (t, failures, shown) => this.#failTurn(t, failures, undefined, undefined, shown),
      showFailure: (t, round, vendor, failure) => this.#failureMessage(t, round + 1, vendor, failure),
      stopped: (t) => this.#stopped(t),
      changed: (id) => this.#changed(id),
    });
    await runner.run(turn, settings, signal);
  }

  async #runInstruction(turn: Turn, settings: Settings, signal: AbortSignal): Promise<void> {
    await new InstructionRunner({
      store: this.#deps.store,
      call: (t, s, vendor, round, system, prompt, sig, schema) => this.#call(t, s, vendor, round, system, prompt, sig, schema),
      history: (t, s) => this.#history(t, s),
      failTurn: (t, failures) => this.#failTurn(t, failures),
      stopped: (t) => this.#stopped(t),
      changed: (id) => this.#changed(id),
    }).run(turn, settings, signal);
  }

  /** Excerpts stored on old user messages (book search was removed in 3.0.0); new turns have none. */
  async #sources(turn: Turn): Promise<PromptSource[]> {
    const userMessage = this.#deps.store.turnMessages(turn.id).find((m) => m.kind === "user");
    return Array.isArray(userMessage?.data?.sources) ? (userMessage!.data.sources as PromptSource[]) : [];
  }

  #history(turn: Turn, settings: Settings): string {
    const { store } = this.#deps;
    const entries: HistoryEntry[] = [];
    for (const previous of store.listTurns(turn.conversationId)) {
      if (previous.seq >= turn.seq) break;
      entries.push({ role: "user", text: userHistoryText(previous.text) });
      const result = previous.result as any;
      if (!result) continue;
      if (result.kind === "answer") entries.push({ role: "result", text: `${vendorLabel(result.vendor)}の回答：${head(result.text, 3000)}` });
      else if (result.kind === "council") entries.push({ role: "result", text: councilHistoryText(result as CouncilResult) });
      else if (result.kind === "instruction") entries.push({ role: "result", text: `実装AI向け指示書（${vendorLabel((result as InstructionResult).author)}が書き、${vendorLabel((result as InstructionResult).reviewer)}がレビュー）：${head((result as InstructionResult).instruction, 3000)}` });
      else if (result.kind === "verify") {
        // 3.0.x record (the analysis was removed in 3.1.0): read without the removed types; only what was stored.
        const counts = result.counts ?? {};
        entries.push({ role: "result", text: `旧版の記録・検証結果の判定（${String(result.targetLabel ?? "")}）：合格${counts.pass ?? 0}・不合格${counts.fail ?? 0}・確認できない${counts.unknown ?? 0}${typeof result.fix?.instruction === "string" ? `／次の修正指示書：${head(result.fix.instruction, 2000)}` : ""}` });
      } else if (result.kind === "agreed") {
        entries.push({ role: "result", text: `${result.source === "user_adopted_review_loop" ? "利用者が採用した計画（交互レビューの最終案）" : result.source === "user_adopted_lead_plan" ? "利用者が採用した計画（主導AIの最新案・AI同士は未合意）" : result.source === "user_adopted_peer_plan" ? "利用者が採用した計画（確認役の最新案・AI同士は未合意）" : result.source === "plan_summary" ? "利用者が承認した計画書" : result.purpose === "plan" ? "合意した計画" : "合意した結論"}：${head(result.proposal, 6000)}` });
      } else if (result.kind === "review_loop") {
        const open = (result.openBlocking ? `／未解決の重大指摘${result.openBlocking}件` : "") + (result.disputed ? `／対立${result.disputed}件` : "");
        entries.push({ role: "result", text: `交互レビューの最終案（第${result.finalRevision ?? 0}版・終了理由 ${result.reason}）：${head(result.finalDraft ?? "", 3000)}${open}` });
      } else if (result.kind === "awaiting_user") {
        entries.push({role:"result",text:"必須の目的確認（今回の利用者入力はこの質問への回答）："+(result.questions ?? []).join("／")});
      } else if (result.kind === "no_agreement") {
        entries.push({
          role: "result",
          text:
            "合意に至らず。"+previous.participants.map(v=>`${vendorLabel(v)}の推奨：${head(result.proposals?.[v] ?? "",1500)}`).join("／") +
            (result.openPoints?.length ? `／未合意点：${result.openPoints.join("、")}` : ""),
        });
      }
    }
    const budget = 12000;
    return historySection(entries, Math.max(0, Math.min(budget, settings.council.historyChars)));
  }

  async #call(turn: Turn, settings: Settings, vendor: Vendor, round: number, system: string, prompt: string, signal: AbortSignal, outputSchema?: Record<string, unknown>): Promise<CallResult> {
    if(signal.aborted || turn.participants.some(v=>!this.#deps.getSettings().cli[v].enabled)) return {ok:false,kind:'stopped',message:'AI利用をOFFにしたため停止',detail:'',exitCode:null,durationMs:0};
    const { store, events, callAi } = this.#deps;
    const cli = settings.cli[vendor];
    const run = store.startRun({ turnId: turn.id, vendor, model: cli.model || null, round });
    events.emit({ type: "run", conversationId: turn.conversationId, turnId: turn.id, vendor, state: "started" });
    this.#changed(turn.conversationId);
    let result: CallResult;
    try {
      // 4.0.0: no work folder (the API cannot open files; the feature was removed with the CLIs).
      const webSearch=(turn.mode==='single'||turn.mode==='multi'&&!!store.getKv(COUNCIL_STATE_PREFIX+turn.id))?searchForCall(turn.webSearch,cli,turn.mode,round):undefined;
      result = await callAi({ vendor, system:webSearch?withWebSearchPrompt(system,webSearch.maxUses):system, prompt:webSearch?withWebSearchPrompt(prompt,webSearch.maxUses):prompt, cli, timeoutMs: settings.cli.timeoutSec * 1000, signal, ...(webSearch?{webSearch}:outputSchema ? { outputSchema } : {}) });
    } catch (error) {
      result = { ok: false, kind: "other", message: "AIの呼び出しで例外が発生しました。", detail: String(error), exitCode: null, durationMs: 0 };
    }
    store.finishRun(run.id, {
      status: result.ok ? "ok" : result.kind === "stopped" && result.stopConfirmed !== false ? "stopped" : "error",
      errorKind: result.ok ? null : result.stopConfirmed === false ? 'stop_unconfirmed' : result.kind,
      exitCode: result.ok ? 0 : result.exitCode,
      stderrTail: result.ok ? null : result.detail,
      // 4.0.1（F-F）：失敗でも、接続先が返した使用量を残す。
      usage: result.ok ? result.usage : (result.usage ?? null),
      ...(result.ok?{model:result.model}:{}),
      ...(result.observation?{observation:result.observation}:{}),
    });
    events.emit({ type: "run", conversationId: turn.conversationId, turnId: turn.id, vendor, state: "finished" });
    return result;
  }

  async #runSingle(turn: Turn, settings: Settings, sources: PromptSource[], signal: AbortSignal): Promise<void> {
    const { store } = this.#deps;
    const vendor = turn.target ?? turn.lead;
    const prompt = singlePrompt({ text: turn.text, history: this.#history(turn, settings), sources: sourcesSection(sources) });
    const webSearch=searchForCall(turn.webSearch,settings.cli[vendor],turn.mode,1);
    const structured = usesStructuredOpenAI(settings.cli[vendor])&&!webSearch;
    const result = await this.#call(turn, settings, vendor, 1, singleSystemPrompt(vendor, structured), prompt, signal, structured ? SINGLE_REPLY_SCHEMA : undefined);
    if (!result.ok) return this.#failTurn(turn, [{ vendor, failure: result }]);
    let reply:CouncilReply;
    try{reply=parseCouncilReply(result.text);}catch{
      let savedDiagnostic = false;
      // Test-only, opt-in diagnostics. Raw responses never enter conversation records or exports.
      if (process.env.T3P_SAVE_INVALID_OUTPUT === "1" && this.#deps.dataDir) {
        try {
          const folder = assertManagedPath(join(this.#deps.dataDir, "diagnostics"),this.#deps.dataDir);
          const timestamp = new Date().toISOString().replace(/:/g, "-");
          mkdirSync(folder, { recursive: true });
          writeFileSync(assertManagedPath(join(folder, `invalid-output-${timestamp}-${turn.conversationId.slice(0, 8)}.txt`),this.#deps.dataDir), redactSecrets(result.text), { encoding: "utf8", flag: "wx" });
          savedDiagnostic = true;
        } catch { /* A diagnostic write must not change the normal invalid_output result. */ }
      }
      const detail = replyControlDiagnostic(result.text).replace('本文・生出力は保存していません。', savedDiagnostic ? '伏せ字済みの診断をデータフォルダーに保存しました（画面・書き出しには含めません）。' : '本文・生出力は保存していません。');
      return this.#failTurn(turn,[{vendor,failure:{ok:false,kind:'invalid_output',message:'回答の制御形式が不正なため停止しました。自動再試行しません。',detail,exitCode:null,durationMs:result.durationMs}}]);
    }
    if(signal.aborted) return this.#stopped(turn);
    if(reply.clarification?.required) return this.#awaitUser(turn,reply,1,undefined,webSearch?sanitizeWebSources(result.webSources):undefined);
    store.addMessage({
      conversationId: turn.conversationId,
      turnId: turn.id,
      round: 1,
      author: vendor,
      recipient: "user",
      kind: "answer",
      body: reply.message,
      data: { reply, model: result.model, sources: sourceRefs(sources),...(webSearch?{webSearch:true,webSources:sanitizeWebSources(result.webSources)}:{}) },
    });
    store.updateTurn(turn.id, {
      status: "done",
      outcome: "answered",
      roundsDone: 1,
      result: { kind: "answer", vendor, text: head(reply.message, 4000) },
    });
  }

  /**
   * SPEC §40.1: the notice keeps the asking AI's own explanation (its candidates) and, in Multi, the reviewer's
   * required questions with its candidates, so the waiting box can show what the questions refer to.
   */
  #awaitUser(turn:Turn,reply:CouncilReply,round:number,peer?:{vendor:Vendor;reply:CouncilReply},webSources?:import('../../shared/web-search.ts').WebSource[]):void {
    const questions=reply.clarification!.questions;
    const author=turn.mode === "single" ? (turn.target ?? turn.lead) : turn.lead;
    // SPEC §42.2: the AI explanations kept with the notice are masked like the implementer's report (best effort, not a guarantee).
    const peerData=peer&&peer.reply.clarification?.required?{peer:{vendor:peer.vendor,questions:peer.reply.clarification.questions,context:redactSecrets(head(peer.reply.message,4000))}}:{};
    this.#deps.store.addMessage({conversationId:turn.conversationId,turnId:turn.id,round,author,recipient:"user",kind:"notice",body:questions.join("\n"),data:{clarification:reply.clarification,context:redactSecrets(head(reply.message,4000)),...peerData,...(webSources?{webSearch:true,webSources}:{})}});
    this.#deps.store.updateTurn(turn.id,{status:"done",outcome:"awaiting_user",roundsDone:round,result:{kind:"awaiting_user",clarification:reply.clarification,questions}});
  }
  #stopped(turn: Turn): void {
    const { store } = this.#deps;
    store.addMessage({ conversationId: turn.conversationId, turnId: turn.id, round: 0, author: "system", recipient: "user", kind: "notice", body: "停止しました。" });
    store.updateTurn(turn.id, { status: "stopped", outcome: "stopped" });
  }

  /** One AI's failure as a message on screen (also used the moment it fails, while the other AI may still be answering). */
  #failureMessage(turn: Turn, round: number, vendor: Vendor, failure: CallFailure, kindOverride?: string, extraData?: Record<string, unknown>): void {
    this.#deps.store.addMessage({
      conversationId: turn.conversationId,
      turnId: turn.id,
      round,
      author: "system",
      recipient: "user",
      kind: "error",
      body: `${vendorLabel(vendor)}：${failure.message}`,
      data: { vendor, kind: kindOverride ?? failure.kind, detail: failure.detail, exitCode: failure.exitCode, ...(extraData ?? {}) },
    });
  }

  #failTurn(turn: Turn, failures: Array<{ vendor: Vendor; failure: CallFailure }>, kindOverride?: string, extraData?: Record<string, unknown>, shown?: ReadonlySet<Vendor>): void {
    const { store } = this.#deps;
    if(failures.some(f=>f.failure.stopConfirmed===false)) {
      const message='停止を確認できません。実行元の状態を確認してください。自動再送はしません。';
      store.addMessage({conversationId:turn.conversationId,turnId:turn.id,round:0,author:'system',recipient:'user',kind:'error',body:message,data:{kind:'stop_unconfirmed'}});
      store.updateTurn(turn.id,{status:'error',error:{kind:'stop_unconfirmed',message}});return;
    }
    if (failures.every((f) => f.failure.kind === "stopped")) return this.#stopped(turn);
    const real = failures.filter((f) => f.failure.kind !== "stopped");
    for (const { vendor, failure } of real) if (!shown?.has(vendor)) this.#failureMessage(turn, turn.roundsDone + 1, vendor, failure, kindOverride, extraData);
    const first = real[0]!;
    store.updateTurn(turn.id, {
      status: "error",
      error: { kind: kindOverride ?? first.failure.kind, message: first.failure.message, vendor: first.vendor, detail: first.failure.detail },
    });
  }
}

function unique(items: string[]): string[] {
  return [...new Set(items.map((item) => item.trim()).filter(Boolean))];
}

function sourceRefs(sources: PromptSource[]): Array<{ label: string; title: string; page: number; filePath: string }> {
  return sources.map(({ label, title, page, filePath }) => ({ label, title, page, filePath }));
}

type ReviewSubmit = { presetId: string; presetName: string; author: ReviewRole; reviewer: ReviewRole; maxCycles: 1 | 2 | 3; start: ReviewStart; baseTurnId: string | null };

/**
 * 送信APIの review 欄（SPEC v3.1 D31-06）：「この最終案を土台に続ける」の土台だけ。役割・モデル・往復・開始方法は
 * 主導と設定で決まるので受け付けない（不正なら turn を作らない）。
 */
function parseReviewBase(value: unknown): string | null {
  if (value === undefined || value === null) return null;
  if (typeof value !== "object" || Array.isArray(value)) throw new EngineError("bad_review", "交互レビューの指定を確認できません。画面を開き直してください。");
  const v = value as Record<string, unknown>;
  if (Object.keys(v).some((k) => k !== "baseTurnId")) throw new EngineError("bad_review", "交互レビューの担当・モデル・往復は、主導と設定で決まります（3.1.0）。指定できるのは土台（baseTurnId）だけです。");
  if (v.baseTurnId !== undefined && v.baseTurnId !== null && typeof v.baseTurnId !== "string") throw new EngineError("bad_base", "土台の指定が不正です。");
  return (v.baseTurnId as string | null | undefined) ?? null;
}
