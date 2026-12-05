import { VENDORS } from "../../../shared/providers.ts";
import { useContext, useEffect, useId, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from "react";
import {BILLING_NOTICE, REASONING_WARNING, reasoningAboveLowest, warningChoice, type ModelCatalog} from '../../../shared/models.ts';
import { rememberCatalog, rememberedCatalog } from '../lib/catalog-memory.ts';
import {ModelPicker} from './ModelPicker.tsx';
import type { Turn, Vendor } from "../../../shared/types.ts";
import { destinationOf, mentionQuery, mentionRanges, mentionToken, type MentionQuery } from "../lib/mention.ts";
import { vendorName } from "../lib/format.ts";
import { composerBlockedMessage, offTargetCaption } from "../lib/composer-warning.ts";
import { type PendingModels } from '../lib/model-selection.ts';
import { AppContext, useApp } from "../context.ts";
import {supportsWebSearch,webSearchEstimate} from '../../../shared/web-search.ts';
import {sessionWebSearch,setSessionWebSearch} from '../lib/web-search-session.ts';
import { api } from "../lib/api.ts";
import { VendorBadge } from "./common.tsx";
import { IconAlert, IconArrowUp, IconChevronDown, IconStop } from "./icons.tsx";
import { Popover } from "./Popover.tsx";
import { Markdown } from "./Markdown.tsx";
import type { ReviewBase } from "../lib/review-loop.ts";

/** What the waiting box shows (SPEC §40.1): the lead's required questions, its explanation with candidates, and the reviewer's required questions. */
export type AwaitingQuestions = { questions: string[]; context?: string; peer?: { vendor: Vendor; questions: string[]; context: string } };

/**
 * SPEC v3.1 B3: the server routes every send (an @mention → one AI; one AI ON → that AI; a chosen lead → the lead's
 * 交互レビュー; otherwise the first turn). The composer only chooses 標準／深く for the first turn (D31-04).
 * The manual 交互レビュー with roles chosen here was removed (D31-06).
 */
export type ComposerPrefs = { deep: boolean };

export type ComposerProps = {
  /** AIs that are ON and connected: these can receive a message. */
  enabledVendors: Vendor[];
  /** AIs that are ON in 使うAI. Only these are shown; OFF ones stay out of the pickers. */
  onVendors: Vendor[];
  awaitingQuestions?: AwaitingQuestions;
  prefs: ComposerPrefs;
  onPrefs: (prefs: ComposerPrefs) => void;
  /** The lead the user chose for this conversation (SPEC v3.0 D3-02), or null before it is chosen. */
  lead: Vendor | null;
  onLead: (lead: Vendor | null) => Promise<void>;
  /** Calls and cycles of the lead's 交互レビュー (the default preset). */
  leadReviewCalls: number;
  leadReviewCycles: number;
  running: Turn | undefined;
  modelPending: PendingModels;
  onModelPendingChange: (vendor: Vendor, pending: boolean) => void;
  onSend: (text: string,webSearch?:boolean) => Promise<void>;
  onStop: (turn: Turn) => Promise<void>;
  draftKey: string;
  autoFocus?: boolean;
  /** 「この最終案を土台に続ける」 in a lead conversation: the next send continues that 交互レビュー (no @ allowed). */
  review?: { base: ReviewBase; caption: string; onClearBase: () => void };
};

const drafts = new Map<string, string>();
if(typeof window!=="undefined")window.addEventListener("heroes-locked",()=>drafts.clear());

export function Composer(props: ComposerProps) {
  const { prefs, onPrefs, running } = props;
  const app=useContext(AppContext),webSettings=app?.state?.settings.webSearch;
  const [webSearchOn,setWebSearchOn]=useState(sessionWebSearch);
  useEffect(()=>{if(!webSettings?.enabled){setWebSearchOn(false);setSessionWebSearch(false);}},[webSettings?.enabled]);
  const [text, setTextState] = useState(() => drafts.get(props.draftKey) ?? "");
  const [sending, setSending] = useState(false);
  const [stopping, setStopping] = useState(false);
  const [error, setError] = useState<{ code: string; message: string } | null>(null);
  const [query, setQuery] = useState<MentionQuery | null>(null);
  const [active, setActive] = useState(0);
  const area = useRef<HTMLTextAreaElement>(null);
  const backdrop = useRef<HTMLDivElement>(null);
  const composing = useRef(false);
  const listId = useId();
  const hintId = useId();

  const setText = (value: string) => {
    drafts.set(props.draftKey, value);
    setTextState(value);
    if (error) setError(null);
  };

  const council = !props.review;
  const pair = props.onVendors.length >= 2;
  const leadOn = props.lead && props.onVendors.includes(props.lead) ? props.lead : null;
  const solo: Vendor | null = council && !pair ? (props.onVendors[0] ?? null) : null;
  const writer: Vendor = leadOn ?? solo ?? props.onVendors[0] ?? "gpt";
  const destination = useMemo(() => destinationOf(text, writer, council ? "multi" : "review"), [text, writer, council]);
  const ranges = useMemo(() => mentionRanges(text), [text]);
  const blockedByRun = !!running;
  const isReview = !council;
  const reviewMention = isReview && destination.kind !== "lead";
  // The AIs this send reaches: one for an @mention or a lone ON AI, else both (also a continued 交互レビュー).
  const sendVendors: Vendor[] = isReview ? props.onVendors : destination.kind === "one" ? [destination.target] : solo ? [solo] : props.onVendors;
  const modelVendors = props.onVendors;
  const searchMode=isReview||leadOn&&destination.kind!=='one'&&!solo?'review':destination.kind==='one'||solo?'single':prefs.deep?'deep':'standard';
  const searchModels=sendVendors.flatMap(v=>app?.state?.settings.cli[v]?[app.state.settings.cli[v]]:[]);
  const supported=searchModels.filter(supportsWebSearch);
  const searchPlan=webSettings?webSearchEstimate(webSettings,searchMode,searchModels):{calls:0,searchUSD:0,rounds:[]};
  const modelChanging = sendVendors.some((v) => props.modelPending[v]);
  const invalidSelection = (isReview && sendVendors.length !== 2) || sendVendors.length === 0 || sendVendors.some((v) => !props.enabledVendors.includes(v));
  const disabledMention = destination.kind === "one" && !props.enabledVendors.includes(destination.target);
  const canSend = text.trim() !== "" && destination.kind !== "ambiguous" && !reviewMention && !blockedByRun && !sending && !modelChanging && !invalidSelection && !disabledMention;

  useLayoutEffect(() => {
    const el = area.current;
    if (!el) return;
    el.style.height = "auto";
    el.style.height = `${Math.min(el.scrollHeight, Math.round(window.innerHeight * 0.4))}px`;
  }, [text]);

  useEffect(() => {
    if (props.autoFocus) area.current?.focus();
  }, [props.autoFocus]);

  const updateQuery = (value: string, caret: number | null) => {
    const next = caret === null ? null : mentionQuery(value, caret);
    setQuery(next ? { ...next, options: next.options.filter((v) => props.enabledVendors.includes(v)) } : null);
    setActive(0);
  };

  const insertMention = (vendor: Vendor) => {
    if (!query) return;
    const token = mentionToken(vendor) + " ";
    const next = text.slice(0, query.start) + token + text.slice(query.end).replace(/^ /, "");
    setText(next);
    setQuery(null);
    const caret = query.start + token.length;
    requestAnimationFrame(() => {
      area.current?.focus();
      area.current?.setSelectionRange(caret, caret);
    });
  };

  const send = async () => {
    if (!canSend) return;
    setSending(true);
    setError(null);
    try {
      await props.onSend(text.trim(),!!webSettings?.enabled&&webSearchOn&&searchPlan.calls>0);
      setText("");
      setQuery(null);
    } catch (err) {
      const code = (err as { code?: string }).code ?? "error";
      setError({ code, message: err instanceof Error ? err.message : String(err) });
    } finally {
      setSending(false);
      area.current?.focus();
    }
  };

  const stop = async () => {
    if (!running) return;
    setStopping(true);
    setError(null);
    try {
      await props.onStop(running);
    } catch (err) {
      setError({ code: "stop", message: err instanceof Error ? err.message : String(err) });
    } finally {
      setStopping(false);
    }
  };

  const onKeyDown = (event: React.KeyboardEvent<HTMLTextAreaElement>) => {
    // Never act on keys that belong to an IME composition (Japanese input confirms with Enter).
    if (event.nativeEvent.isComposing || composing.current || event.keyCode === 229) return;
    if (query && query.options.length > 0) {
      if (event.key === "ArrowDown" || event.key === "ArrowUp") {
        event.preventDefault();
        const step = event.key === "ArrowDown" ? 1 : -1;
        setActive((i) => (i + step + query.options.length) % query.options.length);
        return;
      }
      if (event.key === "Enter" || event.key === "Tab") {
        event.preventDefault();
        insertMention(query.options[active] ?? query.options[0]!);
        return;
      }
      if (event.key === "Escape") {
        event.preventDefault();
        setQuery(null);
        return;
      }
    }
    if (event.key === "Enter" && !event.shiftKey && !event.altKey && !event.ctrlKey && !event.metaKey) {
      event.preventDefault();
      void send();
    }
  };

  const syncScroll = () => {
    if (backdrop.current && area.current) backdrop.current.scrollTop = area.current.scrollTop;
  };

  const peerOfLead: Vendor | null = leadOn ? (props.onVendors.find((v) => v !== leadOn) ?? null) : null;
  const deepOn = prefs.deep;
  const placeholder = blockedByRun
    ? "実行中です。終わるか停止すると送信できます（入力は残ります）"
    : isReview
      ? "追加の指示や、質問への回答を入力…"
      : solo
        ? `${vendorName(solo)}に相談する…`
        : leadOn
          ? `${vendorName(leadOn)}（主導）に依頼する…　@${vendorName(peerOfLead ?? "gpt")} で1回だけ宛先を変えられます`
          : "2つのAIに相談する…　@キー1・@キー2 で1回だけ宛先を1つにできます";
  const caption =
    isReview
      ? props.review!.caption
      : destination.kind === "one" && !props.onVendors.includes(destination.target)
      ? offTargetCaption(destination.target)
      : destination.kind === "one"
      ? `この1通だけ${vendorName(destination.target)}へ送ります（AIを1回呼びます）。`
      : solo
        ? `ONのAIが${vendorName(solo)}だけなので、${vendorName(solo)}が1人で答えます（AIを1回呼びます）。`
        : leadOn && peerOfLead
          ? `${vendorName(leadOn)}が書き、${vendorName(peerOfLead)}が指摘し、${vendorName(leadOn)}が直します（最大${props.leadReviewCycles}往復）。AIを最大${props.leadReviewCalls}回呼びます。実装の結果はそのまま貼れます（鍵・トークンに見える文字は伏せ字にしてから送ります）。`
          : deepOn
            ? "深く：2つのAIが候補を出して互いに採否し、相手の判定を受けて答えを直し、最終のおすすめを選びます（AIを6回呼びます）。結果は、最終結論と、ほかの候補を出します。"
            : "標準：2つのAIが別々に答えの候補を出し、互いに採否します（AIを4回呼びます）。結果は、最終結論と、ほかの候補を出します。";
  const sendLabel =
    destination.kind === "ambiguous"
      ? "送信（宛先が未確定のため無効）"
      : blockedByRun
        ? "送信（実行中のため無効）"
        : destination.kind === "one"
          ? `${vendorName(destination.target)}に送信`
          : "送信";
  const offVendors = VENDORS.filter((v) => !props.onVendors.includes(v));

  return (
    <div className="composer-wrap">
      <div className="composer">
        {query && query.options.length > 0 && (
          <div className="mention-pop" role="listbox" id={listId} aria-label="宛先の候補">
            {query.options.map((vendor, index) => (
              <button
                key={vendor}
                type="button"
                role="option"
                id={`${listId}-${vendor}`}
                aria-selected={index === active}
                className={index === active ? "mention-option is-active" : "mention-option"}
                onMouseDown={(event) => event.preventDefault()}
                onMouseEnter={() => setActive(index)}
                onClick={() => insertMention(vendor)}
              >
                <VendorBadge vendor={vendor} size="sm" />
                <span className="mention-text">
                  <span className="strong">{mentionToken(vendor)}</span>
                  <span className="muted-small">この1通だけ{vendorName(vendor)}へ</span>
                </span>
              </button>
            ))}
          </div>
        )}

        {isReview && (
          <div className="review-base" role="status">
            <span>
              <strong>第{props.review!.base.revision}版を土台に続けます。</strong>追加の指示や質問への回答を入力してください。最初に主導があなたの指示・回答を反映して書き直し、そのあと確認役が読みます。
            </span>
            <button type="button" className="btn btn-quiet btn-sm" onClick={props.review!.onClearBase}>
              土台を外す
            </button>
          </div>
        )}
        {props.awaitingQuestions && <div className="questions waiting-questions" role="status"><strong>回答を待っています</strong><ol>{props.awaitingQuestions.questions.map((q, i) => <li key={i}>{q}</li>)}</ol>
          {props.awaitingQuestions.peer && props.awaitingQuestions.peer.questions.length > 0 && <><strong>確認役（{vendorName(props.awaitingQuestions.peer.vendor)}）の必須の質問</strong><ol>{props.awaitingQuestions.peer.questions.map((q, i) => <li key={i}>{q}</li>)}</ol></>}
          {(props.awaitingQuestions.context || props.awaitingQuestions.peer?.context) && <details className="detail waiting-context"><summary>質問の背景と候補（AIの説明）</summary>{props.awaitingQuestions.context && <Markdown text={props.awaitingQuestions.context} />}{props.awaitingQuestions.peer?.context && <><p className="muted-small">確認役（{vendorName(props.awaitingQuestions.peer.vendor)}）の説明</p><Markdown text={props.awaitingQuestions.peer.context} /></>}</details>}
          <span className="muted-small">下の入力欄で答えると、その回答で協議を再開します。続行で質問を飛ばせません。</span></div>}

        <ReasoningWarning vendors={props.onVendors} />
        <div className="input-wrap">
          <div className="input-backdrop" ref={backdrop} aria-hidden="true">
            <Highlighted text={text} ranges={ranges} />
          </div>
          <textarea
            ref={area}
            className="composer-input"
            rows={2}
            value={text}
            placeholder={placeholder}
            aria-label="メッセージ"
            aria-describedby={destination.kind === "ambiguous" ? hintId : undefined}
            aria-autocomplete="list"
            aria-controls={query ? listId : undefined}
            aria-activedescendant={query ? `${listId}-${query.options[active]}` : undefined}
            onChange={(event) => {
              setText(event.target.value);
              updateQuery(event.target.value, event.target.selectionStart);
            }}
            onSelect={(event) => {
              const el = event.currentTarget;
              if (el.selectionStart !== el.selectionEnd) setQuery(null);
              else if (query || /[@＠]/.test(el.value)) updateQuery(el.value, el.selectionStart);
            }}
            onBlur={() => setQuery(null)}
            onScroll={syncScroll}
            onKeyDown={onKeyDown}
            onCompositionStart={() => {
              composing.current = true;
            }}
            onCompositionEnd={() => {
              composing.current = false;
            }}
          />
        </div>

        {modelChanging && <div className="composer-warning" role="status">モデル・推論の変更が未適用です。「AI」のチップを開いて「適用」を押すか、元に戻してから送信してください。</div>}
        {isReview && reviewMention && <div className="composer-warning" role="alert">交互レビューでは @宛先 を使えません。宛先の指定を外してください。</div>}
        {(invalidSelection || disabledMention) && <div className="composer-warning" role="alert">{composerBlockedMessage({ onVendors: props.onVendors, enabledVendors: props.enabledVendors, isReview, target: destination.kind === "one" ? destination.target : null })}</div>}
        {destination.kind === "ambiguous" && (
          <div className="composer-warning" role="alert" id={hintId}>
            <IconAlert size={14} strokeWidth={2} />
            宛先が2つあります。どちらか1つにするか、@ を外してください。
          </div>
        )}
        {blockedByRun && text.trim() !== "" && destination.kind !== "ambiguous" && !error && (
          <div className="composer-hint" role="status">
            実行中のため送信できません。終わるか停止すると送信できます（入力は残ります）。
          </div>
        )}
        {error && destination.kind !== "ambiguous" && (
          <div className="composer-warning" role="alert">
            <IconAlert size={14} strokeWidth={2} />
            {error.message}
          </div>
        )}

        <div className="composer-chips">
          {webSettings?.enabled&&<button type="button" className="chip" aria-pressed={webSearchOn} disabled={blockedByRun||sending||supported.length===0} onClick={()=>{setSessionWebSearch(!webSearchOn);setWebSearchOn(!webSearchOn);}}>Web検索 {webSearchOn?'ON':'OFF'}</button>}
          {!isReview && pair && (
            <Popover label={leadOn ? `主導（現在：${vendorName(leadOn)}）` : "主導（まだ決めていません）"} className="chip chip-ai" panelClassName="pop-wide" trigger={<LeadChipLabel lead={leadOn} peer={peerOfLead} />}>
              {(close) => <LeadMenu lead={leadOn} onVendors={props.onVendors} usable={props.enabledVendors} disabled={blockedByRun || sending} onLead={async (v) => { await props.onLead(v); close(); }} />}
            </Popover>
          )}
          {!isReview && !leadOn && !solo && (
            <div className="segmented composer-depth" role="group" aria-label="1回目の話し合いの深さ">
              <button type="button" className="seg" aria-pressed={!deepOn} disabled={blockedByRun || sending} title="第0回（独立の答え）→第1回（採否）。AIを4回呼びます" onClick={() => onPrefs({ ...prefs, deep: false })}>標準</button>
              <button type="button" className="seg" aria-pressed={deepOn} disabled={blockedByRun || sending} title="標準のあとに第2回（直し）。AIを6回呼びます" onClick={() => onPrefs({ ...prefs, deep: true })}>深く</button>
            </div>
          )}
          <Popover keepMounted label="AIとモデルの選択" className="chip chip-ai" panelClassName="pop-wide" trigger={<AiChipLabel vendors={sendVendors.length ? sendVendors : props.onVendors} />}>
            <AiPanel onVendors={props.onVendors} usable={props.enabledVendors} offVendors={offVendors} modelVendors={modelVendors} disabled={blockedByRun || sending} onModelPendingChange={props.onModelPendingChange} />
          </Popover>
          {destination.kind === "one" && <span className={`chip-note dest-${destination.target}`}>宛先：{vendorName(destination.target)}（この1通のみ）</span>}
          <div className="grow" />
          {running ? (
            <button type="button" className="send-btn is-stop" aria-label="応答を停止" title="応答を停止" disabled={stopping} onClick={() => void stop()}>
              <IconStop />
            </button>
          ) : (
            <button type="button" className="send-btn" aria-label={sendLabel} title={sendLabel} disabled={!canSend} onClick={() => void send()}>
              <IconArrowUp size={17} />
            </button>
          )}
        </div>
      </div>
      <p className="composer-caption">{caption}</p>
      {webSettings?.enabled&&webSearchOn&&<p className="composer-caption web-search-notice">{searchPlan.calls?`Web検索 ON：${searchPlan.rounds.join('・')}で、${searchPlan.rounds.length>1?'各回':''}${supported.length}つのAIが最大${webSettings.maxUses}回ずつ検索します（検索料は最大 $${searchPlan.searchUSD.toFixed(2)}）。ほかに検索結果を読む分のトークン代がかかります。実際の概算は結果に出します。`:'この形では検索しません（設定で変えられます）'}</p>}
      {webSettings?.enabled&&(webSearchOn||!supported.length)&&sendVendors.filter(v=>app?.state?.settings.cli[v]&&!supportsWebSearch(app.state.settings.cli[v])).map(v=><p className="composer-caption" key={v}>{vendorName(v)}は、このモデルで Web検索を使えるか確認できていないため、検索しません</p>)}
    </div>
  );
}

function LeadChipLabel({ lead, peer }: { lead: Vendor | null; peer: Vendor | null }) {
  if (!lead) return <>主導：未選択<IconChevronDown size={13} /></>;
  return (
    <>
      <VendorBadge vendor={lead} size="xs" role="lead" />主導 {vendorName(lead)}
      {peer && <><VendorBadge vendor={peer} size="xs" role="peer" />確認</>}
      <IconChevronDown size={13} />
    </>
  );
}

/** SPEC v3.0 D3-02: the user picks the lead after the first turn; clearing it returns to the first-turn flow. */
function LeadMenu({ lead, onVendors, usable, disabled, onLead }: { lead: Vendor | null; onVendors: Vendor[]; usable: Vendor[]; disabled: boolean; onLead: (lead: Vendor | null) => Promise<void> }) {
  const [error, setError] = useState<string | null>(null);
  const choose = async (v: Vendor | null) => { setError(null); try { await onLead(v); } catch (e) { setError(e instanceof Error ? e.message : String(e)); } };
  return (
    <div className="pop-section ai-panel">
      <p className="pop-caption">主導にするAIを押す。主導が書き、もう一方が指摘します（交互レビュー）。1回目の結果（深くなら各AIの「自分が主導なら」）を見て選べます。</p>
      <div className="ai-cards">
        {onVendors.map((vendor) => (
          <button key={vendor} type="button" className={`ai-card ai-card-${vendor}${vendor === lead ? " is-lead" : ""}`} aria-pressed={vendor === lead} disabled={disabled || !usable.includes(vendor)} onClick={() => void choose(vendor)}>
            <VendorBadge vendor={vendor} size="lg" role={vendor === lead ? "lead" : undefined} />
            <span className="ai-card-text"><strong>{vendorName(vendor)}</strong> {vendor === lead ? "主導" : ""}</span>
          </button>
        ))}
      </div>
      {lead && <button type="button" className="btn btn-quiet btn-sm" disabled={disabled} onClick={() => void choose(null)}>主導を外す（主導なしの話し合いに戻す）</button>}
      {error && <p className="inline-error" role="alert">{error}</p>}
    </div>
  );
}

/** SPEC v3.0 §A5: above the input, in the warning colour, only when an ON AI's reasoning is above the lowest. */
/** 4.0.0: the reasoning level is not sent to the API, so there is nothing to warn about. Kept so the layout stays the same. */
function ReasoningWarning(_props: { vendors: Vendor[] }) {
  return null;
}

function useModelSummary() {
  const { state } = useApp();
  return (vendor: Vendor) => {
    const cli = state?.settings.cli[vendor];
    // 4.0.1：推論の指定は API に送らないので、モデル名だけを出す。
    return cli?.model || "既定";
  };
}

function AiChipLabel({ vendors }: { vendors: Vendor[] }) {
  const summary = useModelSummary();
  return (
    <>
      {vendors.map((v) => <VendorBadge key={v} vendor={v} size="xs" />)}
      AI
      <span className="chip-sub">{vendors.map((v) => summary(v).split(" · ")[0]).join(" / ")}</span>
      <IconChevronDown size={13} />
    </>
  );
}

/** ON AIs with their model and reasoning level (the models every send of this conversation uses). */
function AiPanel({ onVendors, usable, offVendors, modelVendors, disabled, onModelPendingChange }: { onVendors: Vendor[]; usable: Vendor[]; offVendors: Vendor[]; modelVendors: Vendor[]; disabled: boolean; onModelPendingChange: (vendor: Vendor, pending: boolean) => void }) {
  const summary = useModelSummary();
  return (
    <div className="pop-section ai-panel">
      <p className="pop-caption">この会話で使うAIとモデル</p>
      <div className="ai-cards">
        {onVendors.map((vendor) => (
          <div key={vendor} className={`ai-card ai-card-${vendor}`}>
            <VendorBadge vendor={vendor} size="lg" />
            <span className="ai-card-text">
              <strong>{vendorName(vendor)}</strong>
              <span className="pop-desc">{usable.includes(vendor) ? summary(vendor) : "未接続（接続状態を確認してください）"}</span>
            </span>
          </div>
        ))}
      </div>
      {modelVendors.length > 0 && (
        <div className="composer-models" role="group" aria-label="モデルと推論レベル">
          {modelVendors.map((v) => <ModelPicker key={v} vendor={v} compact disabled={disabled} onPendingChange={onModelPendingChange} />)}
        </div>
      )}
      {offVendors.length > 0 && <p className="pop-desc">{offVendors.map(vendorName).join("・")} はOFFのため表示していません（左の「このアプリで使う」でONにすると出ます）。</p>}
      <p className="composer-billing-note">{BILLING_NOTICE}</p>
    </div>
  );
}

function Highlighted({ text, ranges }: { text: string; ranges: ReturnType<typeof mentionRanges> }) {
  const parts: ReactNode[] = [];
  let at = 0;
  for (const range of ranges) {
    if (range.start > at) parts.push(text.slice(at, range.start));
    parts.push(
      <mark key={range.start} className={`mention-mark mark-${range.vendor}`}>
        {text.slice(range.start, range.end)}
      </mark>,
    );
    at = range.end;
  }
  parts.push(text.slice(at) + "\n");
  return <>{parts}</>;
}
