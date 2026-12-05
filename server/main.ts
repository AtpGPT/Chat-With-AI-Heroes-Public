import {randomBytes} from 'node:crypto';
import {join} from 'node:path';
import {mkdirSync} from 'node:fs';
import {APP_VERSION} from './app.ts';
import {acquireDataLock,APP_ROOT,DataLockedError,resolveDataDir} from './config.ts';
import {assertManagedPath} from './paths.ts';
import {createAccountStorage} from './account-storage.ts';
import {createHttpServer} from './http.ts';
import {createDesktopBridge} from './desktop-bridge.ts';
import {acquireApiProcessLock} from './api-process-lock.ts';

async function main(){
 const dataDir=resolveDataDir(),runtime=assertManagedPath(join(dataDir,'runtime'),dataDir);mkdirSync(runtime,{recursive:true});
 process.env.TEMP=process.env.TMP=process.env.TMPDIR=runtime;
 let releaseLock:()=>void;
 let releaseProcess:(()=>Promise<void>)|undefined;
 try{releaseProcess=await acquireApiProcessLock(dataDir);releaseLock=acquireDataLock(dataDir,true);}catch(error){await releaseProcess?.();if(error instanceof DataLockedError){console.error('[heroes] 保存先を使用中のプロセスが動いています。起動中のアプリを確認してください。問題が続く場合はサポートへ連絡してください。ロックは変更していません。');return;}throw error;}
 const release=async()=>{releaseLock();await releaseProcess!();};
 const desktop=process.connected?createDesktopBridge():undefined;
 let spaces;
 try{spaces=createAccountStorage({dataDir,desktop,apiRecovery:true});}catch(error){await release();throw error;}
 const app=spaces.get('owner'),token=randomBytes(32).toString('hex');
 const requested=process.env.T3P_PORT?.trim()?Number(process.env.T3P_PORT):0;
 if(!Number.isInteger(requested)||requested!==0&&(requested<1024||requested>65535)){await spaces.close();await release();throw Error('試験用ポートが不正です');}
 const server=createHttpServer({app,workspaces:spaces,token,port:requested,staticDir:join(APP_ROOT,'web','dist')});
 let closing=false;
 const shutdown=async()=>{if(closing)return;closing=true;console.log('[heroes] 終了しています…');server.close();await spaces.close();await release();process.exit(0);};
 server.on('error',async()=>{console.error('[heroes] サーバーを起動できません。使用中の試験用ポートを確認してください。');await shutdown();});
 server.listen(requested,'127.0.0.1',()=>{const port=(server.address() as {port:number}).port;console.log(`[heroes] Chat With AI Heroes v${APP_VERSION} 起動（127.0.0.1:${port}）`);if(process.send)process.send({type:'heroes-ready',port,token});else console.log('[heroes] 画面はWindowsポータブル版から開いてください。起動の合言葉はログには出しません。');});
 process.on('message',(message:any)=>{if(message?.type==='heroes-shutdown')void shutdown();});
 process.on('disconnect',()=>void shutdown());for(const name of ['SIGINT','SIGTERM','SIGHUP'] as const)process.on(name,()=>void shutdown());if(process.platform==='win32')process.on('SIGBREAK',()=>void shutdown());
 process.on('exit',()=>releaseLock());
}
main().catch(()=>{console.error('[heroes] 起動できません。保存先・設定・配布ファイルを確認してください。');process.exitCode=1;});
