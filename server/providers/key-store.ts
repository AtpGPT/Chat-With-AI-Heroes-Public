import type {Settings,Vendor} from '../../shared/types.ts';
import {VENDORS,keyNameOf} from '../../shared/providers.ts';
import {keyFor,saveKey,KeyError,type KeyStatus} from './keys.ts';
import type {DesktopCall} from '../desktop-bridge.ts';
export type KeyConfirmation={confirmation?:unknown;overwrite?:unknown;expectedLast4?:unknown};
export function createKeyStore(settings:()=>Settings,dataDir:string,desktop?:DesktopCall){
 const file=()=>settings().cli.keyFile.trim();
 async function all():Promise<Partial<Record<Vendor,string>>>{if(file())return Object.fromEntries(VENDORS.map(v=>[v,keyFor(v,file())]).filter(([,k])=>k)) as Partial<Record<Vendor,string>>;return desktop?await desktop('keys.read',{dataDir}):{};}
 async function status():Promise<KeyStatus[]>{if(!file()&&desktop)return desktop("keys.status",{dataDir});const keys=await all();return VENDORS.map(v=>({vendor:v,keyName:keyNameOf(v),configured:!!keys[v],last4:keys[v]?.slice(-4)??null}));}
 let changing=false;
 async function save(vendor:Vendor,key:string|null,confirm:KeyConfirmation={}){
  if(changing)throw new KeyError('別のキー変更を確認中です');changing=true;
  try{const current=(await status()).find(k=>k.vendor===vendor)!;
   if(key===null&&(confirm.confirmation!=='削除'||confirm.expectedLast4!==current.last4))throw new KeyError('キーの削除を確認してください');
   if(key!==null&&current.configured&&(confirm.overwrite!==true||confirm.expectedLast4!==current.last4))throw new KeyError('キーの上書きを確認してください');
   if(key!==null&&!/^[A-Za-z0-9_-]{20,400}$/.test(key.trim()))throw new KeyError('APIキーの形式を確認してください');
   if(file())saveKey(vendor,key,file());else if(desktop)await desktop('keys.save',{dataDir,vendor,key:key?.trim()??null});else throw new KeyError('キーの暗号化にはWindowsポータブル版を使ってください');
   return (await status()).find(k=>k.vendor===vendor)!;
  }finally{changing=false;}
 }
 async function migrate(confirmed:unknown){
  if(confirmed!==true||!file()||!desktop||changing)throw new KeyError('暗号化への移行を確認してください');changing=true;
  try{const keys=await all();if(!Object.keys(keys).length)throw new KeyError('移行するキーがありません');for(const v of VENDORS)await desktop('keys.save',{dataDir,vendor:v,key:keys[v]??null});return {ok:true};}finally{changing=false;}
 }
 return {all,status,save,migrate,get:async(vendor:Vendor)=>(await all())[vendor]??null};
}
