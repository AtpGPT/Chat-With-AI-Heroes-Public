import {useEffect,useState} from 'react';
import {AccountSettings} from '../components/AccountSettings.tsx';
import {useApp} from '../context.ts';
import {api,errorText} from '../lib/api.ts';
import {Dialog} from '../components/Dialog.tsx';
import {useUnsavedChanges} from '../lib/unsaved.ts';
import {ViewHeader} from '../components/ViewHeader.tsx';
import {ProviderToggle} from '../components/ProviderToggle.tsx';
import {vendorName} from '../lib/format.ts';
import {API_PROVIDERS,API_PROVIDER_LABELS,OPENAI_STRUCTURED_MODELS,VENDORS,supportsStructuredOutput} from '../../../shared/providers.ts';
import type {ApiProvider,Vendor} from '../../../shared/types.ts';
import type {ReasoningEffort} from '../../../shared/models.ts';

type KeyStatus={vendor:Vendor;keyName:string;configured:boolean;last4:string|null;unreadable?:boolean};
/** Suggestions only; any model name the provider accepts can be typed. */
const MODEL_SUGGESTIONS:Record<ApiProvider,string[]>={anthropic:['claude-haiku-5-5','claude-haiku-4-5-20251001'],openai:[...OPENAI_STRUCTURED_MODELS]};
const API_REASONING_EFFORTS:readonly ReasoningEffort[]=['none','low','medium','high'];

/**
 * 4.0.0「AI接続」：2つの枠（API_1／API_2）に、接続先・モデル・出力の上限・APIキーを差し込む。
 * キーは画面に表示せず（有無と末尾4文字だけ）、キーのファイルに保存する。保存してもAIには何も送らない。
 */
export function ConnectionsView(){
 const {state,reloadState}=useApp();
 const [keys,setKeys]=useState<KeyStatus[]>([]),[error,setError]=useState(''),[notice,setNotice]=useState('');
 const loadKeys=async()=>{try{setKeys(await api<KeyStatus[]>('/api/keys'));}catch(e){setError(errorText(e));}};
 useEffect(()=>{void loadKeys();},[state?.settings.cli.keyFile]);
 const [welcome,setWelcome]=useState(true);
 const [keyFile,setKeyFile]=useState(state?.settings.cli.keyFile??'');
 useEffect(()=>{setKeyFile(state?.settings.cli.keyFile??'');},[state?.settings.cli.keyFile]);
 useUnsavedChanges(keyFile!==(state?.settings.cli.keyFile??''));
 const saveSettings=async(patch:unknown,done:string)=>{setError('');setNotice('');try{await api('/api/settings',{method:'PUT',body:patch});await reloadState();setNotice(done);}catch(e){setError(errorText(e));throw e;}};
 return <div className="view"><ViewHeader title="AI接続"/><div className="page"><div className="page-inner stack-lg">
  <p>設定は各欄の「保存」ボタンを押すと反映されます。キーの保存と削除は、そのボタンを押したときにすぐ反映されます。</p>
  <p>1社のキーだけでも使えます（APIキー1と2に同じ会社のキーを入れ、モデルを変える）。</p>
  {state?.legacyKeyFile&&<section className="panel"><h2>以前の平文キーが残っています</h2><p>旧版のキーのファイルを見つけました。自動では使ったり暗号化へ移したりしません。引き継ぐ場合は下のボタンで選び、その後「APIキーのファイル」から暗号化へ移せます。</p><button type="button" className="btn" onClick={()=>{if(window.confirm('以前の平文キーのファイルを使いますか？ 元のファイルは消しません。'))void saveSettings({cli:{keyFile:state.legacyKeyFile}},'以前のキーのファイルを選びました。').catch(()=>{});}}>以前のキーのファイルを使う</button></section>}
  {welcome&&keys.length===2&&!keys.some(k=>k.configured)&&<section className="panel stack onboarding" aria-label="初めての設定"><h2>はじめての設定</h2><ol><li>接続先を選びます。下のリンクから公式ページを開いてください。</li><li>作ったキーを下の「APIキー」に貼り、「キーを保存」を押します。</li><li>おすすめのモデルを選び、「この設定を保存」を押します。</li><li>枠の「このアプリで使う」をONにして、「接続を試す」で確認します。</li></ol>
   <div className="grid-2"><div><h3>Anthropic</h3><a href="https://platform.claude.com/settings/keys" target="_blank" rel="noreferrer">キーを作るページ</a><p>1. Claude Platformに登録・ログイン。<br/>2. 利用料金・残高を確認してAPI keysへ。<br/>3. キーを新しく作り、このアプリへ貼ります。</p></div><div><h3>OpenAI</h3><a href="https://platform.openai.com/api-keys" target="_blank" rel="noreferrer">キーを作るページ</a><p>1. OpenAI Platformに登録・ログイン。<br/>2. BillingでAPIの支払い・利用上限を確認。<br/>3. API keysでキーを作り、このアプリへ貼ります。</p></div></div><p>ChatGPTやClaudeの月額プランとは別のAPI料金です。上級者は下の「キーのファイル」も使えます。</p><button className="btn" type="button" onClick={()=>setWelcome(false)}>案内を閉じる</button></section>}
  <p className="muted-small">APIの利用料金は、接続先（Anthropic・OpenAI）のアカウントに請求されます。残高や利用上限は接続先のコンソールで確認してください。このアプリは自動で再試行しません。</p>
  {error&&<p role="alert">{error}</p>}
  {notice&&<p role="status">{notice}</p>}
  {VENDORS.map(v=><SlotCard key={v} vendor={v} keyStatus={keys.find(k=>k.vendor===v)} onSaved={async(msg)=>{await loadKeys();await reloadState();setNotice(msg);}} onError={setError} save={saveSettings}/>)}
  <details className="panel stack">
   <summary>上級者向け：APIキーのファイル</summary>
   <p className="muted-small">キーは1行に1つ「API_1=…」「API_2=…」の形で保存します。指定中はこの平文ファイルを使います。空欄なら、このWindows利用者向けに暗号化したキーを使います。このファイルを人に渡したり、Gitに入れたりしないでください。</p>
   <label className="model-field" htmlFor="key-file"><span>ファイルの場所（絶対パス）</span>
    <input className="input" id="key-file" value={keyFile} spellCheck={false} placeholder="空欄なら暗号化して保存" onChange={e=>setKeyFile(e.target.value)}/></label>
   <div><button type="button" className="btn btn-sm" disabled={keyFile===(state?.settings.cli.keyFile??'')} onClick={()=>void saveSettings({cli:{keyFile}},'キーのファイルの場所を保存しました。').catch(()=>{})}>場所を保存</button></div>
   {state?.settings.cli.keyFile&&<button className="btn" type="button" onClick={async()=>{if(!window.confirm('指定したファイルのキーを暗号化して保存し、暗号化したキーを使います。元のファイルは消しません。進めますか？'))return;try{await api('/api/keys/migrate',{method:'POST',body:{confirmed:true}});await reloadState();await loadKeys();setNotice('キーを暗号化しました。元のファイルは残っています。');}catch(e){setError(errorText(e));}}}>暗号化した保存へ移行</button>}
  </details>
  <AccountSettings/>
 </div></div></div>;
}

function SlotCard({vendor,keyStatus,onSaved,onError,save}:{vendor:Vendor;keyStatus:KeyStatus|undefined;onSaved:(msg:string)=>Promise<void>;onError:(m:string)=>void;save:(patch:unknown,done:string)=>Promise<void>}){
 const {state}=useApp(),slot=state?.settings.cli[vendor];
 const [provider,setProvider]=useState<ApiProvider>(slot?.provider??'anthropic'),[model,setModel]=useState(slot?.model??''),[limit,setLimit]=useState(String(slot?.maxOutputTokens??16000)),[key,setKey]=useState(''),[busy,setBusy]=useState(false);
 const [effort,setEffort]=useState<ReasoningEffort>(slot?.reasoningEffort??'');
 useEffect(()=>{setProvider(slot?.provider??'anthropic');setModel(slot?.model??'');setLimit(String(slot?.maxOutputTokens??16000));setEffort(slot?.reasoningEffort??'');},[slot?.provider,slot?.model,slot?.maxOutputTokens,slot?.reasoningEffort]);
 const dirty=!!slot&&(provider!==slot.provider||model.trim()!==slot.model||Number(limit)!==slot.maxOutputTokens||effort!==(slot.reasoningEffort??''));
 useUnsavedChanges(dirty||!!key);
 const [confirm,setConfirm]=useState<'delete'|'overwrite'|null>(null),[typed,setTyped]=useState(''),[probeResult,setProbeResult]=useState('');
 const listId=`models-${vendor}`;
 const putKey=async(value:string|null)=>{setBusy(true);onError('');try{await api(`/api/keys/${vendor}`,{method:'PUT',body:{key:value,...(confirm==='delete'?{confirmation:typed}:confirm==='overwrite'?{overwrite:true}:{}),expectedLast4:keyStatus?.last4??null}});setKey('');setConfirm(null);setTyped('');await onSaved(value?`${vendorName(vendor)}のキーを保存しました。`:`${vendorName(vendor)}のキーを削除しました。`);}catch(e){onError(errorText(e));}finally{setBusy(false);}};
 return <section className="panel stack" aria-label={`${vendorName(vendor)}の設定`}>
  <h2>{vendorName(vendor)}</h2>
  <ProviderToggle vendor={vendor}/>
  <label className="model-field" htmlFor={`provider-${vendor}`}><span>接続先</span>
   <select className="input" id={`provider-${vendor}`} value={provider} onChange={e=>{const p=e.target.value as ApiProvider;setProvider(p);setModel(MODEL_SUGGESTIONS[p][0]!);}}>
    {API_PROVIDERS.map(p=><option key={p} value={p}>{API_PROVIDER_LABELS[p]}</option>)}
   </select></label>
  <label className="model-field" htmlFor={`model-${vendor}`}><span>モデル名</span>
   <input className="input" id={`model-${vendor}`} list={listId} value={model} spellCheck={false} placeholder="例：claude-haiku-5-5" onChange={e=>setModel(e.target.value)}/>
   <datalist id={listId}>{MODEL_SUGGESTIONS[provider].map(m=><option key={m} value={m} label={m===MODEL_SUGGESTIONS[provider][0]?"おすすめ":undefined}/>)}</datalist></label>
  <p className="muted-small">{supportsStructuredOutput({provider,model})?'このモデルは答えの形を固定できます（推奨）':'このモデルは答えの形を固定できないため、長い答えで止まることがあります'}</p>
  <label className="model-field" htmlFor={`limit-${vendor}`}><span>1回の出力の上限（トークン）</span>
   <input className="input" id={`limit-${vendor}`} type="number" min={256} max={64000} step={256} value={limit} onChange={e=>setLimit(e.target.value)}/></label>
  {provider==='openai'?<>
   <label className="model-field" htmlFor={`effort-${vendor}`}><span>推論の強さ</span>
    <select className="input" id={`effort-${vendor}`} value={effort} onChange={e=>setEffort(e.target.value as ReasoningEffort)}>
     <option value="">指定しない（モデルの既定）</option>
     {API_REASONING_EFFORTS.map(e=><option key={e} value={e}>{e}</option>)}
     {effort&&!API_REASONING_EFFORTS.includes(effort)&&<option value={effort} disabled>保存済み：{effort}</option>}
    </select></label>
   <p className="muted-small">強くすると時間と利用料金が増えることがあります。使える値はモデルによって異なります。受け付けられないときはエラーの詳細を確認し、「指定しない」に戻してください。</p>
  </>:<p className="muted-small">推論の強さは Anthropic では使いません。</p>}
  <div><button type="button" className="btn btn-primary btn-sm" disabled={!dirty} onClick={()=>void save({cli:{[vendor]:{provider,model:model.trim(),maxOutputTokens:Number(limit),reasoningEffort:effort}}},`${vendorName(vendor)}の設定を保存しました。次の依頼から使います。`).catch(()=>{})}>この設定を保存</button>{dirty&&<span className="muted-small"> 変更は保存するまで反映されません</span>}</div>
  <form className="stack" onSubmit={e=>{e.preventDefault();if(keyStatus?.configured)setConfirm('overwrite');else void putKey(key);}}>
   <label className="model-field" htmlFor={`key-${vendor}`}><span>APIキー</span>
    <input className="input" id={`key-${vendor}`} type="password" autoComplete="off" spellCheck={false} maxLength={400} placeholder={keyStatus?.configured?'新しいキーで置き換えるときだけ入力':'接続先のコンソールで作ったキーを貼り付け'} value={key} disabled={busy} onChange={e=>setKey(e.target.value)}/></label>
   <div className="model-buttons"><button className="btn btn-sm" type="submit" disabled={!key.trim()||busy}>キーを保存</button></div>
  </form>
  <div className="saved-key"><strong>{keyStatus?.unreadable?'保存済み（このWindows利用者では読めません）':keyStatus?.configured?`設定済み（末尾 ${keyStatus.last4}）`:'キー未設定（送信できません）'}</strong>{keyStatus?.configured&&<button type="button" className="btn btn-sm" disabled={busy} onClick={()=>{setTyped('');setConfirm('delete');}}>キーを削除</button>}</div>
  {keyStatus?.unreadable&&<p role="note">別PC・別のWindows利用者の暗号化キーは読めません。元の利用者で開くか、新しいキーを入力して確認のうえ上書きしてください。</p>}
  {!slot?.enabled&&<p className="muted-small">この枠はOFFです。「このアプリで使う」をONにすると接続を試せます。</p>}
  <p className="muted-small">接続を試すと、ごく少額の利用料がかかります。保存した設定で短く1回だけ確認します。</p>
  <button className="btn" type="button" disabled={busy||dirty||!keyStatus?.configured||keyStatus?.unreadable||!slot?.enabled} onClick={async()=>{setBusy(true);setProbeResult('確認しています…');try{const r=await api<{message:string}>(`/api/keys/${vendor}/probe`,{method:'POST'});setProbeResult(r.message);}catch(e){setProbeResult(errorText(e));}finally{setBusy(false);}}}>接続を試す</button>{probeResult&&<p role="status">{probeResult}</p>}
  <Dialog open={confirm!==null} title={confirm==='delete'?'キーの削除を確認':'キーの上書きを確認'} onClose={()=>{if(!busy)setConfirm(null);}}>
   <p>{vendorName(vendor)}のキー（末尾 {keyStatus?.last4}）を{confirm==='delete'?'削除':'上書き'}します。{confirm==='delete'?'削除すると元に戻せません。':'以前のキーには戻せません。'}</p>
   {confirm==='delete'&&<label className="field">確認のため「削除」と入力<input className="input" value={typed} onChange={e=>setTyped(e.target.value)} autoComplete="off"/></label>}
   <div className="dialog-actions"><button className="btn" type="button" disabled={busy} onClick={()=>setConfirm(null)}>やめる</button><button className="btn btn-primary" type="button" disabled={busy||confirm==='delete'&&typed!=='削除'} onClick={()=>void putKey(confirm==='delete'?null:key)}>{confirm==='delete'?'削除する':'上書きして保存'}</button></div>
  </Dialog>
 </section>;
}
