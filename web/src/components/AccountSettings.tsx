import {useEffect,useState} from 'react';
import QRCode from 'qrcode';
import {api,errorText,post} from '../lib/api.ts';
import {readStored,writeStored} from '../lib/storage.ts';
import {showRecoveryCodes,type LocalStatus} from '../LocalLogin.tsx';
type Action='password'|'id'|'enable'|'disable'|'recovery'|'delete';
export function AccountSettings(){
 const [status,setStatus]=useState<LocalStatus|null>(null),[action,setAction]=useState<Action>('password');
 const [current,setCurrent]=useState(''),[otp,setOtp]=useState(''),[next,setNext]=useState(''),[confirm,setConfirm]=useState(''),[username,setUsername]=useState(''),[erase,setErase]=useState('');
 const [pending,setPending]=useState<{secret:string;image:string}|null>(null),[error,setError]=useState(''),[busy,setBusy]=useState(false);
 useEffect(()=>{let live=true;void api<LocalStatus>('/api/local-auth').then(s=>{if(live){setStatus(s);setUsername(s.account?.username??'');}}).catch(e=>{if(live)setError(errorText(e));});return()=>{live=false;};},[]);
 const reset=()=>{setCurrent('');setOtp('');setNext('');setConfirm('');setErase('');setPending(null);setError('');};
 const submit=async(e:React.FormEvent)=>{
  e.preventDefault();if(action==='password'&&next!==confirm){setError('確認用パスワードが一致しません');return;}
  setBusy(true);setError('');
  try{
   if(action==='enable'&&!pending){const result=await post<{secret:string;uri:string}>('/api/local-auth/totp/start',{currentPassword:current});setPending({secret:result.secret,image:await QRCode.toDataURL(result.uri,{width:256,margin:4,errorCorrectionLevel:'M'})});setOtp('');return;}
   const path=action==='enable'?'totp/confirm':action==='disable'?'totp/disable':action==='recovery'?'recovery-codes':action;
   const result=await post<{recoveryCodes?:string[]}>('/api/local-auth/'+path,{currentPassword:current,password:next,username,otp,confirmation:erase});
   if(action==='id'&&readStored('heroes.login.id',''))writeStored('heroes.login.id',username);
   if(action==='delete')writeStored('heroes.login.id','');
   reset();
   if(result.recoveryCodes)showRecoveryCodes(result.recoveryCodes,status?.account?.username);else window.dispatchEvent(new Event('heroes-locked'));
  }catch(e){setError(errorText(e));setCurrent('');setOtp('');}finally{setBusy(false);}
 };
 if(status&&!status.configured)return <section className="panel stack"><h2>アプリのロック（任意）</h2><p>アカウント登録なしで使えます。必要な方はパスワードを設定し、その後で2段階認証を追加できます。</p><button className="btn" type="button" onClick={()=>window.dispatchEvent(new Event('heroes-setup-lock'))}>パスワードのロックを設定</button></section>;
 return <details className="panel account-settings"><summary>アプリのアカウント設定</summary><form className="stack" onSubmit={submit}>
 <p>登録ID：<strong>{status?.account?.username??'確認中'}</strong> ／ 2段階認証：{status?.account?.mfaEnabled?'有効':'無効'}</p>
 <label className="field">操作<select className="input" value={action} onChange={e=>{reset();setAction(e.target.value as Action);}}>
  <option value="password">パスワードを変更</option><option value="id">IDを変更</option>
  {status?.account?.mfaEnabled?<option value="disable">2段階認証を解除</option>:<option value="enable">2段階認証を設定（Authyなど）</option>}
  <option value="recovery">回復コードを再発行</option><option value="delete">登録情報を削除</option>
 </select></label>
 <p className="muted-small">変更の完了後は登録アカウントの全画面からログアウトし、実行中の仕事を停止します。IDとパスワードを忘れないよう安全に控えてください。メールによる再設定や販売者による復旧はありません。</p>
 {action==='id'&&<label className="field">新しいID<input className="input" autoComplete="username" minLength={3} maxLength={64} value={username} onChange={e=>setUsername(e.target.value)} required/></label>}
 {action==='password'&&<><label className="field">新しいパスワード<input className="input" type="password" autoComplete="new-password" minLength={12} maxLength={256} value={next} onChange={e=>setNext(e.target.value)} required/></label><label className="field">新しいパスワードをもう一度<input className="input" type="password" autoComplete="new-password" value={confirm} onChange={e=>setConfirm(e.target.value)} required/></label></>}
 {action==='enable'&&<p>スマホのAuthy・Google AuthenticatorなどでQRコードを読み取ります。設定期限は10分です。設定後はログイン時に認証アプリのコードも必要になります。</p>}
 {pending&&<div className="stack"><img className="totp-qr" src={pending.image} width={256} height={256} alt="認証アプリ登録用QRコード（他の人へ見せないでください）"/><details><summary>QRを読めない場合の手動登録キー</summary><code className="recovery-code">{pending.secret}</code></details><p>認証アプリに表示された6桁を入力して、有効化を完了してください。QRと登録キーは他の人に渡さないでください。</p></div>}
 {action==='delete'&&<div className="account-danger"><p>このPCの登録ID・パスワードの検証情報・2段階認証・回復コードを削除します。削除後の新しい登録は空の保存先から始まります。</p><p>会話・設定・AIログインの元データは以前の保存先に保管されます。完全消去やAI契約の解約ではありません。実行中の仕事は先に停止してください。</p><label className="field">確認のためERASEと入力<input className="input" value={erase} onChange={e=>setErase(e.target.value)} autoComplete="off" pattern="ERASE" required/></label></div>}
 <label className="field">現在のパスワード<input className="input" type="password" autoComplete="current-password" value={current} onChange={e=>setCurrent(e.target.value)} maxLength={256} required/></label>
 {(status?.account?.mfaEnabled||pending)&&<label className="field">認証アプリの新しい6桁のコード<input className="input" value={otp} onChange={e=>setOtp(e.target.value)} autoComplete="one-time-code" inputMode="numeric" pattern="[0-9]{6}" maxLength={6} required/></label>}
 <button className="btn btn-primary" disabled={busy||!status?.account||action==='delete'&&erase!=='ERASE'}>{busy?'確認しています…':action==='enable'?(pending?'コードを確認して有効化':'次へ（QRコードを表示）'):action==='delete'?'登録情報を削除':action==='recovery'?'新しい回復コードを発行':'変更してログアウト'}</button>
 {pending&&<button className="btn" type="button" onClick={reset}>設定をやり直す</button>}
 {error&&<p role="alert" className="error-text">{error}</p>}
 </form></details>;
}
