import {existsSync,readFileSync,writeFileSync,renameSync} from 'node:fs';
import {join} from 'node:path';
import {assertManagedPath} from './paths.ts';
type Preferences=Record<string,string|boolean>;
const valid=(k:string,v:unknown)=>k==='heroes.login.id'?typeof v==='string'&&v.length<=64:k==='heroes.login.theme'?v==='light'||v==='dark':k==='t3p.answerFont'?v==='serif'||v==='sans':['t3p.sidebarCollapsed','t3p.councilDepth'].includes(k)&&typeof v==='boolean';
export class UiPreferences{
 readonly root:string;
 constructor(root:string){this.root=root;}
 read():Preferences{const file=assertManagedPath(join(this.root,'ui-preferences.json'),this.root);if(!existsSync(file))return {};try{const value=JSON.parse(readFileSync(file,'utf8'));return Object.fromEntries(Object.entries(value).filter(([k,v])=>valid(k,v))) as Preferences;}catch{return {};}}
 save(patch:unknown):Preferences{
  if(!patch||typeof patch!=='object'||Array.isArray(patch)||Object.entries(patch).some(([k,v])=>!valid(k,v)))throw Error('表示の保存内容を確認してください');
  const value={...this.read(),...patch} as Preferences,file=assertManagedPath(join(this.root,'ui-preferences.json'),this.root),tmp=assertManagedPath(file+'.tmp',this.root);
  writeFileSync(tmp,JSON.stringify(value),{encoding:'utf8',flag:'wx',flush:true});renameSync(tmp,file);return value;
 }
}
