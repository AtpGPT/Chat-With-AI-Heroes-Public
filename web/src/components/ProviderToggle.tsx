import {useState} from 'react';
import type {Vendor} from '../../../shared/types.ts';
import {useApp} from '../context.ts';
import {post,errorText} from '../lib/api.ts';
import {vendorName} from '../lib/format.ts';

export function ProviderToggle({vendor}:{vendor:Vendor}) {
 const {state,reloadState}=useApp();const [pending,setPending]=useState<boolean|null>(null);const [error,setError]=useState('');
 const enabled=state?.settings.cli[vendor].enabled??false;
 async function change(){const next=!enabled;setPending(next);setError('');
  try{await post(`/api/providers/${vendor}/enabled`,{enabled:next});}
  catch(e){setError(errorText(e));}
  finally{await reloadState();setPending(null);}
 }
 return <div className="provider-toggle-row">
  <span>{vendorName(vendor)}</span>
  <button type="button" role="switch" aria-label={`${vendorName(vendor)}をこのアプリで使う`} aria-checked={enabled} disabled={!state||pending!==null} className="provider-switch" onClick={()=>void change()}>
   <span aria-hidden="true" className="provider-switch-knob"/>{enabled?'ON':'OFF'}
  </button>
  {pending!==null&&<small role="status">{pending?'有効にしています…':'OFFを保存し、関連処理を停止中…'}</small>}
  {error&&<small role="alert">{error}</small>}
 </div>;
}
