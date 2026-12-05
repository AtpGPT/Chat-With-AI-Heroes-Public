// Platform boundary shared by desktop and backend. No application services or secrets here.
const fs=require('node:fs'),path=require('node:path'),os=require('node:os');
function inside(child,parent){const norm=p=>process.platform==='win32'?path.resolve(p).toLowerCase():path.resolve(p);const rel=path.relative(norm(parent),norm(child));return rel===''||(!rel.startsWith('..'+path.sep)&&rel!=='..'&&!path.isAbsolute(rel));}
function checked(input){
 if(typeof input!=='string'||!input.trim()||!path.isAbsolute(input))throw Error('保存先は絶対パスで指定してください');
 const result=path.resolve(input);
 for(let p=result;;p=path.dirname(p)){try{if(fs.lstatSync(p).isSymbolicLink())throw Error('リンク経由の保存先は使えません');}catch(e){if(e.code!=='ENOENT')throw e;}if(path.dirname(p)===p)break;}
 return result;
}
function assertPath(input,root){const dir=checked(root),file=checked(input);if(!inside(file,dir))throw Error('保存先が使用中のデータ保存先の範囲外です');return file;}
function resolveLocation(env=process.env){
 const base=path.join(env.LOCALAPPDATA||path.join(os.homedir(),'.local','share'),'Chat With AI Heroes');
 const defaultDir=checked(path.join(base,'data')),locationFile=checked(env.T3P_LOCATION_FILE||path.join(base,'location.json'));
 if(env.T3P_DATA_DIR?.trim())return {dataDir:checked(env.T3P_DATA_DIR.trim()),defaultDir,locationFile,overridden:true};
 let dataDir=defaultDir;
 if(fs.existsSync(locationFile)){let saved;try{saved=JSON.parse(fs.readFileSync(locationFile,'utf8'));}catch{throw Error('データ保存場所の指定を読み込めません');}
  if(saved?.format!==1||typeof saved.dataDir!=='string')throw Error('データ保存場所の指定を確認してください');dataDir=checked(saved.dataDir);
 }
 return {dataDir,defaultDir,locationFile,overridden:false};
}
function unlocked(dir){checked(dir);if(fs.existsSync(path.join(dir,'app.lock')))throw Error('データが使用中か、前回の終了確認が必要です。アプリを正常に閉じてください（ロックは変更しません）');}
function manifest(dir){
 checked(dir);if(!fs.statSync(dir).isDirectory())throw Error('データのフォルダーを選んでください');const files=[];
 function walk(current,prefix=''){for(const entry of fs.readdirSync(current,{withFileTypes:true}).sort((a,b)=>a.name.localeCompare(b.name))){
  if(!prefix&&['runtime','app.lock'].includes(entry.name))continue;
  const file=checked(path.join(current,entry.name)),rel=prefix+entry.name,stat=fs.lstatSync(file);
  if(stat.isDirectory())walk(file,rel+'/');else if(stat.isFile())files.push({path:rel,size:stat.size});else throw Error('コピーできない種類のファイルがあります');
 }}walk(dir);return files.sort((a,b)=>a.path.localeCompare(b.path));
}
function hasData(dir){checked(dir);return fs.existsSync(dir)&&fs.readdirSync(dir).length>0;}
function inspectCopy(source,target){source=checked(source);target=checked(target);if(inside(source,target)||inside(target,source))throw Error('同じ場所や重なる保存先にはコピーできません');unlocked(source);unlocked(target);const files=manifest(source);return {source,target,existing:hasData(target),files:files.length,bytes:files.reduce((n,f)=>n+f.size,0)};}
function copyData(source,target){
 const plan=inspectCopy(source,target);if(plan.existing)throw Error('コピー先には既にデータがあります。空のフォルダーを選んでください');
 const before=manifest(plan.source);fs.mkdirSync(plan.target,{recursive:true});
 for(const file of before){const src=assertPath(path.join(plan.source,file.path),plan.source),dest=assertPath(path.join(plan.target,file.path),plan.target);fs.mkdirSync(path.dirname(dest),{recursive:true});fs.copyFileSync(src,dest,fs.constants.COPYFILE_EXCL);}
 const after=manifest(plan.target),sourceAfter=manifest(plan.source);
 if(JSON.stringify(before)!==JSON.stringify(after)||JSON.stringify(before)!==JSON.stringify(sourceAfter))throw Error('コピーしたファイル数・サイズが一致しません。保存場所は切り替えません');
 return {files:after.length,bytes:after.reduce((n,f)=>n+f.size,0)};
}
function selectLocation(file,target,confirmed){
 if(confirmed!==true)throw Error('保存先の変更には確認が必要です');checked(file);checked(target);unlocked(target);if(!fs.existsSync(target)||!fs.statSync(target).isDirectory())throw Error('保存先がありません');
 fs.mkdirSync(path.dirname(file),{recursive:true});const tmp=checked(file+'.tmp');fs.writeFileSync(tmp,JSON.stringify({format:1,dataDir:path.resolve(target)},null,2),{encoding:'utf8',flag:'wx',flush:true});fs.renameSync(tmp,file);
}
function existingPrevious(migration){
 const source=migration?.source;if(typeof source!=='string')return null;
 try{return fs.statSync(source).isDirectory()?source:null;}catch{return null;}
}
module.exports={inside,checked,assertPath,resolveLocation,unlocked,manifest,hasData,inspectCopy,copyData,selectLocation,existingPrevious};
