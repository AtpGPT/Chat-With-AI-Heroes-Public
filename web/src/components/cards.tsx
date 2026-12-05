import { useState } from "react";
import type { Message, Run, Turn, Vendor } from "../../../shared/types.ts";
import { isVendor } from "../../../shared/providers.ts";
import { stoppedNotice, type Row } from "../lib/timeline.ts";
import { errorText } from "../lib/api.ts";
import { vendorName } from "../lib/format.ts";
import { Markdown } from "./Markdown.tsx";
import { CopyButton, InlineError, Time } from "./common.tsx";
import { IconAlert, IconCheckCircle, IconRetry } from "./icons.tsx";
import type { TurnAction } from "./Timeline.tsx";
import { adoptedAuthor } from "../lib/conversation-status.ts";

type ActionProps = { busy: boolean; aiBlocked?: boolean; onAction: (action: TurnAction) => Promise<void> };

/** Run a turn action and keep its error next to the buttons that triggered it. */
function useAction(onAction: ActionProps["onAction"]) {
  const [error, setError] = useState<string | null>(null);
  const [pending, setPending] = useState(false);
  const run = async (action: TurnAction) => {
    setPending(true);
    setError(null);
    try {
      await onAction(action);
    } catch (err) {
      setError(errorText(err));
    } finally {
      setPending(false);
    }
  };
  return { error, pending, run };
}

export function Questions({ questions }: { questions: unknown }) {
  if (!Array.isArray(questions) || questions.length === 0) return null;
  return (
    <div className="questions">
      <h3 className="card-subhead">AIからの質問（次の入力で答えてください）</h3>
      <ol>
        {questions.map((question, index) => (
          <li key={index}>{String(question)}</li>
        ))}
      </ol>
    </div>
  );
}

/** Retired records are kept on disk and never rendered as current results. */
export function LegacyCard({ message }: { message: Message; turn?: Turn }) {
  return <section className="card card-muted card-legacy" aria-label="旧版の記録"><h2 className="card-title">旧版の記録は表示できません</h2><Time iso={message.createdAt} /></section>;
}

/** The 交互レビュー final draft the user adopted (no AI call). */
export function AdoptedCard({ message, messages }: { message: Message; messages: Message[] }) {
  const [open, setOpen] = useState(false);
  const data = message.data ?? {};
  const author = adoptedAuthor(message, messages);
  const authorLabel = author === "user" ? "あなた" : author && isVendor(author) ? vendorName(author as Vendor) : "記録なし";
  const long = message.body.length > 320 || message.body.split("\n").length > 8;
  return (
    <section className="card card-conclusion" aria-label="採用した交互レビューの最終案">
      <div className="card-head">
        <IconCheckCircle size={18} />
        <h2 className="card-title">採用した交互レビューの最終案</h2>
        <span className="muted-small">第{data.finalRevision}版 · 作成 {authorLabel}{data.acknowledgedOpenIssues ? " · 未解決点を了承して採用" : ""} · <Time iso={message.createdAt} /></span>
      </div>
      <div className={!open && long ? "conclusion-body is-clamped" : "conclusion-body"}>
        <Markdown text={message.body} className="md md-answer" />
      </div>
      <div className="card-actions">
        {long && <button type="button" className="btn btn-outline btn-sm" aria-expanded={open} onClick={() => setOpen(!open)}>{open ? "閉じる" : "全文を見る"}</button>}
        <CopyButton text={message.body} label="最終案をコピー" />
      </div>
      <details className="detail tech-record">
        <summary>技術的な記録（採用した版・本文の識別値）</summary>
        <dl className="kv"><dt>採用した版</dt><dd>第{data.finalRevision}版（交互レビューの最終案）</dd><dt>本文の識別値</dt><dd className="mono">{data.finalHash}</dd></dl>
      </details>
      <p className="muted-small">AI同士の合意ではなく、あなたが採用した最終案です。AIは呼び出していません。</p>
    </section>
  );
}

const ERROR_KIND_LABEL: Record<string, string> = {
  stop_unconfirmed: "停止未確認",
  auth: "ログイン",
  auth_gate: "接続確認",
  quota: "利用上限",
  timeout: "時間切れ",
  cli_missing: "APIキー未設定",
  cli_args: "送信内容・モデル名",
  empty: "空の応答",
  internal: "内部エラー",
  interrupted: "中断",
  other: "その他",
};

export function ErrorCard({ row, busy, onAction,aiBlocked }: { row: Extract<Row, { kind: "error" }> } & ActionProps) {
  const { message, turn, actionable } = row;
  const data = message.data ?? {};
  const kind = typeof data.kind === "string" ? data.kind : "other";
  return (
    <div className="row-center">
      <section className="card card-error" role="group" aria-label="エラー">
        <div className="card-head">
          <IconAlert size={18} />
          <h2 className="card-title">止まりました</h2>
          <span className="tag tag-danger">{ERROR_KIND_LABEL[kind] ?? kind}</span>
          <Time iso={message.createdAt} className="muted-small card-time" />
        </div>
        <p className="error-body">{message.body}</p>
        {(data.detail || data.exitCode != null) && (
          <details className="detail">
            <summary>詳細</summary>
            {data.exitCode != null && <p className="muted-small">終了コード：{String(data.exitCode)}</p>}
            {data.detail && <pre className="pre">{String(data.detail)}</pre>}
          </details>
        )}
        {actionable && turn && <RetryFinish turn={turn} busy={busy} onAction={onAction} aiBlocked={aiBlocked} />}
      </section>
    </div>
  );
}

/** SPEC §41.1: a plan stopped by a control-format error can still adopt the issued lead candidate (user decides; no AI call). */
export function TurnActionsCard({ turn, busy, onAction,aiBlocked }: { turn: Turn } & ActionProps) {
  const text = stoppedNotice(turn);
  return (
    <div className="row-center">
      <section className={turn.status === "error" ? "card card-error" : "card card-muted"} role="group" aria-label="止まった入力">
        <div className="card-head">
          <IconAlert size={18} />
          <h2 className="card-title">{turn.status === "error" ? "止まりました" : "停止しました"}</h2>
          <Time iso={turn.updatedAt} className="muted-small card-time" />
        </div>
        <p className="error-body">{text}</p>
        {turn.error?.detail && (
          <details className="detail">
            <summary>詳細</summary>
            <pre className="pre">{turn.error.detail}</pre>
          </details>
        )}
        <RetryFinish turn={turn} busy={busy} onAction={onAction} aiBlocked={aiBlocked} />
      </section>
    </div>
  );
}

function RetryFinish({ turn, busy, onAction,aiBlocked }: { turn: Turn } & ActionProps) {
  const action = useAction(onAction);
  const stopUnconfirmed = turn.error?.kind === 'stop_unconfirmed';
  return (
    <>
      <div className="card-actions">
        <span className="muted-small">{stopUnconfirmed ? '停止を確認できないため再試行できません。「ここで終える」でも停止確認にはなりません。新しく送信する前に実行元の終了を確認してください。' : turn.mode === 'review' ? '交互レビューは再試行しません。記録を確認し、続ける場合は新しい入力で指示してください。' : turn.council ? '1回目の話し合いは再試行しません。終わった回までの結果は残っています。続けるときは新しい入力で送ってください。' : turn.v3 ? '再試行はしません。必要ならもう一度ボタンを押してください。' : '自動では再試行しません。原因を確かめてから選んでください。'}</span>
        <div className="btn-row">
          <button type="button" className="btn btn-outline" disabled={busy || action.pending} onClick={() => action.run({ type: "finish", turn })}>
            ここで終える
          </button>
          {!stopUnconfirmed && turn.mode !== 'review' && !turn.council && !turn.v3 && <button type="button" className="btn btn-dark" disabled={busy || action.pending || aiBlocked} onClick={() => action.run({ type: "retry", turn })}>
            <IconRetry size={15} />
            再試行
          </button>}
        </div>
      </div>
      <InlineError message={action.error} />
    </>
  );
}

