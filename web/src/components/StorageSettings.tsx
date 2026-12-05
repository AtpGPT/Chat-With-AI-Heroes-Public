import {useEffect,useState} from 'react';
import {api,post,errorText} from '../lib/api.ts';
type Location={available:boolean;dataDir?:string;defaultDir?:string;portableDir?:string;previous?:string|null};
export function StorageSettings(){
 const [data,setData]=useState<Location|null>(null),[mode,setMode]=useState('default'),[error,setError]=useState(''),[busy,setBusy]=useState(false);
 useEffect(()=>{void api<Location>('/api/desktop/storage').then(setData).catch(e=>setError(errorText(e)));},[]);
 return <div className="stack"><h3>データの保存場所</h3><p className="mono">{data?.dataDir}</p><p>変更すると、今のデータを新しい場所へコピーし、確認後に再起動します。古いデータは消しません。</p>
 {data?.available?<><label className="field">保存先<select className="input" value={mode} onChange={e=>setMode(e.target.value)}><option value="default">既定（%LOCALAPPDATA%）</option><option value="portable">アプリのフォルダーの中（USB などで持ち運ぶ）</option><option value="choose">フォルダーを選ぶ</option></select></label><button type="button" className="btn" disabled={busy} onClick={async()=>{setBusy(true);setError('');try{const r=await post<{restarting:boolean}>('/api/desktop/storage',{mode});if(!r.restarting)setBusy(false);}catch(e){setError(errorText(e));setBusy(false);}}}>{busy?'確認・再起動を待っています…':'保存場所の変更を確認'}</button></>:<p className="muted-small">この起動方法では保存場所を変更できません。Windowsポータブル版の通常起動で設定できます。</p>}
 {data?.previous&&<p role="status">古いデータは {data.previous} に残っています。不要なら自分で削除してください。</p>}
 {error&&<p role="alert">{error}</p>}</div>;
}
