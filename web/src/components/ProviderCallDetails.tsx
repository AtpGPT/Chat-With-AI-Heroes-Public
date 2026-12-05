import type { Run } from '../../../shared/types.ts';
import { isModelIdentifier } from '../../../shared/provider-call.ts';
import { formatTime, vendorName } from '../lib/format.ts';

/** Every AI call of the conversation, newest last: time, AI, requested / reported model, usage. Nothing is inferred. */
export function ProviderCallDetails({runs}:{runs:Run[]}) {
  if(!runs.length)return <p className="muted-small">まだAIを呼び出していません。</p>;
  const amount=(value:number|null)=>value===null?'未報告':value.toLocaleString('ja-JP');
  return <div className="stack call-records">
    <ol className="call-list">{runs.map(run=>{const observed=run.observation;return <li key={run.id}>
      <p className="call-head"><span className="mono">{formatTime(run.startedAt)}</span> <strong className={`vendor-text-${run.vendor}`}>{vendorName(run.vendor)}</strong>{observed&&<span className="muted-small"> · {(observed.durationMs/1000).toFixed(1)}秒 · 試行{observed.attempts}回</span>}</p>
      {observed?<>
        <p>希望したモデル：{observed.requestedModel??'AI側の標準設定'}<br/>接続先が報告したモデル：{observed.reportedModels.length?observed.reportedModels.join('、'):'未報告'}</p>
        <p className="muted-small">入力 {amount(observed.usage.input)} ／ 出力 {amount(observed.usage.output)} トークン · キャッシュ読取 {amount(observed.usage.cacheRead)} ／ 作成 {amount(observed.usage.cacheWrite)}</p>
      </>:run.status==='running'?<p className="muted-small">応答を待っています。接続処理の終了後に記録を表示します。</p>
      :<p className="muted-small">従来のモデル記録：{isModelIdentifier(run.model)?run.model:'未記録'}。この履歴にはモデルの確認方法が記録されていません。</p>}
    </li>;})}</ol>
    <p className="muted-small">希望したモデルと、接続先が報告したモデルを区別します。未報告の情報は推測しません。自動再試行・別AIへの自動切替は行いません。試行回数は、接続用ツール内部のAI往復回数とは別です。</p>
  </div>;
}
