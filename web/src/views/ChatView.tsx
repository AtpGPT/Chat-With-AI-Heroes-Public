import { VENDORS } from "../../../shared/providers.ts";
import { InsightPanel } from "../components/InsightPanel.tsx";
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import type { Conversation, ConversationDetail, Message, Turn, Vendor } from "../../../shared/types.ts";
import { api, errorText, post } from "../lib/api.ts";
import { createDebouncer } from "../lib/events.ts";
import {isModelActionPending,PENDING_MODEL_NOTICE,type PendingModels} from '../lib/model-selection.ts';
import { vendorName } from "../lib/format.ts";
import { readStored, writeStored } from "../lib/storage.ts";
import { buildRows, runningTurn, type Row } from "../lib/timeline.ts";
import { conversationStatus, conversationSummary, MODE_LABELS } from "../lib/conversation-status.ts";
import { useApp } from "../context.ts";
import {ConnectionBadges} from "../components/ConnectionBadges.tsx";
import { Composer, type AwaitingQuestions, type ComposerPrefs } from "../components/Composer.tsx";
import { rowDomId, Timeline, type Filter, type TurnAction } from "../components/Timeline.tsx";
import { ViewHeader } from "../components/ViewHeader.tsx";
import { Menu } from "../components/Menu.tsx";
import { Dialog } from "../components/Dialog.tsx";
import { InlineError, VendorBadge } from "../components/common.tsx";
import { IconArrowUp, IconChevronDown, IconDots, IconPencil, IconStop, IconTrash } from "../components/icons.tsx";
import { leadReviewCaption, type ReviewBase } from "../lib/review-loop.ts";
import { ledgerNeedsAck } from "../lib/review-adopt.ts";
import { reviewMaxCalls } from "../../../shared/review-loop.ts";

/** SPEC v3.1 D31-04: 標準／深く, the last choice for every conversation (default 標準). A new key: 3.0.x 深いアイデア was another feature. */
const DEEP_KEY = "t3p.councilDepth";

/** 標準／深く: the last choice, for every conversation. (The per-conversation mode of 3.0.x is no longer read.) */
function readPrefs(): ComposerPrefs {
  return { deep: readStored<boolean>(DEEP_KEY, false) === true };
}

/** One conversation (or the empty "new chat" state when `conversationId` is null). */
export function ChatView({ conversationId }: { conversationId: string | null }) {
  const app = useApp();
  const { bus, state, navigate, modelJobs } = app;
  const [detail, setDetail] = useState<ConversationDetail | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [notFound, setNotFound] = useState(false);
  const [prefs, setPrefsState] = useState<ComposerPrefs>(() => readPrefs());
  const [filter, setFilter] = useState<Filter>("both");
  const [adoptFor, setAdoptFor] = useState<{ turn: Turn; summary: Message } | null>(null);
  const [reviewBase, setReviewBase] = useState<ReviewBase | null>(null);
  // A chosen base belongs to one conversation and one lead: drop it when either changes (review finding 10).
  useEffect(() => setReviewBase(null), [conversationId]);
  useEffect(() => { if (!detail?.lead) setReviewBase(null); }, [detail?.lead]);
  const presets = state?.settings.reviewLoop?.presets ?? [];
  const [actionBusy, setActionBusy] = useState(false);
  const [modelDrafts,setModelDrafts]=useState<PendingModels>({});
  const markModelPending=useCallback((vendor:Vendor,pending:boolean)=>setModelDrafts(prior=>prior[vendor]===pending?prior:{...prior,[vendor]:pending}),[]);
  const modelPending=useMemo<PendingModels>(()=>Object.fromEntries(VENDORS.map(v=>[v,!!modelDrafts[v]||(modelJobs[v]??0)>0])),[modelDrafts,modelJobs]);
  const scroller = useRef<HTMLDivElement>(null);
  const stickToBottom = useRef(true);

  // Loads can overlap (an action's own reload and an SSE-triggered one); only the newest request may apply.
  const loadSeq = useRef(0);
  const load = useCallback(async () => {
    if (!conversationId) return;
    const seq = ++loadSeq.current;
    try {
      const next = await api<ConversationDetail>(`/api/conversations/${encodeURIComponent(conversationId)}`);
      if (seq !== loadSeq.current) return;
      setDetail(next);
      setLoadError(null);
      setNotFound(false);
    } catch (error) {
      if (seq !== loadSeq.current) return;
      if ((error as { status?: number }).status === 404) setNotFound(true);
      else setLoadError(errorText(error));
    }
  }, [conversationId]);

  // Deleted elsewhere (another tab): the list no longer has it, so re-check and show "not found".
  useEffect(() => {
    const list = app.conversations;
    if (conversationId && detail && list.length < 200 && !list.some((c) => c.id === conversationId)) void load();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [app.conversations]);

  useEffect(() => {
    void load();
    if (!conversationId) return;
    const debounce = createDebouncer(100);
    const off = bus.on((event) => {
      if (event.type === "reconnected") debounce.run("load", () => void load());
      if ((event.type === "conversation" || event.type === "run") && event.conversationId === conversationId) debounce.run("load", () => void load());
    });
    return () => {
      off();
      debounce.cancelAll();
    };
  }, [bus, conversationId, load]);

  const setPrefs = (next: ComposerPrefs) => {
    setPrefsState(next);
    writeStored(DEEP_KEY, next.deep);
  };

  const turns = detail?.turns ?? [];
  const messages = detail?.messages ?? [];
  const runs = detail?.runs ?? [];
  const running = runningTurn(turns);
  const latest = turns.at(-1);
  const expectedModels=useMemo(()=>state?Object.fromEntries(VENDORS.map(v=>[v,{model:state.settings.cli[v].model,reasoningEffort:state.settings.cli[v].reasoningEffort??''}])):undefined,[state?.settings.cli]);

  const rows: Row[] = useMemo(() => buildRows(messages, turns, runs),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [detail]);

  const status = conversationStatus(turns, messages, runs);
  // Vendors that actually spoke here; the filter appears only when there is more than one.
  const speakers = useMemo(() => VENDORS.filter((v) => messages.some((m) => m.author === v)), [messages]);
  useEffect(() => { if (filter !== "both" && !speakers.includes(filter)) setFilter("both"); }, [speakers, filter]);

  // Keep the newest message in view while the reader is at the bottom; leave their scroll position alone otherwise.
  useLayoutEffect(() => {
    const el = scroller.current;
    if (el && stickToBottom.current) el.scrollTop = el.scrollHeight;
  }, [rows]);
  const onScroll = () => {
    const el = scroller.current;
    if (el) stickToBottom.current = el.scrollHeight - el.scrollTop - el.clientHeight < 80;
  };

  /** Scroll the conversation to a row and flash it briefly so the eye finds it. */
  const jump = useCallback((key: string) => {
    const el = document.getElementById(rowDomId(key));
    const box = scroller.current;
    if (!el || !box) return;
    stickToBottom.current = false;
    // Scroll only the conversation; scrollIntoView would also move the page around it.
    box.scrollTo({ top: el.getBoundingClientRect().top - box.getBoundingClientRect().top + box.scrollTop - 12, behavior: "smooth" });
    el.classList.add("is-flash");
    window.setTimeout(() => el.classList.remove("is-flash"), 1400);
  }, []);
  const jumpLatest = () => {
    const el = scroller.current;
    if (!el) return;
    stickToBottom.current = true;
    el.scrollTo({ top: el.scrollHeight, behavior: "smooth" });
  };
  const focusComposer = () => document.querySelector<HTMLTextAreaElement>(".composer-input")?.focus();

  const turnPost = async (turn: Turn, action: string, body: unknown = {}) => {
    await post(`/api/turns/${encodeURIComponent(turn.id)}/${action}`, action==='retry'?{...(body as object),expectedModels}:body);
    await load();
  };

  const onAction = useCallback(
    async (action: TurnAction) => {
      if(isModelActionPending(modelPending,action))throw new Error(PENDING_MODEL_NOTICE);
      if (action.type === "review_continue") {
        // SPEC v3.1 D31-06: a 交互レビュー continues only in a conversation with a lead (the server refuses otherwise).
        if (!detail?.lead) throw new Error("土台に続けるには、主導を選んでください（交互レビューは主導を選んだ会話だけで行います）。");
        setReviewBase({ turnId: action.turn.id, revision: action.revision });
        stickToBottom.current = true;
        return;
      }
      if (action.type === "review_adopt") { setAdoptFor({ turn: action.turn, summary: action.summary }); return; }
      if (action.type === "set_lead") { await setLead(action.vendor); return; }
      setActionBusy(true);
      try {
        stickToBottom.current = true;
        await turnPost(action.turn, action.type);
      } finally {
        setActionBusy(false);
      }
    },
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [load,expectedModels,modelPending,detail?.lead],
  );

  // From the empty "new chat" screen the conversation is created on first send; keep its id so a rejected
  // message (e.g. two @ recipients) does not leave a second empty conversation behind on the next try.
  const createdId = useRef<string | null>(null);
  const send = async (text: string,webSearch=false) => {
    let id = conversationId ?? createdId.current;
    if (!id) {
      const created = await api<Conversation>("/api/conversations", { method: "POST", body: {} });
      id = created.id;
      createdId.current = id;
    }
    stickToBottom.current = true;
    if (reviewBase && detail?.lead) {
      // 「この最終案を土台に続ける」: the lead's 交互レビュー continues from that draft (roles, models and cycles are the server's).
      await post(`/api/conversations/${encodeURIComponent(id)}/messages`, { text, mode: "review", review: { baseTurnId: reviewBase.turnId }, useKnowledge: false, expectedModels });
      setReviewBase(null);
    } else await post(`/api/conversations/${encodeURIComponent(id)}/messages`, {
      text,
      mode: "council",
      deep: prefs.deep,
      webSearch,
      useKnowledge: false,
      expectedModels,
    });
    if (!conversationId) navigate({ view: "chat", id });
    else await load();
  };

  const stop = async (turn: Turn) => {
    await turnPost(turn, "stop");
  };

  // Renames only emit a "conversations" event, so the sidebar list is the fresher source for the title.
  const listed = app.conversations.find((c) => c.id === conversationId);
  const conversation = detail ? { ...detail.conversation, ...(listed ?? {}) } : undefined;
  const title = conversationId ? (conversation?.title ?? "") : "新しいチャット";
  const settings = state?.settings;
  const empty = !conversationId || (detail !== null && messages.length === 0);
  const onVendors = VENDORS.filter((v) => !!settings?.cli[v].enabled);
  const chosenLead = detail?.lead ?? null;
  const leadCycles = (presets.find((p) => p.id === state?.settings.reviewLoop?.defaultPresetId) ?? presets[0])?.maxCycles ?? 2;
  const setLead = async (lead: Vendor | null) => {
    if (!conversationId) throw new Error("最初の入力を送ってから主導を選べます。");
    await post(`/api/conversations/${encodeURIComponent(conversationId)}/lead`, { lead });
    await load();
  };

  if (notFound) {
    return (
      <div className="view">
        <ViewHeader title="会話が見つかりません" />
        <div className="center-message">
          <p>この会話は削除されたか、存在しません。</p>
          <button type="button" className="btn btn-dark" onClick={() => void app.newChat()}>
            新しいチャットを始める
          </button>
        </div>
      </div>
    );
  }

  const composer = (
    <Composer
      key={conversationId ?? "new"}
      draftKey={conversationId ?? "new"}
      onVendors={onVendors}
      enabledVendors={VENDORS.filter((v) => !!state?.settings.cli[v].enabled && state?.auth[v]?.state === "ok")}
      awaitingQuestions={latest?.outcome === "awaiting_user" && latest.mode !== "review" ? requiredQuestions(messages, latest) : undefined}
      prefs={prefs}
      onPrefs={setPrefs}
      lead={chosenLead}
      onLead={setLead}
      leadReviewCycles={leadCycles}
      leadReviewCalls={reviewMaxCalls("ai_draft", leadCycles)}
      running={running}
      modelPending={modelPending}
      onModelPendingChange={markModelPending}
      onSend={send}
      onStop={stop}
      autoFocus={empty}
      review={reviewBase && chosenLead ? { base: reviewBase, caption: leadReviewCaption(chosenLead, chosenLead === "gpt" ? "claude" : "gpt", leadCycles, true), onClearBase: () => setReviewBase(null) } : undefined}
    />
  );

  const summary = detail ? conversationSummary(title, detail) : null;
  const modeLabel = status.mode ? MODE_LABELS[status.mode] : chosenLead ? "交互レビュー" : "話し合い";

  return (
    <div className="view chat-view">
      <ViewHeader
        title={
          <span className="chat-title">
            {conversation ? (
              <Menu
                label={`${title}（名前の変更・削除）`}
                align="start"
                triggerClassName="title-btn"
                trigger={
                  <>
                    <span className="title-text">{title}</span>
                    <IconChevronDown size={15} />
                  </>
                }
                items={[
                  { label: "名前を変更", icon: <IconPencil size={15} />, onSelect: () => app.renameConversation(conversation) },
                  { label: "削除", icon: <IconTrash size={15} />, danger: true, onSelect: () => app.deleteConversation(conversation) },
                ]}
              />
            ) : (
              <span className="title-text title-plain">{title}</span>
            )}
            {!empty && <span className="mode-badge" title="最新の入力の形式">{modeLabel}</span>}
            {!empty && (
              <span className={`status-pill tone-${status.tone}`} role="status" aria-live="polite">
                <span className="status-dot" aria-hidden="true" />
                {status.text}
              </span>
            )}
          </span>
        }
        actions={<>
          {running && <StopButton turn={running} onStop={stop} />}
          <ThemeToggle />
          {conversation ? (
            <Menu
              label="その他の操作"
              trigger={<IconDots size={18} />}
              items={[
                { label: "名前を変更", icon: <IconPencil size={15} />, onSelect: () => app.renameConversation(conversation) },
                { label: "削除", icon: <IconTrash size={15} />, danger: true, onSelect: () => app.deleteConversation(conversation) },
              ]}
            />
          ) : null}
        </>}
      />
      <ConnectionBadges />

      {empty ? (
        <div className="empty-chat">
          <div className="greeting">
            <span className="greeting-mark" aria-hidden="true">
              {onVendors.map((v) => <VendorBadge key={v} vendor={v} size="lg" />)}
            </span>
            <h2 className="greeting-title">何を一緒に考えますか</h2>
            <p className="greeting-sub">2つのAIが答えの候補を出し、互いに採否します。同じ案を束ね、最終結論と、ほかの候補を出します。話し合いの中身は開いて読めます。深くでは最終のおすすめも選びます。主導はそのあとで選べます。</p>
          </div>
          <div className="empty-composer">{composer}</div>
          {loadError && <InlineError message={loadError} />}
        </div>
      ) : (
        <div className="c-workspace">
        <div className="c-conversation">
          <div className="chat-subbar" role="navigation" aria-label="会話内の移動">
            {summary?.conclusion && <button type="button" className="jump-btn" onClick={() => jump(summary.conclusion!.key)}>結論へ</button>}
            <button type="button" className="jump-btn" onClick={jumpLatest}>最新へ <IconArrowUp size={12} /></button>
            {speakers.length > 1 && (
              <label className="filter-select">
                <span>表示</span>
                <select className="input" value={filter} onChange={(e) => setFilter(e.target.value as Filter)} aria-label="表示するAI">
                  <option value="both">すべてのAI</option>
                  {speakers.map((v) => <option key={v} value={v}>{vendorName(v)}だけ</option>)}
                </select>
              </label>
            )}
          </div>
          <div className="scroller" ref={scroller} onScroll={onScroll}>
            {loadError && <InlineError message={loadError} />}
            {detail === null && !loadError && <p className="loading-text">読み込み中…</p>}
            <Timeline rows={rows} filter={filter} busy={actionBusy || !!running } onAction={onAction} modelPending={modelPending} runs={runs} messages={messages} onJump={jump} lead={detail?.lead ?? null} />
          </div>
          <div className="composer-dock">{composer}</div>
        </div>
        {detail && conversationId && (
          <InsightPanel
            detail={detail}
            title={title}
            conversationId={conversationId}
            busy={!!running || actionBusy }
            onAction={onAction}
            onStop={stop}
            onJump={jump}
            onFocusComposer={focusComposer}
            onReload={load}
            pairOn={onVendors.length === 2}
            onCreateInstruction={async () => { if (!conversationId) return; stickToBottom.current = true; await post(`/api/conversations/${encodeURIComponent(conversationId)}/instruction`, { expectedModels }); await load(); }}
          />
        )}
        </div>
      )}

      <AdoptReviewDialog target={adoptFor} onClose={() => setAdoptFor(null)} onDone={load} modelPending={modelPending} />
    </div>
  );
}

function StopButton({ turn, onStop }: { turn: Turn; onStop: (turn: Turn) => Promise<void> }) {
  const [stopping, setStopping] = useState(false);
  const [error, setError] = useState<string | null>(null);
  return (
    <span className="theme-switch">
      <button type="button" className="btn btn-outline btn-sm" disabled={stopping} onClick={async () => { setStopping(true); setError(null); try { await onStop(turn); } catch (e) { setError(errorText(e)); } finally { setStopping(false); } }}>
        <IconStop />
        {stopping ? "停止しています…" : turn.mode === "review" ? "交互レビューを停止" : turn.mode === "multi" ? "話し合いを停止" : "応答を停止"}
      </button>
      {error && <span className="inline-error" role="alert">{error}</span>}
    </span>
  );
}

/** The waiting box: the lead's required questions plus, since SPEC §40.1, its explanation (candidates) and the reviewer's required questions. */
function requiredQuestions(messages: Message[], turn: Turn): AwaitingQuestions {
  const notice = messages.filter((m) => m.turnId === turn.id && m.kind === "notice" && m.data?.clarification).at(-1)?.data as { clarification?: { questions?: string[] }; context?: string; peer?: { vendor: Vendor; questions: string[]; context: string } } | undefined;
  const reply = messages.filter((m) => m.turnId === turn.id && m.author === turn.lead).at(-1)?.data?.reply;
  const result = turn.result as { questions?: string[] } | null;
  const questions = notice?.clarification?.questions ?? reply?.clarification?.questions ?? result?.questions ?? ["目的や完了条件について、AIの質問に答えてください。"];
  return { questions, context: notice?.context, peer: notice?.peer };
}
function ThemeToggle() {
  const { state, reloadState } = useApp();
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const toggle = async () => { if (!state) return; setPending(true); setError(null); try { await api("/api/settings", { method: "PUT", body: { ui: { theme: state.settings.ui.theme === "dark" ? "light" : "dark" } } }); await reloadState(); } catch (e) { setError(errorText(e)); } finally { setPending(false); } };
  return <div className="theme-switch"><button type="button" className="btn btn-quiet btn-sm" disabled={!state || pending} onClick={() => void toggle()}>{state?.settings.ui.theme === "light" ? "ダークに切替" : "ライトに切替"}</button>{error && <span className="inline-error" role="alert">{error}</span>}</div>;
}

/** 「この最終案を採用」（§9）。未解決・対立・未回答・未レビューが残る場合は明示の了承が必要。 */
function AdoptReviewDialog({ target, onClose, onDone, modelPending }: { target: { turn: Turn; summary: Message } | null; onClose: () => void; onDone: () => Promise<void>; modelPending: PendingModels }) {
  const { state } = useApp();
  const [implementer, setImplementer] = useState<"gpt" | "claude" | "">("");
  const [ack, setAck] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [pending, setPending] = useState(false);
  useEffect(() => { setImplementer(target?.turn.lead === "gpt" || target?.turn.lead === "claude" ? target.turn.lead : ""); setAck(false); setError(null); }, [target]);
  const data = target?.summary.data ?? {};
  const needs = ledgerNeedsAck(data);
  const modelChanging = isModelActionPending(modelPending, { type: "plan", turn: target?.turn });
  const expectedModels = state ? Object.fromEntries(VENDORS.map((v) => [v, { model: state.settings.cli[v].model, reasoningEffort: state.settings.cli[v].reasoningEffort ?? "" }])) : undefined;
  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!target || !implementer || pending || modelChanging || (needs.length > 0 && !ack)) return;
    setPending(true);
    setError(null);
    try {
      await post(`/api/turns/${encodeURIComponent(target.turn.id)}/adopt-review`, { finalRevision: data.finalRevision, finalHash: data.finalHash, implementer, expectedModels, acknowledgeOpenIssues: needs.length > 0 ? ack : false });
      await onDone();
      onClose();
    } catch (err) {
      setError(errorText(err));
    } finally {
      setPending(false);
    }
  };
  return (
    <Dialog open={!!target} title="この最終案を採用する" onClose={onClose}>
      <form className="stack" onSubmit={submit}>
        <p className="muted-text">第{data.finalRevision}版の全文を「あなたが採用した最終案」として保存します。AI同士の合意ではありません。AIは呼び出しません。このアプリは実装しません。実装は、書き出した資料をあなたの契約するAIに渡して行います。</p>
        {needs.length > 0 && (
          <div className="note adopt-needs" role="alert">
            <strong>確認が必要な点が残っています</strong>
            <ul className="plain-list">{needs.map((n) => <li key={n}>{n}</li>)}</ul>
            <label className="check-field"><input type="checkbox" checked={ack} onChange={(e) => setAck(e.target.checked)} /> 上記を確認し、この最終案を採用することを了承します（了承したことを記録します）</label>
          </div>
        )}
        <label className="field"><span>実装を任せる予定のAI（記録に残すだけです）</span><select className="input" value={implementer} onChange={(e) => setImplementer(e.target.value as "gpt" | "claude" | "")}><option value="">選んでください</option><option value="gpt" disabled={!state?.settings.cli.gpt.enabled}>APIキー1 · {state?.settings.cli.gpt.model || "モデル未設定"}</option><option value="claude" disabled={!state?.settings.cli.claude.enabled}>APIキー2 · {state?.settings.cli.claude.model || "モデル未設定"}</option></select></label>
        
        <InlineError message={modelChanging ? PENDING_MODEL_NOTICE : error} />
        <div className="dialog-actions"><button type="button" className="btn btn-quiet" onClick={onClose}>キャンセル</button><button className="btn btn-dark" disabled={pending || modelChanging || !implementer || (needs.length > 0 && !ack)}>最終案を採用する</button></div>
      </form>
    </Dialog>
  );
}
