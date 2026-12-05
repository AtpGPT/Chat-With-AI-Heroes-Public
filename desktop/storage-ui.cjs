const fs=require('node:fs'),path=require('node:path'),crypto=require('node:crypto');
const storage=require(fs.existsSync(path.join(__dirname,'backend'))?'./backend/shared/platform-storage.cjs':'../shared/platform-storage.cjs');
function migrationFile(location){return storage.checked(location.locationFile+'.pending.json');}
/** Invoked only on the normal relaunch, after both the previous backend and Electron have closed. */
function finishSwitch(location,id){
 if(!/^[a-f0-9-]{36}$/.test(id))throw Error('保存先の変更記録を確認できません');
 const file=migrationFile(location),job=JSON.parse(fs.readFileSync(file,'utf8'));if(job.id!==id||job.format!==1||!['copy','existing'].includes(job.mode))throw Error('保存先の変更記録が一致しません');
 storage.checked(job.source);storage.checked(job.target);storage.unlocked(job.source);storage.unlocked(job.target);
 let result=null;if(job.mode==='copy')result=storage.copyData(job.source,job.target);
 storage.selectLocation(location.locationFile,job.target,true);
 fs.renameSync(file,file+'.completed-'+id); // Retain the result instead of deleting a previous location's records.
 return {dataDir:job.target,source:job.source,result};
}
async function firstImport({dialog,location,root}){
 if(storage.hasData(location.dataDir))return null;
 const previous=path.join(root,'data'),suggested=storage.hasData(previous)&&previous!==location.dataDir;
 const choice=await dialog.showMessageBox({type:'question',title:'はじめに',message:suggested?'以前のデータを取り込みますか':'Chat With AI Heroes を使い始めます',detail:'以前のデータはコピーして取り込みます。元のデータは消しません。旧アプリは先に正常に閉じてください。',buttons:suggested?['以前のデータを取り込む','フォルダーを選んで取り込む','新しく使い始める','終了']:['新しく使い始める','フォルダーを選んで取り込む','終了'],defaultId:0,cancelId:suggested?3:2,noLink:true});
 if(choice.response===(suggested?3:2))return {cancelled:true};
 let source=suggested&&choice.response===0?previous:null;
 if(choice.response===1){const picked=await dialog.showOpenDialog({title:'以前の data フォルダーを選ぶ',properties:['openDirectory'],buttonLabel:'取り込むフォルダーを選ぶ'});if(picked.canceled)return {cancelled:true};source=picked.filePaths[0];}
 if(!source)return null;
 if(!fs.existsSync(path.join(source,'settings.json'))||!fs.existsSync(path.join(source,'council.sqlite')))throw Error('以前の data フォルダー（設定と会話データがある場所）を選んでください');
 const plan=storage.inspectCopy(source,location.dataDir);
 const ok=await dialog.showMessageBox({type:'question',title:'データの取り込みを確認',message:'以前のデータをコピーします',detail:`元：${source}\n先：${location.dataDir}\n${plan.files}ファイル / ${plan.bytes}バイト\nアカウントのロック・会話・設定を引き継ぎます。`,buttons:['コピーして取り込む','やめる'],defaultId:1,cancelId:1,noLink:true});
 if(ok.response!==0)return {cancelled:true};
 return {source,result:storage.copyData(source,location.dataDir)};
}
async function prepareSwitch({dialog,win,location,root,mode}){
 if(location.overridden&&!process.env.T3P_LOCATION_FILE)throw Error('試験用保存場所を指定した起動では、本番の保存場所を変更できません');
 let target=mode==='default'?location.defaultDir:mode==='portable'?path.join(root,'data'):null;
 if(mode==='choose'){const result=await dialog.showOpenDialog(win,{title:'データの保存先を選ぶ',properties:['openDirectory','createDirectory']});if(result.canceled)return null;target=result.filePaths[0];}
 storage.checked(target);if(storage.inside(target,location.dataDir)||storage.inside(location.dataDir,target))throw Error('同じ場所や重なる保存先は選べません');storage.unlocked(target);
 const existing=storage.hasData(target);
 const result=await dialog.showMessageBox(win,{type:'question',title:'データの保存先を変更',message:existing?'この場所には既にデータがあります。上書きはしません。':'今のデータをコピーして保存先を変更します',detail:`現在：${location.dataDir}\n変更先：${target}\n${existing?'その場所にあるデータを使います。':'正常終了してからコピーし、数とサイズを確認します。'}\n再起動します。古いデータは残ります。`,buttons:[existing?'その場所のデータを使う':'コピーして再起動','やめる'],defaultId:1,cancelId:1,noLink:true});
 if(result.response!==0)return null;
 const id=crypto.randomUUID(),file=migrationFile(location);storage.checked(file);fs.mkdirSync(path.dirname(file),{recursive:true});
 // Never overwrite an interrupted migration; it requires investigation.
 fs.writeFileSync(file,JSON.stringify({format:1,id,source:location.dataDir,target,mode:existing?'existing':'copy'}),{encoding:'utf8',flag:'wx',flush:true});return {id,target};
}
module.exports={firstImport,prepareSwitch,finishSwitch};
