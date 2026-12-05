/**
 * SPEC v3.1 B3・B4：1ターン目（主導なし）の実行。回・順番・止め方はコードで決め、AIの答えの中身で流れを変えない（D31-02）。
 * 同じ回の2つのAIは同時に呼び、第0回では相手の答えを見せない。届いた答え・失敗はその場で画面に出す（3.1.1）。
 * 次の回（相手との交換）は両方がそろってから。
 * 自動の再試行はしない。CLIのエラーでは止め、終わった回までの結果を残す。
 * 形式が崩れた回答では止めず、その本文を相手への材料として次の回へ渡す。
 */
import type { Settings } from "../config.ts";
import type { CallFailure, CallResult } from "../providers/contracts.ts";
import type { Store, Turn } from "../store.ts";
import { head, vendorLabel, type Vendor } from "../util.ts";
import { redactSecrets } from "../redact.ts";
import { councilRounds, tally, councilResultText, type CouncilResult, type Parsed, type Round0, type Round1, type Round2, type RoundNo, type TallyItem } from "../../shared/council.ts";
import { councilSystemPrompt, parseRound0, parseRound1, parseRound2, round0Prompt, round1Prompt, round2Prompt } from "./rounds.ts";
import { ROUND0_SCHEMA, ROUND1_SCHEMA, usesStructuredOpenAI } from './output-schemas.ts';
import {searchForCall,sanitizeWebSources} from '../../shared/web-search.ts';

export const COUNCIL_STATE_PREFIX = "council-v3:";
/** The lead the user chose for a conversation after its first turn (SPEC v3.0 D3-02). */
export const COUNCIL_LEAD_PREFIX = "council-lead:";
const MAX_RAW_CHARS = 60000;
/** An answer that could not be read is also kept as the AI wrote it (masked, capped) for checking later (SPEC v3.1 D31-03). */
const MAX_UNREAD_CHARS = 20000;
/** council_round messages written by 3.1.0 carry this, so the screen can tell their round names from the 3.0.x ones. */
export const COUNCIL_FORMAT = 2;

/** 送信時に決めて保存する内容（標準／深く）。続きの回はこの値だけを使う。 */
export type CouncilPlan = { formatVersion: 2; deep: boolean };

export type CouncilRunnerContext = {
  store: Store;
  call: (turn: Turn, settings: Settings, vendor: Vendor, round: number, system: string, prompt: string, signal: AbortSignal, outputSchema?: Record<string, unknown>) => Promise<CallResult>;
  history: (turn: Turn, settings: Settings) => string;
  /** `shown`: the AIs whose failure is already on screen (showFailure), so it is not written twice. */
  failTurn: (turn: Turn, failures: Array<{ vendor: Vendor; failure: CallFailure }>, shown?: ReadonlySet<Vendor>) => void;
  /** 3.1.1: puts one AI's failure on screen as soon as it happens, while the other AI may still be answering. */
  showFailure?: (turn: Turn, round: RoundNo, vendor: Vendor, failure: CallFailure) => void;
  stopped: (turn: Turn) => void;
  changed: (conversationId: string) => void;
};

type Answers = {
  r0: Map<Vendor, Parsed<Round0>>;
  r1: Map<Vendor, Parsed<Round1>>;
  /** 第2回（直し）の本文と、任意の最終のおすすめ。 */
  r2: Map<Vendor, Parsed<Round2>>;
};

export function readCouncilPlan(raw: string | null): CouncilPlan {
  try {
    const v = raw ? JSON.parse(raw) : null;
    if (v && typeof v === "object") return { formatVersion: 2, deep: v.deep === true };
  } catch { /* 下の既定値 */ }
  return { formatVersion: 2, deep: false };
}

export class CouncilRunner {
  #ctx: CouncilRunnerContext;
  constructor(ctx: CouncilRunnerContext) {
    this.#ctx = ctx;
  }

  async run(turn: Turn, settings: Settings, signal: AbortSignal): Promise<void> {
    const { store } = this.#ctx;
    const plan = readCouncilPlan(store.getKv(COUNCIL_STATE_PREFIX + turn.id));
    const vendors = turn.participants;
    const answers: Answers = { r0: new Map(), r1: new Map(), r2: new Map() };
    const done: RoundNo[] = [];
    const rounds = councilRounds(plan.deep);

    const finish = (failedRound: RoundNo | null): CouncilResult => {
      const result = buildResult({ vendors, plan, rounds, done, answers, failedRound });
      store.addMessage({ conversationId: turn.conversationId, turnId: turn.id, round: done.length, author: "system", recipient: "user", kind: "council_result", body: "", data: result });
      return result;
    };

    const stop = (failedRound: RoundNo | null) => {
      const result = finish(failedRound);
      store.updateTurn(turn.id, { result, roundsDone: done.length });
      this.#ctx.stopped(turn);
    };

    /**
     * 1回分：両方のAIを同時に呼ぶ（3.1.1：届いた答えはその場で画面に出す。失敗もその場で出す）。
     * 相手との交換（次の回）は両方がそろってから。失敗が1つでもあれば、もう一方の答えを待って残してから止める（自動再試行なし）。
     */
    const runRound = async (round: RoundNo, prompts: Map<Vendor, string>, read: (vendor: Vendor, text: string) => Parsed<unknown> | "prose", schema?: (vendor: Vendor) => Record<string, unknown> | undefined): Promise<Map<Vendor, { text: string; call: CallResult }> | null> => {
      if (signal.aborted) { stop(round); return null; }
      const shown = new Map<Vendor, { id: string; data: Record<string, unknown> }>();
      const failedEarly = new Set<Vendor>();
      const results = await Promise.all(vendors.map(async (vendor) => {
        const result = await this.#ctx.call(turn, settings, vendor, round + 1, councilSystemPrompt(vendor, vendors), prompts.get(vendor)!, signal, schema?.(vendor));
        if (result.ok) shown.set(vendor, this.#record(turn, round, vendor, result.text, read(vendor, result.text), result,!!searchForCall(turn.webSearch,settings.cli[vendor],turn.mode,round+1)));
        else if (result.kind !== "stopped" && result.stopConfirmed !== false && this.#ctx.showFailure) { this.#ctx.showFailure(turn, round, vendor, result); failedEarly.add(vendor); }
        this.#ctx.changed(turn.conversationId);
        return { vendor, result };
      }));
      const failures = results.filter((r): r is { vendor: Vendor; result: CallFailure } => !r.result.ok).map((r) => ({ vendor: r.vendor, failure: r.result }));
      const texts = new Map<Vendor, { text: string; call: CallResult }>();
      for (const { vendor, result } of results) if (result.ok) texts.set(vendor, { text: result.text, call: result });
      if (failures.length) {
        // The finished side stays on screen as written; it is not counted (the round did not finish), so its data goes.
        for (const { id, data } of shown.values()) this.#ctx.store.updateMessageData(id, { ...data, parsed: null, unfinished: true });
        const result = finish(round);
        store.updateTurn(turn.id, { result, roundsDone: done.length });
        this.#ctx.failTurn(turn, failures, failedEarly);
        return null;
      }
      return texts;
    };

    if (vendors.length !== 2) throw new Error("the first turn needs two AIs");
    const [a, b] = vendors as [Vendor, Vendor];
    const peer = (v: Vendor) => (v === a ? b : a);

    // 第0回（独立の答え）
    const history = this.#ctx.history(turn, settings);
    const structured = (vendor: Vendor,round=0) => usesStructuredOpenAI(settings.cli[vendor])&&!searchForCall(turn.webSearch,settings.cli[vendor],turn.mode,round+1);
    const r0 = await runRound(0, new Map(vendors.map((v) => [v, round0Prompt({ text: turn.text, history, structured: structured(v) })])), (v, text) => parseRound0(text, v === "claude" ? "claude" : "gpt"), v=>structured(v)?ROUND0_SCHEMA:undefined);
    if (!r0) return;
    for (const v of vendors) answers.r0.set(v, parseRound0(r0.get(v)!.text, v === "claude" ? "claude" : "gpt"));
    done.push(0);
    store.updateTurn(turn.id, { roundsDone: done.length, maxRounds: rounds.length });
    this.#ctx.changed(turn.conversationId);

    // 第1回（採否）
    // Asked for prose (the partner's point list could not be read): the answer is shown as written, not as a format failure.
    const ownPoints = (v: Vendor) => { const own = answers.r0.get(v); return own?.ok ? own.data.points : []; };
    const structuredR1 = (v: Vendor) => structured(v,1) && answers.r0.get(peer(v))!.ok;
    const r1 = await runRound(1, new Map(vendors.map((v) => [v, round1Prompt({ text: turn.text, self: v, peer: peer(v), mine: answers.r0.get(v)!, theirs: answers.r0.get(peer(v))!, structured: structuredR1(v) })])), (v, text) => (answers.r0.get(peer(v))!.ok ? parseRound1(text, ownPoints(v)) : "prose"), v=>structuredR1(v)?ROUND1_SCHEMA:undefined);
    if (!r1) return;
    for (const v of vendors) answers.r1.set(v, parseRound1(r1.get(v)!.text, ownPoints(v)));
    done.push(1);
    store.updateTurn(turn.id, { roundsDone: done.length });
    this.#ctx.changed(turn.conversationId);

    // 第2回は文章と最後のJSON。構造化出力は使わず、JSONが読めなくても止めない。
    if (rounds.includes(2)) {
      const allPoints = vendors.flatMap(v => ownPoints(v));
      const r2 = await runRound(2, new Map(vendors.map((v) => [v, round2Prompt({ text: turn.text, self: v, peer: peer(v), mine: answers.r0.get(v)!, peerRound1: answers.r1.get(peer(v))!, theirs: answers.r0.get(peer(v))! })])), (_v, text) => parseRound2(text, allPoints));
      if (!r2) return;
      for (const v of vendors) answers.r2.set(v, parseRound2(r2.get(v)!.text, allPoints));
      done.push(2);
    }

    if (signal.aborted) return stop(null);
    const result = finish(null);
    store.updateTurn(turn.id, { status: "done", outcome: "answered", roundsDone: done.length, result });
  }

  #record(turn: Turn, round: RoundNo, vendor: Vendor, raw: string, parsed: Parsed<unknown> | "prose", call: CallResult | null,webSearch=false): { id: string; data: Record<string, unknown> } {
    const model = call && call.ok ? call.model : null;
    const prose = parsed === "prose";
    const unread = !prose && !parsed.ok;
    const data: Record<string, unknown> = {
      round, format: COUNCIL_FORMAT, model,
      ...(webSearch?{webSearch:true,webSources:sanitizeWebSources(call?.ok?call.webSources:[])}:{}),
      parsed: !prose && parsed.ok ? (parsed as { data: unknown }).data : null,
      parseFallback: unread,
      ...(unread ? { raw: redactSecrets(head(raw, MAX_UNREAD_CHARS)) } : {}),
    };
    const message = this.#ctx.store.addMessage({
      conversationId: turn.conversationId, turnId: turn.id, round, author: vendor, recipient: "both", kind: "council_round",
      body: head(prose ? raw.trim() : round === 2 ? parsed.text : parsed.text || raw, MAX_RAW_CHARS),
      data,
    });
    return { id: message.id, data };
  }
}

const ANSWER_CHARS = 2000;

function buildResult(input: { vendors: Vendor[]; plan: CouncilPlan; rounds: RoundNo[]; done: RoundNo[]; answers: Answers; failedRound: RoundNo | null }): CouncilResult {
  const { vendors, answers } = input;
  // The answers themselves go into the next turn's context: round 0, and the revised answer of round 2 when it ran.
  const lastAnswers: NonNullable<CouncilResult["lastAnswers"]> = {};
  for (const v of vendors) {
    const list: Array<{ round: number; text: string }> = [];
    const first = answers.r0.get(v);
    if (first?.text) list.push({ round: 0, text: head(first.text, ANSWER_CHARS) });
    const revised = answers.r2.get(v);
    if (revised?.text.trim()) list.push({ round: 2, text: head(revised.text.trim(), ANSWER_CHARS) });
    if (list.length) lastAnswers[v] = list;
  }
  return {
    kind: "council",
    formatVersion: 2,
    deep: input.plan.deep,
    rounds: input.rounds,
    roundsDone: input.done,
    failedRound: input.failedRound,
    tally: tally(vendors.map((v) => ({ vendor: v, round0: answers.r0.get(v) ?? null, round1: answers.r1.get(v) ?? null }))),
    lastAnswers,
    ...(input.done.includes(2) ? { finalPicks: Object.fromEntries(vendors.flatMap(v => { const revised = answers.r2.get(v); return revised?.ok ? [[v, revised.data.final]] : []; })) } : {}),
  };
}

const items = (list: TallyItem[], withNote: boolean) => list.map((r) => `${r.text}${withNote && r.note ? `（${r.judgedBy ? vendorLabel(r.judgedBy) : "相手"}：${r.note}）` : ""}`).join("／");

/** 次のターンの文脈（履歴）に入れる短い文。3.0.x の結果（formatVersion 1）も読む。 */
export function councilHistoryText(result: CouncilResult): string {
  if (result.single) return `${vendorLabel(result.single)}の回答：${head(result.singleAnswer ?? "", 3000)}`;
  const old = result as CouncilResult & { weight?: string; proposals?: Partial<Record<Vendor, Array<{ text: string }>>> };
  const label = result.formatVersion === 2 ? (result.deep ? "深く" : "標準") : old.weight === "light" ? "軽い話題" : "重い話題";
  const lines = [`2つのAIの話し合いの結果（${label}）`];
  // The answers come first, so a long list cannot cut them off.
  for (const [v, list] of Object.entries(result.lastAnswers ?? {})) for (const a of list ?? []) lines.push(`${vendorLabel(v as Vendor)}の答え（第${a.round}回${a.round === 2 && result.formatVersion === 2 ? "・直した答え" : ""}）：${a.text}`);
  const t = result.tally;
  if (result.formatVersion === 2) {
    lines.push(councilResultText(result, { gpt: vendorLabel("gpt"), claude: vendorLabel("claude") }, true));
    return head(lines.join("\n"), 10000);
  }
  if (t.recommended.length) lines.push("推奨（旧版）：" + items(t.recommended, true));
  if (t.partial.length) lines.push("条件つきの点：" + items(t.partial, true));
  if (t.rejected.length) lines.push("意見が割れた点：" + items(t.rejected, true));
  if (t.unjudged.length) lines.push("判定がなかった点：" + items(t.unjudged, false));
  for (const [v, list] of Object.entries(old.proposals ?? {})) if (list?.length) lines.push(`${vendorLabel(v as Vendor)}の案（旧版）：` + list.map((p) => p.text).join("／"));
  return head(lines.join("\n"), 10000);
}
