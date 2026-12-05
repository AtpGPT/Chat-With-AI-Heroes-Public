import { useState } from "react";
import type { Message, Run, Turn, Vendor } from "../../../shared/types.ts";
import { isVendor } from "../../../shared/providers.ts";
import { councilAnswerView, councilView, councilResultText, councilStarsText, councilItemNote, councilSameText, councilAgreementLabel, councilScoreText, councilStarBar, councilReasonLine, councilBasisLine, councilDiscussionTitle, councilLegend, COUNCIL_BOTH_PROPOSED, COUNCIL_TIER_LABELS, type CouncilResult, type CouncilViewItem, type TallyItem, type RankedCouncilItem } from "../../../shared/council.ts";
import { turnAiNames } from "../../../shared/ai-names.ts";
import { councilHeadline, councilRoundName, councilRounds } from "../lib/timeline.ts";
import { errorText } from "../lib/api.ts";
import { formatTime, vendorName } from "../lib/format.ts";
import { Markdown } from "./Markdown.tsx";
import { CopyButton, InlineError, Tag, Time, VendorBadge } from "./common.tsx";
import {WebSources,SearchCostLine} from './WebSources.tsx';
import {messagesWebSourcesText} from '../../../shared/web-search.ts';
import { IconCheckCircle, IconChevronDown, IconExchange } from "./icons.tsx";
import type { TurnAction } from "./Timeline.tsx";

/**
 * Every AI answer of a first turn, folded behind one row (SPEC v3.1 B5 ④). Open while the turn runs so the reader can
 * follow it; closed afterwards unless opened. Round names follow the record's version (3.0.x records keep theirs).
 */
export function CouncilRoundsRow({ messages, turn, live, open, onToggle }: { messages: Message[]; turn: Turn | undefined; live: boolean; open: boolean; onToggle: () => void }) {
  const rounds = [...new Set(messages.map((m) => m.round))].sort((a, b) => a - b);
  const plan = councilRounds(turn?.maxRounds ?? 2);
  return (
    <div className={open ? "row-exchanges is-open" : "row-exchanges"}>
      <button type="button" className="exchange-toggle" aria-expanded={open} onClick={onToggle}>
        <IconExchange size={14} />
        <span>{open ? "各回のAIの答えを閉じる" : `各回のAIの答えを表示（${rounds.map((r) => `第${r}回`).join("・")}）`}</span>
        {!open && live && <span className="exchange-summary">（進行中 · 全{plan.length}回）</span>}
        <IconChevronDown size={14} />
      </button>
      {open && <RoundAnswers messages={messages} />}
    </div>
  );
}

/**
 * Each round's answers in round order, as the AIs wrote them (4.1.5: also the body of 会話の内容詳細). Names default to
 * the key names; the result card passes the model names of the turn.
 */
function RoundAnswers({ messages, names }: { messages: Message[]; names?: Record<Vendor, string> }) {
  const rounds = [...new Set(messages.map((m) => m.round))].sort((a, b) => a - b);
  const nameOf = (author: string) => (isVendor(author) ? (names ? names[author] : vendorName(author)) : author);
  return (
    <div className="exchange-list">
      {rounds.map((round) => {
        const own = messages.filter((m) => m.round === round);
        return (
          <section key={round} className="council-round" aria-label={`第${round}回`}>
            <h3 className="card-subhead">第{round}回 {councilRoundName(own[0], round)}</h3>
            {own.map((m) => (
              <article key={m.id} className="row-ai is-compact" aria-label={`${nameOf(m.author)}の第${round}回`}>
                {isVendor(m.author) && <VendorBadge vendor={m.author} size="md" />}
                <div className="ai-col">
                  <div className="ai-meta">
                    <strong className={`ai-name vendor-text-${m.author}`}>{nameOf(m.author)}</strong>
                    {m.data?.model && <span className="ai-model">{String(m.data.model)}</span>}
                    <Time iso={m.createdAt} className="ai-time" />
                    {m.data?.parseFallback && <Tag tone="outline">決められた形式ではありません</Tag>}
                  </div>
                  <div className={`ai-bubble ai-bubble-${m.author}`}>
                    <Markdown text={m.body} className="md md-exchange" />
                    <WebSources enabled={m.data?.webSearch} sources={m.data?.webSources}/>
                    {m.data?.parseFallback && <p className="muted-small">{m.round === 2 && m.data?.format === 2 ? "最終のおすすめを読めませんでした。直した本文を表示します。" : "形式どおりに読めなかったため、本文をそのまま表示し、相手への材料にもこの本文を渡しました。この答えの採否は数えていません。"}</p>}
                  </div>
                </div>
              </article>
            ))}
          </section>
        );
      })}
    </div>
  );
}

/**
 * One counted point: whose point it is, and what the other AI said about it (SPEC v3.1 B5). A 3.0.x item may be a
 * 「同じ」 match or carry a 条件つき mark, so its verdict is not restated (verdict null) and the old mark is kept.
 */
function ItemList({ items, verdict }: { items: TallyItem[]; verdict: string | null }) {
  return (
    <ul className="council-list">
      {items.map((item) => (
        <li key={item.id}>
          <span>{item.text}</span>
          {item.conditional && <Tag tone="outline">条件つき</Tag>}
          <span className="muted-small"> （{vendorName(item.by)}の論点 {item.id}{item.sameAs?.length ? `・${item.sameAs.join("・")}と同じ` : ""}{verdict && item.judgedBy ? `・${vendorName(item.judgedBy)}が${verdict}` : ""}）</span>
          {item.note && <span className="muted-small"> — {item.judgedBy ? `${vendorName(item.judgedBy)}：` : ""}{item.note}</span>}
        </li>
      ))}
    </ul>
  );
}

/** 議論の内容: the Tier lists with IDs, who rated what, the peer's reason and the same-idea bundle. */
function RankedItemList({ items, names, showTier = false }: { items: RankedCouncilItem[]; names: Record<Vendor, string>; showTier?: boolean }) {
  return <ul className="council-list">{items.map(item => <li key={item.id}>
    <span>{item.text}</span>{showTier && <> <Tag tone="outline">Tier{item.tier}</Tag></>}
    {item.bothProposed && <Tag tone="outline">両方が出した案</Tag>}
    <div className="muted-small">{names[item.by]}の候補 {item.id} · {councilStarsText(item, names)}</div>
    <div className="muted-small">{councilItemNote(item, names)}</div>
    {councilSameText(item, names).map(text => <div className="muted-small" style={{ whiteSpace: 'pre-line' }} key={text}>{text}</div>)}
  </li>)}</ul>;
}

/** 最終結論・結論以外の候補: the candidate, its score (and mark), the proposer's reason and the partner's verdict. */
function ViewItemList({ items, names, conclusion }: { items: CouncilViewItem[]; names: Record<Vendor, string>; conclusion: boolean }) {
  return <ul className={conclusion ? "council-list council-final" : "council-list"}>{items.map(({ item, score, mark }) => <li key={item.id}>
    <span className={conclusion ? "council-claim" : undefined}>{item.text}</span>{"　"}
    <span className="council-score" aria-label={score === null ? "おすすめ度 なし" : `おすすめ度 5段階の${score}`}>{conclusion || score === null ? councilScoreText(score) : councilStarBar(score)}</span>
    {!conclusion && <>{"　"}<Tag tone="outline">{mark}</Tag></>}
    <div className="muted-small">{councilReasonLine(item, names)}</div>
    <div className="muted-small">{councilBasisLine(item, names)}</div>
    {item.bothProposed && <div className="muted-small">{COUNCIL_BOTH_PROPOSED}</div>}
  </li>)}</ul>;
}

/**
 * The end of a first turn (4.1.5): 最終結論 (with the agreement mark) → 結論以外の候補 → ▶ 議論の内容 (final picks, Tier1–3,
 * unreadable counts) → ▶ 会話の内容詳細 (every round's answers as written) → 主導を選ぶ. The app counted the verdicts; no AI
 * summarised. A 3.0.x result is an old record: the same counts, read-only, without buttons, shown as before.
 */
export function CouncilResultCard({ message, turn, messages, latest, busy, lead, onAction, runs }: { message: Message; turn: Turn | undefined; messages: Message[]; latest: boolean; busy: boolean; lead: Vendor | null; onAction: (action: TurnAction) => Promise<void>; runs: Run[] }) {
  const result = message.data as CouncilResult;
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  if (!result || result.kind !== "council") return null;
  const old = result.formatVersion !== 2;
  const rounds = messages.filter((m) => m.kind === "council_round");
  const vendors = (turn?.participants ?? [...new Set(rounds.map((m) => m.author))]).filter(isVendor) as Vendor[];
  const headline = councilHeadline(result);
  const keyNames: Record<Vendor, string> = { gpt: vendorName("gpt"), claude: vendorName("claude") };
  // 4.1.5: the names of the models this turn actually used (3.0.x records keep the key names).
  const names = old ? keyNames : turnAiNames(message.turnId, messages, runs);
  const view = councilAnswerView(result.tally, vendors, names);
  const t = result.tally;
  const shown = old ? null : councilView(result);
  const decide = t.partial.length + t.rejected.length + t.unjudged.length;
  // 3.0.x: the answer to read was the last round; 4.1.5 records show every round inside 会話の内容詳細 instead.
  const answerOf = (v: Vendor) => {
    const own = rounds.filter((m) => m.author === v);
    return own.find((m) => m.round === 3) ?? own.find((m) => m.round === 0) ?? own.at(-1);
  };
  const canChoose = !old && latest && vendors.length === 2;
  const choose = async (vendor: Vendor) => {
    setPending(true); setError(null);
    try { await onAction({ type: "set_lead", vendor }); } catch (e) { setError(errorText(e)); } finally { setPending(false); }
  };
  const copyText = councilResultText(result, names)+messagesWebSourcesText(rounds);
  const answersOpen = !t.tableOk || view.showAnswers;
  // Nothing was counted from one side, or no table: the answers are what there is to read.
  const conversationOpen = !t.tableOk || !!view.sideUnreadable;
  const final = shown?.final ?? null;
  return (
    <section className={old ? "card card-muted card-council" : "card card-conclusion card-council"} aria-label="1回目の話し合いの結果">
      <div className="card-head">
        <IconCheckCircle size={18} />
        <h2 className="card-title">{old ? "旧版の記録：話し合いの結果" : "話し合いの結果"}</h2>
        <Tag tone="outline">{headline.mode}</Tag>
        <span className="muted-small card-time">{headline.rounds} · <Time iso={message.createdAt} /></span>
      </div>
      {result.failedRound !== null && <p className="note" role="note">第{result.failedRound}回で止まりました。終わった回までの結果です。自動では再試行しません。</p>}

      {t.tableOk ? (
        <>
          {shown && <>
            {shown.conclusion && <>
              <div className="council-block">
                <h3 className="card-subhead">最終結論 <Tag tone="outline">{councilAgreementLabel(shown.conclusion)}</Tag>{shown.conclusion.tied && <> <Tag tone="outline">同率</Tag></>}</h3>
                <ViewItemList items={shown.conclusion.items} names={names} conclusion />
                {shown.conclusion.moreTied > 0 && <p className="muted-small">ほかに同率 {shown.conclusion.moreTied}件</p>}
              </div>
              <div className="council-block">
                <h3 className="card-subhead">結論以外の候補（{shown.others.length}件）</h3>
                {shown.others.length ? <ViewItemList items={shown.others} names={names} conclusion={false} /> : <p className="muted-small">ありません。</p>}
              </div>
            </>}
            <details key={`discussion-${!shown.conclusion}`} className="detail council-discussion" open={!shown.conclusion}><summary>{councilDiscussionTitle(shown)}</summary>
              <p className="muted-small">{councilLegend(names)}</p>
              {final && <div className="council-block">
                {!final.agreed.length && final.readable.gpt && final.readable.claude && <p>両方が最終に選んだ候補はありません</p>}
                {vendors.map(v => <div key={v}>{final.readable[v] ? <><p className="council-group">{names[v]}の最終のおすすめ</p>{final.recommendations[v].length ? final.recommendations[v].map(pick => <div key={pick.item.id}><RankedItemList items={[pick.item]} names={names} showTier /><p className="muted-small">{names[v]}の最終評価 {councilStarBar(pick.stars)}（選択ID：{pick.point}）</p></div>) : <p className="muted-small">ありません。</p>}</> : <p>{names[v]}：最終のおすすめを読めませんでした</p>}</div>)}
              </div>}
              {([1, 2, 3] as const).map(tier => <div key={tier} className="council-block">
                <h3 className="card-subhead">{COUNCIL_TIER_LABELS[tier]}（{shown.ranking.tiers[tier].length}件）</h3>
                {shown.ranking.tiers[tier].length ? <RankedItemList items={shown.ranking.tiers[tier]} names={names} /> : <p className="muted-small">ありません。</p>}
              </div>)}
              {view.unreadableNotes.map((n) => <p key={n} className="note" role="note">{n}</p>)}
            </details>
          </>}
          {old && <>
          {/* ① 両方が賛成（3.0.x の記録では「推奨」：「同じ」の対応づけと条件つきを含む） */}
          <div className="council-block">
            <h3 className="card-subhead">推奨（3.0.x の数え方）（{t.recommended.length}件）</h3>
            {t.recommended.length ? <ItemList items={t.recommended} verdict={null} /> : <p className="muted-small">ありません。各AIの答えを下に開いています。</p>}
          </div>
          {/* 3.0.xの旧表示 */}
          <div className="council-block">
            <h3 className="card-subhead">一部合意・非合意・判定なし（{decide}件）</h3>
            {decide === 0 && <p className="muted-small">ありません。</p>}
            {t.partial.length > 0 && <><p className="council-group">条件つき（相手が条件つきで採用）</p><ItemList items={t.partial} verdict={null} /></>}
            {t.rejected.length > 0 && <><p className="council-group">意見が割れた（相手が不採用）</p><ItemList items={t.rejected} verdict={null} /></>}
            {t.unjudged.length > 0 && <><p className="council-group">判定なし・読めなかった（相手の採否がない）</p><ItemList items={t.unjudged} verdict={null} /></>}
          </div>
          {/* ③ 読めなかった採否 */}
          {view.unreadableNotes.map((n) => <p key={n} className="note" role="note">{n}</p>)}
          </>}
        </>
      ) : (
        <p className="note" role="note">採否を数えられませんでした（{result.failedRound !== null && result.failedRound <= 1 ? `第${result.failedRound}回で止まり、採否の回までそろっていません` : "形式どおりに読めない回答がありました"}）。各AIの答えをそのまま示します。</p>
      )}

      {/* ④ 各AIの答え：4.1.5 は各回の本文をそのまま「会話の内容詳細」に。3.0.x は従来の欄。 */}
      {old ? (
        <div className="council-block">
          {vendors.map((v) => {
            const m = answerOf(v);
            if (!m) return null;
            return <details key={`${v}-${answersOpen}`} className="detail" open={answersOpen}><summary>{vendorName(v)}の答え（第{m.round}回）</summary><Markdown text={m.body} className="md md-answer md-compact" /></details>;
          })}
        </div>
      ) : rounds.length > 0 && (
        <details key={`conversation-${conversationOpen}`} className="detail council-conversation" open={conversationOpen}><summary>会話の内容詳細</summary>
          <RoundAnswers messages={rounds} names={names} />
        </details>
      )}

      {/* ⑤ 主導を選ぶ */}
      {canChoose && (
        <div className="card-actions">
          <span className="muted-small">主導を選ぶと、次の入力から主導が書き、もう一方が指摘する交互レビューになります。選ばずに送ると、もう一度2つのAIが別々に答えます。</span>
          <div className="btn-row">{vendors.map((v) => <button key={v} type="button" className={lead === v ? "btn btn-dark btn-sm" : "btn btn-outline btn-sm"} aria-pressed={lead === v} disabled={busy || pending || lead === v} onClick={() => void choose(v)}>{lead === v ? `${vendorName(v)}が主導です` : `${vendorName(v)}を主導にする`}</button>)}</div>
        </div>
      )}
      {old && <p className="muted-small">以前の版（3.0.x）の記録です。読むだけで、ここから操作はできません。続けるときは新しい入力で送ります（主導は新しい結果から選べます）。</p>}
      <InlineError message={error} />

      {old && <p className="muted-small">G＝APIキー1、C＝APIキー2</p>}
      <div className="card-actions">
        <CopyButton text={copyText} label="結果をコピー" />
        <span className="muted-small">アプリが採否を数えて分けました（まとめ役のAIはいません）。決めるのはあなたです。{formatTime(message.createdAt).slice(0, 5)}</span>
      </div>
      <SearchCostLine turn={turn} runs={runs}/>
      {rounds.some(m=>m.data?.webSearch)&&<section className="council-web-sources" aria-label="この話し合いの出典">{rounds.filter(m=>m.data?.webSearch).map(m=><div key={m.id}><h4>{isVendor(m.author)?names[m.author]:m.author}・第{m.round}回の出典</h4><WebSources enabled sources={m.data.webSources}/></div>)}</section>}
    </section>
  );
}
