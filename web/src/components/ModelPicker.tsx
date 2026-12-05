import {useEffect} from 'react';
import type {Vendor} from '../../../shared/types.ts';
import {API_PROVIDER_LABELS} from '../../../shared/providers.ts';
import {useApp} from '../context.ts';
import {vendorName} from '../lib/format.ts';

/** 4.0.0：入力欄の近くに、その枠の接続先とモデルを表示するだけ。変更は「AI接続」で行う。 */
export function ModelPicker({vendor,compact=false,onPendingChange}:{vendor:Vendor;disabled?:boolean;connectionKey?:string;compact?:boolean;onPendingChange?:(vendor:Vendor,pending:boolean)=>void}){
 const {state,navigate}=useApp(),slot=state?.settings.cli[vendor];
 useEffect(()=>{onPendingChange?.(vendor,false);},[vendor,onPendingChange]);
 return <div className={`model-picker ${compact?'model-picker-compact':'stack'}`}>
  <strong className="model-vendor">{vendorName(vendor)}</strong>
  <span className="muted-small">{slot?`${slot.model||'モデル未設定'}（${API_PROVIDER_LABELS[slot.provider]}）`:''}</span>
  <button type="button" className="link-btn" onClick={()=>navigate({view:'connections'})}>変更</button>
 </div>;
}
