import {timeZoneLabel} from '../../../shared/time-zone.ts';
import type {MonthlyCost} from '../../../shared/model-pricing.ts';
import {useEffect,useRef,useState} from 'react';
import {METRICS,METRIC_LABELS,usageVendorName,type Coverage,type UsageBucket,type UsageStatistics} from '../../../shared/usage-statistics.ts';
import {api} from '../lib/api.ts';
import {ViewHeader} from '../components/ViewHeader.tsx';

const number=(n:number)=>n.toLocaleString('ja-JP');
function value(c:Coverage,time=false):string {return c.total===0?'該当なし':c.subtotal===null?'不明':time?`${number(Math.round(c.subtotal/1000))}秒`:number(c.subtotal);}
function Stat({label,amount,time=false}:{label:string;amount:Coverage;time?:boolean}) {
 return <div className="usage-stat"><span>{label}{amount.known<amount.total?'（小計）':''}</span><strong>{value(amount,time)}</strong><small>{time?'時間が分かった記録':label==='AIを呼んだ回数'?'回数が分かった記録':'使用量が分かった記録'} {amount.known} / {amount.total}件{amount.known<amount.total?' · 全体量は不明':''}</small></div>;
}
function Outcome({b}:{b:Pick<UsageBucket,'statuses'>}){return <p className="usage-note">成功 {b.statuses.ok} · 失敗 {b.statuses.error} · 停止 {b.statuses.stopped} · 実行中 {b.statuses.running} · 次の操作待ち {b.statuses.waiting} · 結果不明 {b.statuses.unknown}</p>;}

export function UsageStatisticsView(){
 const [period,setPeriod]=useState('today'),[vendor,setVendor]=useState(''),[conversation,setConversation]=useState('');
 const [data,setData]=useState<UsageStatistics|null>(null),[error,setError]=useState(false),[busy,setBusy]=useState(false),[refresh,setRefresh]=useState(0);
 const [cost,setCost]=useState<MonthlyCost|null>(null);
 const generation=useRef(0);
 const timeZone=Intl.DateTimeFormat().resolvedOptions().timeZone||'UTC';
 useEffect(()=>{
  void api<MonthlyCost>(`/api/monthly-cost?${new URLSearchParams({timeZone})}`).then(setCost).catch(()=>setCost(null));
  const id=++generation.current;setBusy(true);setError(false);setData(null);
  const q=new URLSearchParams({period,timeZone});if(vendor)q.set('vendor',vendor);if(conversation)q.set('conversationId',conversation);
  api<UsageStatistics>(`/api/usage-statistics?${q}`).then(d=>{if(id===generation.current)setData(d);}).catch(()=>{if(id===generation.current)setError(true);}).finally(()=>{if(id===generation.current)setBusy(false);});
  return ()=>{generation.current++;};
 },[period,vendor,conversation,refresh,timeZone]);
 const choices=useRef<UsageStatistics['choices']>([]);if(data)choices.current=data.choices;
 const max=Math.max(1,...(data?.days.map(d=>d.attempts.subtotal??0)??[]));
 return <section className="usage-view"><ViewHeader title="アプリ内の利用統計" />
  <div className="usage-content">
   <div className="usage-intro"><p className="usage-eyebrow">このアプリに記録された利用</p><h1>いつ、どのAIを、どれくらい。</h1><p>会話や作業の記録を集計します。数字を見るためのAI呼び出しはありません。</p><a href="#/connections">AI接続を開く →</a></div>
   <section className="monthly-cost" aria-label="今月の利用"><div><span>今月の回数</span><strong>{cost?`${number(cost.calls)}回`:'確認できません'}</strong></div><div><span>概算の金額</span><strong>{cost?`$${cost.knownUSD.toFixed(5)}`:'確認できません'}</strong>{!!cost?.unknownPrice&&<small>単価不明：{cost.unknownPrice}件（小計に含みません）</small>}{!!cost?.unknownUsage&&<small>利用量不明：{cost.unknownUsage}件（小計に含みません）</small>}</div><p>概算です。実際の請求は各社のコンソールで確認してください。単価確認日：{cost?.checked??'—'}。税・割引は含みません。</p></section>
   <div className="usage-filters">
    <label>期間<select value={period} onChange={e=>setPeriod(e.target.value)}><option value="today">今日</option><option value="week">今週</option><option value="month">今月</option></select></label>
    <label>AI<select value={vendor} onChange={e=>setVendor(e.target.value)}><option value="">すべてのAI</option><option value="gpt">APIキー1</option><option value="claude">APIキー2</option></select></label>
    <label className="usage-conversation-filter">会話<select value={conversation} onChange={e=>setConversation(e.target.value)}><option value="">すべての会話</option>{choices.current.map(c=><option key={c.id} value={c.id}>{c.title}</option>)}</select></label>
    <button className="btn" disabled={busy} onClick={()=>setRefresh(n=>n+1)}>{busy?'集計中…':'更新'}</button>
   </div>
   <p className="usage-note">集計タイムゾーン：{timeZoneLabel(timeZone)}。今週は月曜から。トークンは文章量の単位で、質問回数・請求額ではありません。</p>
   {error&&<p role="alert">統計を読み込めませんでした。「更新」で再確認してください。</p>}
   {data&&<>
    <div className="usage-summary"><Stat label="AIを呼んだ回数" amount={data.summary.attempts}/><div className="usage-stat"><span>話し合いの回数</span><strong>{number(data.summary.rounds)}</strong><small>AIが答えた回の数です。同じ回の参加AIは重複させません。標準は1つの質問で2回、深くは3回、接続の確認は1回と数えます。</small></div><Stat label="終了した処理の時間合計" amount={data.summary.durationMs} time/><Stat label="実行中の経過時間合計" amount={data.summary.runningMs} time/></div>
    <p className="usage-note">{cost?`今月のWeb検索 ${cost.webSearches??0}回・検索料の概算 $${(cost.searchUSD??0).toFixed(2)}`:'Web検索の利用状況を確認できません'}。上の金額に含むのは、単価・利用量が分かる呼び出しの分です。</p>
    <Outcome b={data.summary}/>
    <p className="usage-note">AIを呼んだ回数には、送信前の確認で止まった記録が含まれる場合があります。処理時間は待ち時間も含み、並列・親子で重なるため実作業時間とは異なります。</p>
    {data.summary.records===0?<div className="usage-card"><h2>この期間の記録はありません</h2><p>期間や絞り込みを変えると、過去の記録を確認できます。</p></div>:<>
     <div className="usage-provider-grid">{data.vendors.map(v=><article className="usage-card" key={v.key}><h2>{v.label}</h2><p className="usage-note">{v.records}件の作業記録 · 正式に報告された量</p><div className="usage-metrics">{METRICS.map(m=><Stat key={m} label={METRIC_LABELS[m]} amount={v.metrics[m]}/>)}</div><Outcome b={v}/><p className="usage-note">キャッシュ量は入力へ足しません。取得できない項目は「不明」です。</p></article>)}</div>
     <article className="usage-card"><h2>日ごとにAIを呼んだ回数</h2><p className="usage-note">棒は取得済みの小計です。記録のない呼び出しは含みません。</p><div className="usage-bars">{data.days.map(d=><div className="usage-bar-row" key={d.key}><span>{d.date.slice(5)}<small>{d.label}</small></span><div className="usage-bar-track" aria-hidden="true"><div style={{width:`${(d.attempts.subtotal??0)/max*100}%`}}/></div><strong>{d.records===0?'記録なし':value(d.attempts)}</strong></div>)}</div>
      <details><summary>日別の数値表（入力・出力も確認）</summary><div className="usage-table-wrap"><table><thead><tr><th>日付 / AI</th><th>AIを呼んだ回数</th><th>入力</th><th>出力</th></tr></thead><tbody>{data.days.map(d=><tr key={d.key}><th>{d.date} / {d.label}</th>{[d.attempts,d.metrics.input,d.metrics.output].map((c,i)=><td key={i}>{value(c)}<small>{i===0?'回数が分かった記録':'使用量が分かった記録'} {c.known}/{c.total}件</small></td>)}</tr>)}</tbody></table></div></details>
     </article>
     <article className="usage-card"><h2>会話別の内訳</h2><div className="usage-table-wrap"><table><thead><tr><th>会話 / AI</th><th>AIを呼んだ回数</th><th>入力</th><th>出力</th></tr></thead><tbody>{data.conversations.map(c=><tr key={c.key}><th><a href={`#/c/${encodeURIComponent(c.conversationId)}`}>{c.label}</a><small>{usageVendorName(c.vendor)}</small></th>{[c.attempts,c.metrics.input,c.metrics.output].map((v,i)=><td key={i}>{value(v)}<small>{i===0?'回数が分かった記録':'使用量が分かった記録'} {v.known}/{v.total}件</small></td>)}</tr>)}</tbody></table></div></article>
    </>}
    {!!data.undated.length&&<article className="usage-card"><h2>開始日時が不明な過去の記録：{data.undated.length}件</h2><p>期間別の合計には含めていません。</p>{data.undated.map((s,i)=><p key={i}><a href={`#/c/${encodeURIComponent(s.conversationId)}`}>{s.title}</a> · {usageVendorName(s.vendor)} · {s.phase==='review'?'独立レビュー':s.phase} · 入力 {value(s.metrics.input)} / 出力 {value(s.metrics.output)}</p>)}</article>}
    <details className="usage-card"><summary>個別の利用量報告を確認（合算前）</summary><p>累計・差分や親子の範囲が重なるため、ここに並ぶ数値を足し算しないでください。範囲番号は各作業記録の中だけの番号です。</p>{data.observations.map((s,i)=><details key={i}><summary>{s.title} · {usageVendorName(s.vendor)} · {s.phase==='council'?'会話':s.phase==='execution'?'旧版の作業':'独立レビュー'} · {s.startedAt?new Date(s.startedAt).toLocaleString('ja-JP'):'開始日時不明'}</summary>{s.reports.map((r,j)=><p key={j}>範囲 {r.scope} · 親 {r.parentScope??'なし'} · {r.mode==='cumulative'?'累計':'差分'} · {r.includesChildren===true?'子AIを含む':r.includesChildren===false?'この範囲のみ':'子AIを含むか不明'}<br/>{METRICS.filter(m=>Object.hasOwn(r.values,m)).map(m=>`${METRIC_LABELS[m]}: ${r.values[m]===null?'不明':number(r.values[m]!)}`).join(' / ')||'対応する利用量項目なし'}</p>)}</details>)}</details>
    <details className="usage-card"><summary>記録の範囲と不明な項目について</summary><p>このアプリに保存された記録だけが対象です。他のアプリや外部引き渡し先の利用は含みません。失敗や停止でも0消費とは限りません。上部の金額は確認済みモデルの概算です。単価・利用量が不明な呼び出しは小計に含みません。</p>{data.summary.reasons.map(r=><p key={r}>{r}</p>)}<p>AIごとの項目定義が異なるため、AI間のトークンは合算していません。</p></details>
    <p className="usage-note">期間：{data.fromDate} ～ {data.toDate} · 集計：{new Date(data.generatedAt).toLocaleString('ja-JP')}</p>
   </>}
  </div>
 </section>;
}
