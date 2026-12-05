import { isVendor } from "../../../shared/providers.ts";
import { memo, useEffect, useState } from "react";
import type { Message, Run, Turn, Vendor } from "../../../shared/types.ts";
import { ReviewStepCard, ReviewSummaryCard } from "./ReviewCards.tsx";
import { elapsedText, stepProgress, STEP_LABELS, type AiRole, type AiVariant, type Row } from "../lib/timeline.ts";
import { formatDate, formatTime, timeZoneLabel, vendorName } from "../lib/format.ts";
import { Markdown } from "./Markdown.tsx";
import { CopyButton, RolePill, SourceChips, Tag, Time, VendorBadge } from "./common.tsx";
import {WebSources,SearchCostLine} from './WebSources.tsx';
import {webSourcesText} from '../../../shared/web-search.ts';
import { AdoptedCard, ErrorCard, LegacyCard, TurnActionsCard } from "./cards.tsx";
import { CouncilResultCard, CouncilRoundsRow } from "./CouncilCards.tsx";
import { InstructionCard } from "./V3Cards.tsx";
import {isModelActionPending,type PendingModels} from '../lib/model-selection.ts';
import { splitTrailingControl } from "../../../shared/fallback-text.ts";

export type Filter = "both" | Vendor;

type TimelineProps = {
  rows: Row[];
  filter: Filter;
  busy: boolean;
  modelPending?: PendingModels;
  onAction: (action: TurnAction) => Promise<void>;
  /** Model names (requested / reported) and usage for each AI reply. */
  runs?: Run[];
  messages?: Message[];
  /** Scroll to another row. */
  onJump?: (key: string) => void;
  /** The lead the user chose for this conversation (SPEC v3.0 D3-02). */
  lead?: Vendor | null;
  /** The conversation has a work folder: only then is a missing read record worth showing. */
};

export type TurnAction =
  | { type: "retry" | "finish"; turn: Turn }
  | { type: "review_continue"; turn: Turn; revision: number }
  | { type: "review_adopt"; turn: Turn; summary: Message }
  /** SPEC v3.0 D3-02: choose the lead from the first turn's result (no AI call). */
  | { type: "set_lead"; vendor: Vendor | null };

/** DOM id of a row, for the header's jump links and the conclusion's 経緯 links. */
export const rowDomId = (key: string) => `row-${key}`;

/** One column, oldest first: your messages on the right, each AI on the left with its colored avatar. */
export function Timeline({ rows, filter, busy, onAction, modelPending, runs, messages, onJump, lead }: TimelineProps) {
  // Folded first-turn rounds: open while their turn runs, closed afterwards unless the reader toggled them.
  const [opened, setOpened] = useState<Record<string, boolean>>({});
  return (
    <div className="timeline">
      {rows.map((row) => (
        <div key={row.key} id={rowDomId(row.key)} className="tl-row">
          <RowView
            row={row}
            filter={filter}
            busy={busy}
            onAction={onAction}
            modelPending={modelPending}
            runs={runs}
            messages={messages}
            onJump={onJump}
            lead={lead}
            open={row.kind === "council_rounds" ? (opened[row.key] ?? row.live) : false}
            onToggle={() => setOpened((prior) => ({ ...prior, [row.key]: !(prior[row.key] ?? (row.kind === "council_rounds" && row.live)) }))}
          />
        </div>
      ))}
    </div>
  );
}

const RowView = memo(function RowView({ row, filter, busy, onAction, modelPending, runs, messages, lead, open, onToggle }: { row: Row; open: boolean; onToggle: () => void } & Omit<TimelineProps, "rows">) {
  const aiBlocked = 'turn' in row && !!row.turn && isModelActionPending(modelPending ?? {}, { type: 'retry', turn: row.turn });
  const hidden = (vendor: unknown) => filter !== "both" && isVendor(vendor) && vendor !== filter;
  switch (row.kind) {
    case "date":
      return (
        <div className="row-date" role="separator">
          <span>
            {formatDate(row.iso)}
            {timeZoneLabel && ` · ${timeZoneLabel}`}
          </span>
        </div>
      );
    case "user":
      return <UserRow message={row.message} turn={row.turn} />;
    case "ai":
      if (hidden(row.vendor)) return null;
      return <AiMessage message={row.message} turn={row.turn} vendor={row.vendor} role={row.role} variant={row.variant} legacy={row.legacy} runs={runs ?? []} />;
    case "pending":
      if (hidden(row.vendor)) return null;
      return <Pending vendor={row.vendor} role={row.role} turn={row.turn} startedAt={row.startedAt} round={row.round} />;
    case "legacy":
      return <LegacyCard message={row.message} turn={row.turn} />;
    case "council_rounds":
      return <CouncilRoundsRow messages={row.messages} turn={row.turn} live={row.live} open={open} onToggle={onToggle} />;
    case "instruction":
      return <InstructionCard message={row.message} turn={row.turn} messages={row.messages} latest={row.latest} />;
    case "council_result":
      return <CouncilResultCard message={row.message} turn={row.turn} messages={row.messages} latest={row.latest} busy={busy} lead={lead ?? null} onAction={onAction} runs={runs ?? []} />;
    case "adopted":
      return <AdoptedCard message={row.message} messages={messages ?? []} />;
    case "error":
      return <><ErrorCard row={row} busy={busy} onAction={onAction} aiBlocked={aiBlocked} />{row.turn?.mode==='single'&&<SearchCostLine turn={row.turn} runs={runs??[]}/>}</>;
    case "turn_actions":
      return <TurnActionsCard turn={row.turn} busy={busy} onAction={onAction} aiBlocked={aiBlocked} />;
    case "review_step":
      if (hidden(row.message.author)) return null;
      return <ReviewStepCard message={row.message} turn={row.turn} runs={runs ?? []} />;
    case "review_summary":
      return <ReviewSummaryCard message={row.message} turn={row.turn} runs={runs ?? []} messages={messages ?? []} latest={row.latest} busy={busy} onAction={onAction} lead={lead ?? null} />;
    case "notice":
      return (
        <div className="row-notice">
          <span>{row.message.body}</span>
          <span aria-hidden="true">·</span>
          <Time iso={row.message.createdAt} />
          {row.message.data?.webSearch&&<><Markdown text={row.message.data.context??''}/><WebSources enabled sources={row.message.data.webSources}/><CopyButton text={(row.message.data.context??'')+'\n'+row.message.body+webSourcesText(row.message.data.webSources)} label="回答と出典をコピー"/></>}
          <SearchCostLine turn={row.turn} runs={runs??[]}/>
        </div>
      );
  }
});

function recipientLabel(message: Message, turn?: Turn): string {
  if (message.data?.source === "user_adopted_review_loop") return "最終案を採用（交互レビュー・AI呼び出しなし）";
  if (message.data?.source === "user_adopted_lead_plan" || message.data?.source === "user_adopted_peer_plan") return "計画として採用（旧版の記録）";
  if (message.recipient === "both" && message.data?.mode === "review" && message.data?.review) {
    const review = message.data.review;
    return `${vendorName(review.author.vendor)}が書く → ${vendorName(review.reviewer.vendor)}が直す（交互レビュー）`;
  }
  if (message.data?.verify) return "旧版の記録（3.0.x の検証結果の解析）";
  if (message.data?.instruction) return `${vendorName(message.data.lead === "claude" ? "claude" : "gpt")}が書き、もう一方がレビュー（実装AI向け指示書・AIを2回）`;
  if (message.recipient === "both" && message.data?.council) return `${vendorName("gpt")}・${vendorName("claude")}（主導なし${message.data?.forceDeep !== undefined ? (message.data?.deep || message.data?.forceDeep ? "・深いアイデア" : "") : message.data?.deep ? "・深く" : "・標準"}）`;
  if (message.recipient === "both") {
    const lead: Vendor = isVendor(message.data?.lead) ? message.data.lead : "gpt";
    const others = (turn?.participants ?? message.data?.participants ?? ["gpt", "claude"]).filter((v: Vendor) => v !== lead);
    return [`${vendorName(lead)}（主導）`, ...others.map(vendorName)].join("・");
  }
  if (isVendor(message.recipient)) return vendorName(message.recipient);
  return "あなた";
}

function UserRow({ message, turn }: { message: Message; turn?: Turn }) {
  const data = message.data ?? {};
  const sources = Array.isArray(data.sources) ? data.sources.length : 0;
  const tags = [
    data.oneTime && <Tag key="once" tone={isVendor(message.recipient) ? message.recipient : "neutral"}>1回だけ</Tag>,
    data.purpose === "plan" && data.mode !== "review" && <Tag key="plan" tone="outline">旧版の記録</Tag>,
    data.mode === "review" && data.review && <Tag key="review" tone="outline">{data.review.presetName ?? "交互レビュー"} · 最大{data.review.maxCycles}往復 · {data.review.baseTurnId ? "前回の最終案を土台" : data.review.start === "user_draft" ? "入力文を初稿" : "AIが初稿"}</Tag>,
    (data.useKnowledge || sources > 0) && <Tag key="kn" tone="outline">{sources > 0 ? `個人資料 · ${sources}件` : "個人資料"}</Tag>,
  ].filter(Boolean);
  return (
    <div className="row-user">
      <div className="user-bubble">{message.body}</div>
      <div className="meta user-meta">
        <span className="sr-only">送信者</span>
        <span>あなた → {recipientLabel(message, turn)}</span>
        <span aria-hidden="true">·</span>
        <Time iso={message.createdAt} />
        {tags}
      </div>
    </div>
  );
}

/** Reported model when the CLI reported one, else the requested one marked 未報告. Nothing is guessed. */
function modelLabel(run: Run | undefined, requested: unknown): { text: string; title: string } | null {
  const reported = run?.observation?.reportedModels ?? [];
  if (reported.length) return { text: reported.join("・"), title: "接続先が報告したモデル" };
  const asked = run?.observation?.requestedModel ?? (typeof requested === "string" && requested ? requested : null);
  return asked ? { text: `${asked}（未報告）`, title: "希望したモデル。接続先はモデル名を報告していません" } : null;
}

function runOf(runs: Run[], message: Message): Run | undefined {
  let found: Run | undefined;
  for (const run of runs) if (run.turnId === message.turnId && run.round === message.round && run.vendor === message.author) found = run;
  return found;
}

export function RoleTag({ vendor, role, turn }: { vendor: Vendor; role: AiRole; turn?: Turn }) {
  if (role === "lead") return <RolePill vendor={vendor} role="lead">主導</RolePill>;
  if (role === "peer") return <RolePill vendor={vendor} role="peer">確認役</RolePill>;
  if (turn && turn.target && turn.target !== turn.lead && turn.target === vendor) return <RolePill vendor={vendor} role="peer">この1通だけ</RolePill>;
  return null;
}

const AiMessage = memo(function AiMessage({ message, turn, vendor, role, variant, legacy, runs }: { message: Message; turn?: Turn; vendor: Vendor; role: AiRole; variant: AiVariant; legacy: boolean; runs: Run[] }) {
  const reply = message.data?.reply;
  const toPeer = isVendor(message.recipient);
  const model = modelLabel(runOf(runs, message), message.data?.model);
  // SPEC §41.4: trailing control JSON is folded out of every reply for display (the saved body is unchanged).
  const fallback = reply ? splitTrailingControl(message.body) : { body: message.body, extra: null };
  return (
    <article className="row-ai" aria-label={`${vendorName(vendor)}の${legacy ? "旧版の記録" : "回答"}`}>
      <VendorBadge vendor={vendor} size="xl" role={role === "solo" ? undefined : role} />
      <div className="ai-col">
        <div className="ai-meta">
          <strong className={`ai-name vendor-text-${vendor}`}>{vendorName(vendor)}</strong>
          <RoleTag vendor={vendor} role={role} turn={turn} />
          {toPeer && <span className="ai-to">→ <span className={`strong vendor-text-${message.recipient}`}>{vendorName(message.recipient as Vendor)}</span></span>}
          {model && <span className="ai-model" title={model.title}>{model.text}</span>}
          <Time iso={message.createdAt} className="ai-time" />
          {legacy && <Tag tone="outline">旧版の記録{variant === "exchange" ? `・第${message.round}回` : ""}</Tag>}
          {variant === "step" && <Tag tone="outline">{STEP_LABELS[message.kind] ?? ""}</Tag>}
        </div>
        <div className={`ai-bubble ai-bubble-${vendor}`}>
          <Markdown text={fallback.body} className="md md-answer" />
          {reply?.parseFallback && <p className="muted-small">決められた形式で返らなかったため、応答をそのまま表示しています。</p>}
          {fallback.extra && <details className="detail"><summary>{reply?.parseFallback ? "本文の末尾にあった処理用の情報（形式外のため使っていません）" : "本文の末尾にあった処理用の情報（表示から外しました）"}</summary><pre className="muted-small">{fallback.extra}</pre></details>}
          <SourceChips sources={message.data?.sources} />
          <WebSources enabled={message.data?.webSearch} sources={message.data?.webSources}/>
          {message.data?.webSearch&&<CopyButton text={fallback.body+webSourcesText(message.data.webSources)} label="回答と出典をコピー"/>}
        </div>
        {turn?.mode==='single'&&<SearchCostLine turn={turn} runs={runs}/>}
      </div>
    </article>
  );
});

/** Re-renders every `ms` while mounted (the running display's elapsed time). */
function useTicker(ms: number): number {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => { const id = setInterval(() => setNow(Date.now()), ms); return () => clearInterval(id); }, [ms]);
  return now;
}

function Pending({ vendor, role, turn, startedAt, round }: { vendor: Vendor; role: AiRole; turn: Turn; startedAt: string | null; round: number }) {
  const now = useTicker(1000);
  const progress = stepProgress(turn, round);
  const action = turn.mode === "review" ? (vendor === turn.lead ? "案を書いています" : "案を確認しています") : progress ? `${progress.label}を書いています · ${progress.position}` : "応答を書いています";
  return (
    <div className="row-ai is-pending" role="status" aria-label={`${vendorName(vendor)}は応答中`}>
      <VendorBadge vendor={vendor} size="xl" role={role === "solo" ? undefined : role} />
      <div className="ai-col">
        <div className="ai-meta">
          <strong className={`ai-name vendor-text-${vendor}`}>{vendorName(vendor)}</strong>
          <RoleTag vendor={vendor} role={role} turn={turn} />
        </div>
        <div className="ai-bubble pending-bubble">
          <span className="typing" aria-hidden="true"><i /><i /><i /></span>
          {startedAt ? `${vendorName(vendor)}が${action}…（${formatTime(startedAt)}から・経過${elapsedText(startedAt, now)}）` : "順番を待っています…"}
          <span className="pending-total muted-small">この入力の開始から {elapsedText(turn.createdAt, now)}</span>
        </div>
      </div>
    </div>
  );
}
