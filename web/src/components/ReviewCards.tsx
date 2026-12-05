import { useState } from "react";
import type { Message, Run, Turn, Vendor } from "../../../shared/types.ts";
import { REVIEW_STOP_LABELS, type ReviewIssue, type ReviewStopReason } from "../../../shared/review-loop.ts";
import { isVendor } from "../../../shared/providers.ts";
import { errorText } from "../lib/api.ts";
import { vendorName } from "../lib/format.ts";
import { Markdown } from "./Markdown.tsx";
import { CopyButton, InlineError, RolePill, Time, VendorBadge } from "./common.tsx";
import { IconAlert, IconCheckCircle, IconExchange, IconPlan } from "./icons.tsx";
import type { TurnAction } from "./Timeline.tsx";

const SEVERITY: Record<string, string> = { critical: "Critical", important: "Important", minor: "Minor" };
const STATUS: Record<string, string> = { open: "未対応", accepted: "反映済み（確認待ち）", rejected: "反論（確認待ち）", resolved: "解決", withdrawn: "取り下げ", disputed: "対立" };
const REQUIREMENT: Record<string, string> = { verified: "確認済み", unverified: "未確認", violated: "満たしていない" };
const CHECK: Record<string, string> = { resolved: "解決", still_open: "未解決", withdrawn: "取り下げ" };

function runFor(runs: Run[], message: Message): Run | undefined {
  return runs.find((r) => r.turnId === message.turnId && r.round === message.data?.callNo);
}

/** Reported model when the CLI reported one; otherwise the requested one marked 未報告. */
export function modelText(run: Run | undefined, requested: string | null | undefined): string {
  const reported = run?.observation?.reportedModels ?? [];
  if (reported.length) return `${reported.join("・")}（報告値）`;
  return `${requested || run?.observation?.requestedModel || "モデル未設定"}（希望値・未報告）`;
}

function usageText(run: Run): string {
  const u = run.observation?.usage;
  if (!u) return "利用量：未報告";
  const f = (v: number | null) => (v === null ? "未報告" : String(v));
  return `入力 ${f(u.input)} / 出力 ${f(u.output)} / キャッシュ読取 ${f(u.cacheRead)} / キャッシュ書込 ${f(u.cacheWrite)}`;
}

function IssueTable({ issues, showStatus = false }: { issues: ReviewIssue[]; showStatus?: boolean }) {
  if (!issues.length) return <p className="muted-small">なし</p>;
  return (
    <div className="table-wrap">
      <table className="review-table">
        <thead>
          <tr>
            <th className="col-id">ID</th>
            <th className="col-id">重要度</th>
            <th>内容</th>
            <th>修正案</th>
            <th>場所</th>
            {showStatus && <th>状態</th>}
          </tr>
        </thead>
        <tbody>
          {issues.map((i) => (
            <tr key={i.id}>
              <td className="mono col-id">{i.id}</td>
              <td className="col-id"><span className={`tag sev-${i.severity}`}>{SEVERITY[i.severity] ?? i.severity}</span></td>
              <td>{i.claim}</td>
              <td>{i.suggestion || "—"}</td>
              <td>{i.location || "—"}</td>
              {showStatus && <td>{STATUS[i.status] ?? i.status}</td>}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

export function ReviewStepCard({ message, turn, runs }: { message: Message; turn: Turn | undefined; runs: Run[] }) {
  const data = message.data ?? {};
  const run = runFor(runs, message);
  const vendor: Vendor | null = isVendor(message.author) ? message.author : null;
  const isReview = message.kind === "review";
  const title = data.carriedFrom
    ? `前回の最終案（第${data.carriedRevision}版）を第1版として引き継ぎ`
    : isReview
      ? `レビュー（${data.reviewNo ?? "?"}回目・第${data.draftRevision ?? "?"}版）`
      : data.continuation
        ? `あなたの指示・回答を反映した改訂・第${data.revision ?? "?"}版`
        : `${message.kind === "draft" ? "初稿" : "改訂"}・第${data.revision ?? "?"}版`;
  return (
    <article className={`row-ai review-step review-${message.kind}`} aria-label={title}>
      {vendor ? <VendorBadge vendor={vendor} size="xl" role={isReview ? "peer" : "lead"} /> : <span className="badge badge-xl app-avatar" aria-hidden="true"><IconExchange size={16} /></span>}
      <div className="ai-col">
        <div className="ai-meta">
          <strong className={vendor ? `ai-name vendor-text-${vendor}` : "ai-name"}>{vendor ? vendorName(vendor) : "アプリ"}</strong>
          {vendor && <RolePill vendor={vendor} role={isReview ? "peer" : "lead"}>{isReview ? "直す（確認役）" : "書く（作成役）"}</RolePill>}
          <span className="ai-step">{title}</span>
          {vendor && <span className="ai-model" title="希望したモデル／接続先が報告したモデル">{modelText(run, data.requestedModel)}</span>}
          <Time iso={message.createdAt} className="ai-time" />
        </div>
        <div className={vendor ? `ai-bubble ai-bubble-${vendor}` : "ai-bubble"}>
        {data.parseFallback ? (
          <>
            <p className="composer-warning" role="alert">
              <IconAlert size={14} strokeWidth={2} />
              AIの回答形式を読めませんでした（{String(data.parseError ?? "不明")}）。原文をそのまま表示しています。自動で再試行しません。
            </p>
            <pre className="pre review-raw">{message.body}</pre>
          </>
        ) : isReview ? (
          <>
            {message.body && <p>{message.body}</p>}
            <h4 className="card-subhead">要件の確認</h4>
            <div className="table-wrap">
              <table className="review-table">
                <thead><tr><th>要件</th><th className="col-id">判定</th><th>根拠</th></tr></thead>
                <tbody>
                  {(data.requirements ?? []).map((r: any, i: number) => (
                    <tr key={i}><td>{r.item}</td><td className={`col-id req-${r.status}`}>{REQUIREMENT[r.status] ?? r.status}</td><td>{r.note || "—"}</td></tr>
                  ))}
                </tbody>
              </table>
            </div>
            {(data.checks ?? []).length > 0 && (
              <>
                <h4 className="card-subhead">前回までの指摘の確認</h4>
                <ul className="plain-list">
                  {(data.checks as any[]).map((c) => (
                    <li key={c.id}><span className="mono">{c.id}</span>：{CHECK[c.result] ?? c.result}{c.note ? ` — ${c.note}` : ""}</li>
                  ))}
                </ul>
              </>
            )}
            {(data.unanswered ?? []).length > 0 && <p className="muted-small">作成担当が回答しなかった指摘：{(data.unanswered as string[]).join("、")}</p>}
            <h4 className="card-subhead">新しい指摘</h4>
            <IssueTable issues={data.issues ?? []} />
          </>
        ) : (
          <>
            {data.tooLong && <p className="composer-warning" role="alert"><IconAlert size={14} strokeWidth={2} />この版は20,000文字を超えたため採用せず、ここで止めました（自動で要約しません）。</p>}
            <details className="proposal" open={message.kind === "draft" || !!data.carriedFrom}>
              <summary>案の本文（{(data.chars ?? message.body.length).toLocaleString("ja-JP")}文字）</summary>
              <Markdown text={message.body} className="md md-answer" />
            </details>
            {message.kind === "revision" && !data.continuation && (
              <details className="detail">
                <summary>指摘への対応表（{(data.responses ?? []).length}件）</summary>
                <ul className="plain-list">
                  {(data.responses ?? []).map((r: any) => (
                    <li key={r.id}><span className="mono">{r.id}</span>：{r.decision === "accept" ? "採用" : "不採用"}{r.reason ? ` — ${r.reason}` : ""}</li>
                  ))}
                  {(data.unanswered ?? []).map((id: string) => (
                    <li key={id}><span className="mono">{id}</span>：回答なし（次のレビューへ「未回答」として渡しました）</li>
                  ))}
                </ul>
              </details>
            )}
            {(data.questions ?? []).length > 0 && <p className="muted-small">作成担当からの質問：{(data.questions as string[]).join("／")}</p>}
            {(data.optionalQuestions ?? []).length > 0 && <p className="muted-small">作成担当からの任意の質問（答えなくても進みます）：{(data.optionalQuestions as string[]).join("／")}</p>}
          </>
        )}
        {vendor && (
          <p className="muted-small step-usage">
            {/* 4.0.1：推論の指定は API に送らないので表示しない */}呼び出し {data.callNo ?? "?"}回目{run ? ` · ${usageText(run)}` : ""}
          </p>
        )}
        </div>
      </div>
    </article>
  );
}

/** Long text shows its beginning; the reader opens the rest when needed. */
function ClampedMarkdown({ text }: { text: string }) {
  const [open, setOpen] = useState(false);
  const long = text.length > 600 || text.split("\n").length > 14;
  return (
    <>
      <div className={long && !open ? "conclusion-body is-clamped" : "conclusion-body"}>
        <Markdown text={text} className="md md-answer" />
      </div>
      {long && <button type="button" className="btn btn-quiet btn-sm" aria-expanded={open} onClick={() => setOpen(!open)}>{open ? "折りたたむ" : "全文を見る"}</button>}
    </>
  );
}

export function ReviewSummaryCard({ message, turn, runs, messages, latest, busy, onAction, lead }: { message: Message; turn: Turn | undefined; runs: Run[]; messages: Message[]; latest: boolean; busy: boolean; onAction: (action: TurnAction) => Promise<void>; lead?: Vendor | null }) {
  const data = message.data ?? {};
  const reason = data.reason as ReviewStopReason;
  const issues: ReviewIssue[] = data.issues ?? [];
  const blocking = issues.filter((i) => i.severity !== "minor" && ["open", "accepted", "rejected"].includes(i.status));
  const disputed = issues.filter((i) => i.status === "disputed");
  const minor = issues.filter((i) => i.severity === "minor" && ["open", "accepted", "rejected"].includes(i.status));
  const resolved = issues.filter((i) => i.status === "resolved" || i.status === "withdrawn");
  const turnRuns = runs.filter((r) => r.turnId === message.turnId).sort((a, b) => a.round - b.round);
  const raw = reason === "format_unreadable" ? messages.filter((m) => m.turnId === message.turnId && m.data?.parseFallback === true).at(-1) : undefined;
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const act = async (action: TurnAction) => {
    setPending(true);
    setError(null);
    try {
      await onAction(action);
    } catch (e) {
      setError(errorText(e));
    } finally {
      setPending(false);
    }
  };
  // SPEC v3.1 D31-06: a 交互レビュー continues only in a conversation with a lead (old manual reviews may have none).
  const continuable = latest && !!turn && turn.status === "done" && (data.finalRevision ?? 0) > 0;
  const canContinue = continuable && !!lead;
  const canAdopt = latest && !!turn && turn.status === "done" && turn.outcome === "finished" && (data.finalRevision ?? 0) > 0;
  const good = reason === "reviewer_satisfied";
  return (
    <div className="row-center">
      <section className={`card card-wide review-summary${good ? " is-good" : ""}`} aria-label="交互レビューの結果">
        <div className="card-head">
          {good ? <IconCheckCircle size={18} /> : <IconAlert size={18} />}
          <h2 className="card-title">交互レビューの結果</h2>
          <span className="muted-small">{message.body || REVIEW_STOP_LABELS[reason]}</span>
          <Time iso={message.createdAt} className="muted-small card-time" />
        </div>
        <p className="muted-small">
          {data.preset?.name ?? "プリセット"} · 作成 {data.preset ? vendorName(data.preset.author.vendor) : "?"} · レビュー {data.preset ? vendorName(data.preset.reviewer.vendor) : "?"} · {data.cycles ?? 0} / {data.preset?.maxCycles ?? "?"}往復 · AI呼び出し {data.calls ?? 0} / {data.maxCalls ?? "?"}回
        </p>
        {raw && (
          <div className="composer-warning" role="alert">
            <IconAlert size={14} strokeWidth={2} />
            AI の回答形式を読めませんでした。原文を確認し、続ける場合は新しい入力で指示してください。
          </div>
        )}
        {raw && <pre className="pre review-raw">{raw.body}</pre>}
        {(data.finalRevision ?? 0) > 0 ? (
          <div className="outline-box">
            <div className="box-head">
              <h3 className="box-title">最終案（第{data.finalRevision}版{data.finalReviewed ? "" : "・この版はまだレビューされていません"}）</h3>
              <CopyButton text={data.finalDraft ?? ""} label="最終案をコピー" />
            </div>
            <ClampedMarkdown text={data.finalDraft ?? ""} />
          </div>
        ) : (
          <p className="muted-small">採用できる最終案はありません。</p>
        )}
        <p className="review-counts">
          <span className={blocking.length ? "count-chip is-warn" : "count-chip"}>未解決の重大指摘 {blocking.length}</span>
          <span className={disputed.length ? "count-chip is-warn" : "count-chip"}>対立 {disputed.length}</span>
          <span className="count-chip">Minor {minor.length}</span>
          <span className="count-chip">解決・取り下げ {resolved.length}</span>
        </p>
        <details className="detail">
        <summary>指摘の内訳を見る</summary>
        <div className="two-col">
          <div className="soft-box">
            <h3 className="card-subhead">未解決の重大指摘（{blocking.length}）</h3>
            <IssueTable issues={blocking} showStatus />
          </div>
          <div className="soft-box">
            <h3 className="card-subhead">対立した指摘（{disputed.length}）</h3>
            {disputed.length === 0 ? <p className="muted-small">なし</p> : disputed.map((i) => (
              <div key={i.id} className="dispute">
                <p><span className="mono">{i.id}</span> <span className={`tag sev-${i.severity}`}>{SEVERITY[i.severity]}</span> {i.claim}</p>
                <p className="muted-small">作成担当の理由：{i.authorResponses.filter((r) => r.decision === "reject").map((r) => r.reason).join("／") || "—"}</p>
                <p className="muted-small">レビュー担当の理由：{i.reviewerChecks.filter((c) => c.result === "still_open").map((c) => c.note).join("／") || "—"}</p>
              </div>
            ))}
          </div>
        </div>
        <div className="two-col">
          <div className="soft-box">
            <h3 className="card-subhead">Minor（{minor.length}）</h3>
            <IssueTable issues={minor} />
          </div>
          <div className="soft-box">
            <h3 className="card-subhead">解決済み・取り下げ（{resolved.length}）</h3>
            <IssueTable issues={resolved} showStatus />
          </div>
        </div>
        </details>
        {(data.requirements ?? []).some((r: any) => r.status === "violated") && <p className="muted-small">満たしていない要件：{(data.requirements as any[]).filter((r) => r.status === "violated").map((r) => r.item).join("、")}</p>}
        {(data.questions ?? []).length > 0 && (
          <div className="questions">
            <h3 className="card-subhead">利用者への質問（「この最終案を土台に続ける」で回答を送ります）</h3>
            <ol>{(data.questions as string[]).map((q, i) => <li key={i}>{q}</li>)}</ol>
          </div>
        )}
        {(data.optionalQuestions ?? []).length > 0 && (
          <div className="questions">
            <h3 className="card-subhead">任意の質問（答えなくても進みます。答えるなら「この最終案を土台に続ける」で送ります）</h3>
            <ol>{(data.optionalQuestions as string[]).map((q, i) => <li key={i}>{q}</li>)}</ol>
          </div>
        )}
        <details className="detail">
          <summary>呼び出し {turnRuns.length}回の記録（希望モデル・報告モデル・利用量）</summary>
          <ul className="plain-list">
            {turnRuns.map((r) => (
              <li key={r.id}>{r.round}回目 · {vendorName(r.vendor)} · {r.status} · 希望 {r.observation?.requestedModel ?? r.model ?? "モデル未設定"} · 報告 {r.observation?.reportedModels?.length ? r.observation.reportedModels.join("・") : "未報告"} · {usageText(r)}</li>
            ))}
          </ul>
        </details>
        {(continuable || canAdopt) && turn && (
          <div className="card-actions">
            <span className="muted-small">終了の判断はアプリが行いました。続けるか、最終案を採用するかはあなたが決めます。{continuable && !lead ? "この最終案を土台に続けるには、先に主導を選んでください（交互レビューは主導を選んだ会話だけで行います）。" : ""}</span>
            <div className="btn-row">
              {canContinue && (
                <button type="button" className="btn btn-outline" disabled={busy || pending} onClick={() => void act({ type: "review_continue", turn, revision: data.finalRevision })}>
                  <IconExchange size={15} />
                  この最終案を土台に続ける
                </button>
              )}
              {canAdopt && (
                <button type="button" className="btn btn-dark" disabled={busy || pending} onClick={() => void act({ type: "review_adopt", turn, summary: message })}>
                  <IconPlan size={15} />
                  この最終案を採用
                </button>
              )}
            </div>
          </div>
        )}
        <InlineError message={error} />
      </section>
    </div>
  );
}
