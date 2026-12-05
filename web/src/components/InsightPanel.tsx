import { useEffect, useRef, useState, type ReactNode } from "react";
import type { ConversationDetail, Turn } from "../../../shared/types.ts";
import { aiStances, conversationSummary, nextStep, type NextStepAction } from "../lib/conversation-status.ts";
import { errorText } from "../lib/api.ts";
import { InlineError, VendorBadge } from "./common.tsx";
import { ProviderCallDetails } from "./ProviderCallDetails.tsx";
import type { TurnAction } from "./Timeline.tsx";
import { ExportPanel } from "./V3Cards.tsx";

type Section = "calls" | "export";

/**
 * Right panel. Always visible: 要点 (議題・結論), 各AIの立場, 次にすること.
 * The long records (応答記録) stay closed with a one-word status until opened.
 */
export function InsightPanel(props: {
  detail: ConversationDetail;
  title: string;
  conversationId: string;
  busy: boolean;
  onAction: (action: TurnAction) => Promise<void>;
  onStop: (turn: Turn) => Promise<void>;
  onJump: (key: string) => void;
  onFocusComposer: () => void;
  onReload: () => Promise<void>;
  /** Both AIs are ON (the instruction needs a writer and a reviewer). */
  pairOn: boolean;
  onCreateInstruction: () => Promise<void>;
}) {
  const { detail } = props;
  const summary = conversationSummary(props.title, detail);
  const stances = aiStances(detail.turns, detail.messages, detail.runs);
  const next = nextStep(detail);
  const [open, setOpen] = useState<Partial<Record<Section, boolean>>>({});
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const sections = useRef<Partial<Record<Section, HTMLDetailsElement | null>>>({});
  useEffect(() => setError(null), [next.text]);

  const run = async (action: NextStepAction) => {
    const turn = next.turn;
    if (action.type === "jump") return props.onJump(action.key);
    if (action.type === "focus") return props.onFocusComposer();
    if (!turn) return;
    setPending(true);
    setError(null);
    try {
      if (action.type === "stop") await props.onStop(turn);
      else if (action.type === "review_continue") await props.onAction({ type: "review_continue", turn, revision: action.revision });
      else if (action.type === "review_adopt" && next.message) await props.onAction({ type: "review_adopt", turn, summary: next.message });
    } catch (e) {
      setError(errorText(e));
    } finally {
      setPending(false);
    }
  };
  const label = next.label;

  return (
    <aside className="c-insight" aria-label="この会話の要点と次にすること">
      <section className="insight-card" aria-labelledby="insight-summary">
        <h2 className="insight-label" id="insight-summary">この会話の要点</h2>
        <dl className="summary-list">
          <dt>議題</dt>
          <dd>{summary.topic || <span className="muted-small">まだありません</span>}</dd>
          <dt>結論</dt>
          <dd>
            {summary.conclusion ? (
              <button type="button" className={`summary-conclusion tone-${summary.conclusion.tone}`} onClick={() => props.onJump(summary.conclusion!.key)} title="会話のその位置へ移動">
                {summary.conclusion.text}
              </button>
            ) : (
              <span className="muted-small">まだ出ていません</span>
            )}
          </dd>
        </dl>
      </section>

      {stances.length > 0 && (
        <section className="insight-card" aria-labelledby="insight-stances">
          <h2 className="insight-label" id="insight-stances">各AIの立場</h2>
          <ul className="stance-list">
            {stances.map((stance) => (
              <li key={stance.vendor}>
                <VendorBadge vendor={stance.vendor} size="sm" role={stance.role === "solo" ? undefined : stance.role} />
                <span>
                  <strong className={`vendor-text-${stance.vendor}`}>{stance.name}</strong>
                  {stance.role === "lead" ? "（主導）" : stance.role === "peer" ? "（確認役）" : ""}：{stance.text}
                </span>
              </li>
            ))}
          </ul>
        </section>
      )}

      <section className="insight-card is-next" aria-labelledby="insight-next">
        <h2 className="insight-label" id="insight-next">次にすること</h2>
        <p className="next-text">{next.text}</p>
        {next.action && label && (
          <button
            type="button"
            className={next.action.type === "stop" ? "btn btn-outline" : "btn btn-dark"}
            disabled={pending || (props.busy && next.action.type !== "stop" && next.action.type !== "jump" && next.action.type !== "focus")}
            onClick={() => void run(next.action!)}
          >
            {pending && next.action.type === "stop" ? "停止しています…" : label}
          </button>
        )}
        <InlineError message={error} />
      </section>

      <p className="insight-label details-caption">詳細（必要なときだけ開く）</p>
      <Details title="書き出し（Markdown・ZIP）" status={detail.messages.some((m) => m.kind === "instruction_result") ? "指示書あり" : null} open={!!open.export} onToggle={(v) => setOpen((p) => ({ ...p, export: v }))} ref={(el) => (sections.current.export = el)}>
        <ExportPanel conversationId={props.conversationId} busy={props.busy} pairOn={props.pairOn} lead={detail.lead ?? null} latestInstruction={detail.messages.filter((m) => m.kind === "instruction_result").at(-1)} onCreateInstruction={props.onCreateInstruction} refreshKey={`${detail.messages.length}:${detail.turns.at(-1)?.status ?? ""}`} />
      </Details>
      <Details title="AIの応答記録・利用量" status={`${detail.runs.length}件`} open={!!open.calls} onToggle={(v) => setOpen((p) => ({ ...p, calls: v }))} ref={(el) => (sections.current.calls = el)}>
        <ProviderCallDetails runs={detail.runs} />
      </Details>
    </aside>
  );
}

function Details({ title, status, open, onToggle, children, ref }: { title: string; status: string | null; open: boolean; onToggle: (open: boolean) => void; children: ReactNode; ref: (el: HTMLDetailsElement | null) => void }) {
  return (
    <details className="insight-details" open={open} ref={ref} onToggle={(e) => { const now = (e.currentTarget as HTMLDetailsElement).open; if (now !== open) onToggle(now); }}>
      <summary>
        <span>{title}</span>
        {status && <span className="details-status">{status}</span>}
      </summary>
      <div className="insight-details-body">{children}</div>
    </details>
  );
}
