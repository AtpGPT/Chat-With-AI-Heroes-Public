import {createServer} from 'node:net';
import {createHash} from 'node:crypto';
import {mkdirSync,realpathSync} from 'node:fs';
import {join} from 'node:path';
import {assertManagedPath} from './paths.ts';
import {DataLockedError} from './config.ts';

/** OS-owned exclusion precedes stale-file recovery. Windows named pipes disappear
 * when their owning process exits, so takeover has no read/delete/create race.
 * https://nodejs.org/api/net.html#ipc-support */
export async function acquireApiProcessLock(dataDir:string):Promise<()=>Promise<void>> {
 assertManagedPath(dataDir,dataDir);mkdirSync(dataDir,{recursive:true});
 const canonical=realpathSync.native(dataDir),identity=process.platform==='win32'?canonical.toLowerCase():canonical;
 const key=createHash('sha256').update(identity).digest('hex');
 const path=process.platform==='win32'?`\\\\.\\pipe\\heroes-api-${key}`:process.platform==='linux'?`\0heroes-api-${key}`:join(dataDir,'api-process.sock');
 const server=createServer(socket=>socket.destroy());
 await new Promise<void>((resolve,reject)=>{
  server.once('error',()=>reject(new DataLockedError(0,'API process lock')));
  server.listen({path,exclusive:true},()=>resolve());
 });
 return ()=>new Promise<void>((resolve,reject)=>server.close(error=>error?reject(error):resolve()));
}
