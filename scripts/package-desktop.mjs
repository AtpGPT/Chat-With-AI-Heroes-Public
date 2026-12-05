import {cpSync,mkdirSync,existsSync,readFileSync,writeFileSync,renameSync,readdirSync,lstatSync} from 'node:fs';
import {join,resolve,dirname} from 'node:path';
import {fileURLToPath} from 'node:url';
import {createHash} from 'node:crypto';
import {execFileSync} from 'node:child_process';
import {thirdPartyNotices} from './third-party-notices.mjs';
const root=resolve(dirname(fileURLToPath(import.meta.url)),'..');
if(process.platform!=='win32'||process.arch!=='x64')throw Error('この配布ビルドはWindows x64専用です');
const {assertManagedPath}=await import('../server/paths.ts');
const buildRoot=join(root,'.tmp');
const commit=execFileSync('cmd.exe',['/d','/s','/c','git rev-parse HEAD'],{cwd:root,windowsHide:true,encoding:'utf8'}).trim();
const version=JSON.parse(readFileSync(join(root,'package.json'),'utf8')).version;
const output=assertManagedPath(join(root,'.tmp','desktop-build',`Chat-With-AI-Heroes-${version}-${Date.now()}`),buildRoot);
mkdirSync(output,{recursive:true});
const nodeDir=assertManagedPath(join(root,'.tmp','node-distribution'),buildRoot);mkdirSync(nodeDir,{recursive:true});
const nodeVersion='24.15.0',zipName=`node-v${nodeVersion}-win-x64.zip`,zip=join(nodeDir,zipName);
if(!existsSync(join(nodeDir,`node-v${nodeVersion}-win-x64`,'node.exe'))){
 const sums=await fetch(`https://nodejs.org/dist/v${nodeVersion}/SHASUMS256.txt`);if(!sums.ok)throw Error('Node確認値の取得失敗');
 const expected=(await sums.text()).split('\n').find(l=>l.endsWith('  '+zipName))?.split(' ')[0];if(!expected)throw Error('Node確認値なし');
 const res=await fetch(`https://nodejs.org/dist/v${nodeVersion}/${zipName}`);if(!res.ok)throw Error('Node取得失敗');const bytes=Buffer.from(await res.arrayBuffer());
 if(createHash('sha256').update(bytes).digest('hex')!==expected)throw Error('Node整合性不一致');writeFileSync(zip,bytes);
 execFileSync('powershell.exe',['-NoProfile','-NonInteractive','-Command',`Expand-Archive -LiteralPath '${zip.replaceAll("'","''")}' -DestinationPath '${nodeDir.replaceAll("'","''")}'`],{windowsHide:true,stdio:'inherit'});
}
cpSync(join(root,'node_modules','electron','dist'),output,{recursive:true});
renameSync(join(output,'electron.exe'),join(output,'Chat With AI Heroes.exe'));
const appDir=join(output,'resources','app'),backend=join(appDir,'backend');mkdirSync(backend,{recursive:true});
for(const name of ['main.cjs','policy.cjs','key-vault.cjs','storage-ui.cjs','edition.cjs'])cpSync(join(root,'desktop',name),join(appDir,name));
writeFileSync(join(appDir,'package.json'),JSON.stringify({name:'chat-with-ai-heroes',version,main:'main.cjs'}));
// Explicit roots only: never copy repo, data, docs, fixtures, .env or development logs.
for(const name of ['server','shared'])cpSync(join(root,name),join(backend,name),{recursive:true,filter:src=>lstatSync(src).isDirectory()||src.endsWith('.ts')||src.endsWith('.cjs')});
cpSync(join(root,'web','dist'),join(backend,'web','dist'),{recursive:true});
writeFileSync(join(backend,'package.json'),JSON.stringify({type:'module',version}));
const copied=new Set();function dependency(name){if(copied.has(name))return;const src=join(root,'node_modules',name);if(!existsSync(src))return;copied.add(name);cpSync(src,join(backend,'node_modules',name),{recursive:true});const p=JSON.parse(readFileSync(join(src,'package.json'),'utf8'));for(const dep of Object.keys({...p.dependencies,...p.optionalDependencies}))dependency(dep);}
// Browser-bundled QR code dependencies still need their redistribution notices.
mkdirSync(join(backend,'licenses'),{recursive:true});
for(const [name,file] of [['qrcode','license'],['dijkstrajs','LICENSE.md']])cpSync(join(root,'node_modules',name,file),join(backend,'licenses',name+'-LICENSE.txt'));
mkdirSync(join(appDir,'runtime'));for(const name of ['node.exe','LICENSE'])cpSync(join(nodeDir,`node-v${nodeVersion}-win-x64`,name),join(appDir,'runtime',name));
const notices=thirdPartyNotices(root,join(nodeDir,`node-v${nodeVersion}-win-x64`));
writeFileSync(join(root,'docs/release/THIRD-PARTY-NOTICES.txt'),notices.text);
cpSync(join(root,'docs/release'),output,{recursive:true});
const files=[];function walk(dir,prefix=''){for(const entry of readdirSync(dir,{withFileTypes:true})){const abs=join(dir,entry.name),rel=prefix+entry.name;if(lstatSync(abs).isSymbolicLink())throw Error('配布物内リンク');if(entry.isDirectory())walk(abs,rel+'/');else files.push({path:rel,size:lstatSync(abs).size,sha256:createHash('sha256').update(readFileSync(abs)).digest('hex')});}}
walk(output);writeFileSync(join(output,'manifest.json'),JSON.stringify({version,commit,node:nodeVersion,electron:'44.7.2',files},null,2));
const archive=output+'.zip';execFileSync('powershell.exe',['-NoProfile','-NonInteractive','-Command',`Compress-Archive -LiteralPath '${output.replaceAll("'","''")}' -DestinationPath '${archive.replaceAll("'","''")}'`],{windowsHide:true,stdio:'inherit'});
console.log(JSON.stringify({output,archive,files:files.length}));
