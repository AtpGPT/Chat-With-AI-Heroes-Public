import {useState} from 'react';
import {useApp} from '../context.ts';
import type {AuthStatus} from '../../../shared/types.ts';
import {VENDORS} from '../../../shared/providers.ts';
import {vendorName} from '../lib/format.ts';
import {errorText} from '../lib/api.ts';
export function connectionLabel(auth:AuthStatus|undefined){
 if(auth?.state==='ok')return 'キー設定済み';
 if(auth?.state==='no_key')return 'APIキーが未設定';
 return auth?'設定を確認してください':'未確認';
}
/**
 * Shown only when an AI that is ON cannot be used yet (unchecked or not connected).
 * 4.0.0: the state is whether the slot has an API key; checking re-reads it and sends nothing to any AI.
 */
export function ConnectionBadges(){
 const {state,navigate,reloadState}=useApp();
 const [checking,setChecking]=useState(false),[error,setError]=useState('');
 const issues=VENDORS.filter(v=>state?.settings.cli[v].enabled&&state.auth[v]?.state!=='ok');
 if(!state||!issues.length)return null;
 const check=async()=>{setChecking(true);setError('');try{await reloadState();}catch(e){setError(errorText(e));}finally{setChecking(false);}};
 return <div className="connection-badges" role="status" aria-label="AIの連携状況">
  <span className="muted-small">送信できないAIがあります：</span>
  {issues.map(v=><span className="connection-chip" key={v}>{vendorName(v)} · {connectionLabel(state.auth[v])}</span>)}
  <button type="button" className="btn btn-outline btn-sm" disabled={checking} onClick={()=>void check()}>{checking?'確認しています…':'もう一度確認'}</button>
  <button type="button" className="link-btn" onClick={()=>navigate({view:'connections'})}>AI接続へ</button>
  {error&&<span className="inline-error" role="alert">{error}</span>}
 </div>;
}
