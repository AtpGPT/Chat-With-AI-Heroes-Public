import {randomUUID} from 'node:crypto';
export type DesktopCall=(method:string,params?:Record<string,unknown>)=>Promise<any>;
/** Only the spawning Electron process can answer this private parent/child IPC channel. */
export function createDesktopBridge():DesktopCall{
 const pending=new Map<string,{resolve:(value:any)=>void;reject:(error:Error)=>void;timer:NodeJS.Timeout}>();
 process.on('message',(raw:any)=>{if(raw?.type!=='heroes-response'||typeof raw.id!=='string')return;const job=pending.get(raw.id);if(!job)return;pending.delete(raw.id);clearTimeout(job.timer);if(raw.ok===true)job.resolve(raw.value);else job.reject(new Error(typeof raw.error==='string'?raw.error:'アプリの処理を確認できません'));});
 return (method,params={})=>new Promise((resolve,reject)=>{if(!process.send||!process.connected){reject(new Error('この操作はWindowsポータブル版の画面から行ってください'));return;}const id=randomUUID(),timer=setTimeout(()=>{pending.delete(id);reject(new Error('アプリの確認が時間切れになりました'));},120000);pending.set(id,{resolve,reject,timer});process.send!({type:'heroes-request',id,method,params});});
}
