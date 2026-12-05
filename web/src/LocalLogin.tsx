import {useEffect,useRef,useState,type ReactNode} from 'react';
import {api,errorText,post} from './lib/api.ts';
import {readStored,writeStored} from './lib/storage.ts';
export type LocalStatus={configured:boolean;session:{username:string;expires:number;role:'owner'}|null;stopping:boolean;account?:{username:string;mfaEnabled:boolean;recoveryRemaining:number}};
type Issued={codes:string[];username?:string};
export function showRecoveryCodes(codes:string[],username?:string){window.dispatchEvent(new CustomEvent('heroes-recovery-issued',{detail:{codes,username}}));}
export function LocalLogin({children}:{children:ReactNode}){
 const [status,setStatus]=useState<LocalStatus|null>(null),[error,setError]=useState(''),[busy,setBusy]=useState(false);
 const [username,setUsername]=useState(()=>readStored('heroes.login.id','')),[password,setPassword]=useState(''),[confirm,setConfirm]=useState(''),[otp,setOtp]=useState('');
 const [saveId,setSaveId]=useState(()=>!!readStored('heroes.login.id','')),[remember,setRemember]=useState(false),[recover,setRecover]=useState(false),[code,setCode]=useState('');
 const [setupRequested,setSetupRequested]=useState(false);
 const [issued,setIssued]=useState<Issued|null>(null),[saved,setSaved]=useState(false);
 const issuedRef=useRef<Issued|null>(null),hadSession=useRef(false);
 const clearSecrets=()=>{setPassword('');setConfirm('');setCode('');setOtp('');};
 const refresh=async()=>{try{const next=await api<LocalStatus>('/api/local-auth');if(hadSession.current&&!next.session)clearSecrets();hadSession.current=!!next.session;setStatus(next);}catch(e){setError(errorText(e));}};
 const issue=(value:Issued)=>{issuedRef.current=value;setIssued(value);setSaved(false);clearSecrets();hadSession.current=false;setStatus(null);};
 useEffect(()=>{
  void refresh();const lock=()=>{setStatus(null);clearSecrets();void refresh();};
  const receive=(event:Event)=>issue((event as CustomEvent<Issued>).detail);
  const setupLock=()=>{setSetupRequested(true);void refresh();};
  window.addEventListener('heroes-setup-lock',setupLock);window.addEventListener('heroes-locked',lock);window.addEventListener('heroes-recovery-issued',receive);
  const timer=setInterval(()=>void refresh(),10000);
  return()=>{clearInterval(timer);window.removeEventListener('heroes-setup-lock',setupLock);window.removeEventListener('heroes-locked',lock);window.removeEventListener('heroes-recovery-issued',receive);};
 },[]);
 useEffect(()=>{if(!status?.session)document.documentElement.dataset.theme=readStored('heroes.login.theme','light');},[status?.session]);
 const setup=!!status&&!status.configured;
 const submit=async(e:React.FormEvent)=>{
  e.preventDefault();setError('');if((setup||recover)&&password!==confirm){setError('確認用のパスワードが一致しません');return;}
  setBusy(true);
  try{
   const result=await post<{recoveryCode?:string;recoveryCodes?:string[]}>('/api/local-auth/'+(setup?'setup':recover?'recover':'login'),{username,password,remember,recoveryCode:code,otp});
   writeStored('heroes.login.id',saveId?username:'');clearSecrets();setRecover(false);
   if(result.recoveryCodes||result.recoveryCode)issue({codes:result.recoveryCodes??[result.recoveryCode!],username});else await refresh();
  }catch(e){clearSecrets();setError(errorText(e));}finally{setBusy(false);}
 };
 if(status&&(!status.configured&&!setupRequested||status.session)&&!issued)return <>{children}</>;
 return <main className="login-page"><section className="panel login-card">
  <div className="brand"><span className="brand-mark">H</span><span className="brand-name">Chat With AI Heroes</span></div>
  <h1>{issued?'回復コードを保管してください':setup?'パスワードのロックを設定':recover?'アカウントを復旧':'アプリにログイン'}</h1>
  <p className="muted-text">このアプリ専用のアカウントです。AIのパスワードは入力しないでください。メールアドレスは不要です。</p>
  {issued?<div className="stack">
   {issued.username&&<p>登録ID：<strong>{issued.username}</strong></p>}
   <p>ID・パスワード・回復コードを必ず安全な場所に控えてください。パスワードは表示・再発行できません。回復コードはこの画面で一度だけ表示します。</p>
   <textarea className="input recovery-list" aria-label="保管用の回復コード" readOnly rows={10} value={issued.codes.join('\n')} onFocus={e=>e.currentTarget.select()}/>
   <p className="muted-small">IDが分からない場合や、パスワード・認証アプリ・回復コードを失った場合、販売者を含め誰もこのアプリの復旧を代行できません。回復コードを使った復旧では2段階認証が解除され、以前の回復コードはすべて無効になります。</p>
   <label><input type="checkbox" checked={saved} onChange={e=>setSaved(e.target.checked)}/> ID・パスワードと回復コードを安全に保管しました</label>
   <button className="btn btn-primary" disabled={!saved} onClick={()=>{issuedRef.current=null;setIssued(null);setSetupRequested(false);void refresh();}}>保管したので進む</button>
  </div>:!status?<button className="btn" onClick={()=>void refresh()}>接続を確認</button>:<>
  <form className="stack" onSubmit={submit}>
   <label className="field">ID<input className="input" autoComplete="username" value={username} onChange={e=>setUsername(e.target.value)} minLength={3} maxLength={64} required/></label>
   {recover&&<><p>登録IDと未使用の回復コードで、新しいパスワードを設定します。2段階認証は解除されます。</p><label className="field">回復コード<input className="input" value={code} autoComplete="off" onChange={e=>setCode(e.target.value)} required/></label></>}
   <label className="field">{recover?'新しいパスワード':'パスワード'}<input className="input" type="password" autoComplete={setup||recover?'new-password':'current-password'} value={password} onChange={e=>setPassword(e.target.value)} minLength={12} maxLength={256} required/></label>
   {(setup||recover)&&<label className="field">パスワードをもう一度<input className="input" type="password" autoComplete="new-password" value={confirm} onChange={e=>setConfirm(e.target.value)} minLength={12} maxLength={256} required/></label>}
   {!setup&&!recover&&<label className="field">2段階認証コード（有効にした方のみ）<input className="input" value={otp} onChange={e=>setOtp(e.target.value)} inputMode="numeric" autoComplete="one-time-code" pattern="[0-9]{6}" maxLength={6}/></label>}
   <label><input type="checkbox" checked={saveId} onChange={e=>setSaveId(e.target.checked)}/> IDを覚える</label>
   {!recover&&<label><input type="checkbox" checked={remember} onChange={e=>setRemember(e.target.checked)}/> このPCでログインを保持する（30日・共用PCでは使わない）</label>}
   <button className="btn btn-primary" disabled={busy||status.stopping}>{busy?'確認しています…':status.stopping?'停止処理中です':setup?'アカウントを作成':recover?'新しいパスワードで復旧':'ログイン'}</button>
   {!setup&&<button className="link-btn" type="button" onClick={()=>{setRecover(!recover);setError('');clearSecrets();}}>{recover?'ログインへ戻る':'パスワード・認証アプリを使えない場合はこちらから復旧'}</button>}
  </form>
  </>}
  {setup&&!issued&&<button className="btn" type="button" onClick={()=>{setSetupRequested(false);clearSecrets();}}>ロックを設定せず戻る</button>}
  {error&&<p role="alert" className="error-text">{error}</p>}
  <button className="link-btn" onClick={()=>{const theme=document.documentElement.dataset.theme==='dark'?'light':'dark';document.documentElement.dataset.theme=theme;writeStored('heroes.login.theme',theme);}}>ダーク／ライトを切り替える</button>
 </section></main>;
}
export async function logoutLocal(){try{await post('/api/local-auth/logout');}finally{window.dispatchEvent(new Event('heroes-locked'));}}
