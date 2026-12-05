const {app,BrowserWindow,dialog,shell,session,safeStorage}=require('electron');
const fs=require('node:fs'),path=require('node:path'),{spawn}=require('node:child_process');
const {externalUrl,desktopPort,downloadAllowed,liveContents,appRequestHeaders}=require('./policy.cjs');
const storage=require('./backend/shared/platform-storage.cjs');
const {attachEditionTitle}=require('./edition.cjs');
const {KeyVault}=require('./key-vault.cjs'),{firstImport,prepareSwitch,finishSwitch}=require('./storage-ui.cjs');
const root=path.resolve(__dirname,'../..'),backend=path.join(__dirname,'backend');
let win,child,quitting=false,ready=false,location,migration=null,changing=false,bootstrap;
const switchArg=process.argv.find(x=>x.startsWith('--heroes-storage-switch='));
const dataReady=process.argv.includes('--heroes-data-ready');
try{
 location=storage.resolveLocation();
 if(location.overridden&&!process.env.T3P_LOCATION_FILE)location={...location,locationFile:storage.checked(path.join(path.dirname(location.dataDir),'desktop-test-control','location.json'))};
 bootstrap=!!switchArg||(!dataReady&&!storage.hasData(location.dataDir));
 // Chromium's final profile is fixed BEFORE ready. Import uses a separate bootstrap process.
 const tag=require('node:crypto').createHash('sha256').update(location.dataDir).digest('hex').slice(0,16);
 const profile=storage.checked(bootstrap?path.join(path.dirname(location.locationFile),'bootstrap',tag):path.join(location.dataDir,'desktop'));
 fs.mkdirSync(profile,{recursive:true});app.setPath('userData',profile);app.setPath('sessionData',profile);
 const runtime=storage.checked(bootstrap?path.join(profile,'runtime'):path.join(location.dataDir,'runtime'));fs.mkdirSync(runtime,{recursive:true});
 app.setPath('crashDumps',path.join(runtime,'crash-dumps'));app.setAppLogsPath(path.join(runtime,'desktop-logs'));app.setPath('temp',runtime);process.env.TEMP=process.env.TMP=process.env.TMPDIR=runtime;
}catch(e){dialog.showErrorBox('起動できません',e.message);app.quit();}
app.on('web-contents-created',(_event,contents)=>{
 contents.on('will-attach-webview',event=>event.preventDefault());
 contents.setWindowOpenHandler(({url})=>{if(externalUrl(url))void shell.openExternal(url);return {action:'deny'};});
});
app.whenReady().then(async()=>{
 if(bootstrap){
  if(switchArg){migration=finishSwitch(location,switchArg.split('=')[1]);if(location.overridden)process.env.T3P_DATA_DIR=migration.dataDir;}
  else{migration=await firstImport({dialog,location,root});if(migration?.cancelled){app.quit();return;}}
  if(migration?.source){const receipt=storage.checked(location.locationFile+'.last-migration.json');fs.writeFileSync(receipt,JSON.stringify({source:migration.source,target:migration.dataDir??location.dataDir,result:migration.result}),{encoding:'utf8',flush:true});}
  app.relaunch({args:process.argv.slice(1).filter(x=>!x.startsWith('--heroes-storage-switch=')&&x!=='--heroes-data-ready').concat('--heroes-data-ready')});app.quit();return;
 }
 const data=location.dataDir,runtime=storage.assertPath(path.join(data,'runtime'),data);
 const receipt=storage.checked(location.locationFile+'.last-migration.json');if(fs.existsSync(receipt)){try{const saved=JSON.parse(fs.readFileSync(receipt,'utf8'));if(saved.target===data)migration=saved;}catch{}}
 if(!app.requestSingleInstanceLock()){app.quit();return;}
 app.on('second-instance',()=>{if(win){if(win.isMinimized())win.restore();win.focus();}});
 session.defaultSession.setPermissionRequestHandler((_w,_p,cb)=>cb(false));session.defaultSession.setPermissionCheckHandler(()=>false);
 const port=desktopPort({},process.env),env={...process.env,T3P_DATA_DIR:data,T3P_NO_BROWSER:'1',TEMP:runtime,TMP:runtime,TMPDIR:runtime};
 if(port)env.T3P_PORT=String(port);else delete env.T3P_PORT;
 for(const key of Object.keys(env))if(/^(NODE_OPTIONS|NODE_PATH|ELECTRON_RUN_AS_NODE|ELECTRON_NO_ASAR)$/i.test(key))delete env[key];
 child=spawn(path.join(__dirname,'runtime','node.exe'),['--use-system-ca','--disable-warning=ExperimentalWarning',path.join(backend,'server','main.ts')],{cwd:backend,env,windowsHide:true,stdio:['ignore','ignore','ignore','ipc']});
 const timer=setTimeout(()=>{if(!ready){dialog.showErrorBox('起動を確認できません','同じデータが使用中でないか確認してください。ロックは変更していません。');void stop();}},30000);
 child.on('error',()=>{clearTimeout(timer);dialog.showErrorBox('起動できません','同梱の実行環境を起動できません。');app.quit();});
 child.on('exit',()=>{clearTimeout(timer);if(!quitting)dialog.showErrorBox('アプリが終了しました','保存先の使用状況と配布ファイルを確認してください。');quitting=true;app.quit();});
 child.on('message',async message=>{
  if(message?.type==='heroes-request'){
   if(typeof message.id!=='string'||!message.params||typeof message.params!=='object')return;
   const reply=(ok,value)=>{if(child.connected)child.send({type:'heroes-response',id:message.id,ok,...(ok?{value}:{error:value})});};
   try{
    const p=message.params;
    if(['keys.read','keys.status','keys.save'].includes(message.method)){
     const keyDir=storage.assertPath(p.dataDir,data),vault=new KeyVault(keyDir,safeStorage);
     if(message.method==='keys.read')reply(true,await vault.read());else if(message.method==='keys.status')reply(true,await vault.status());else{await vault.save(p.vendor,p.key);reply(true,{ok:true});}
    }else if(message.method==='storage.info')reply(true,{available:!location.overridden||!!process.env.T3P_LOCATION_FILE,dataDir:data,defaultDir:location.defaultDir,portableDir:path.join(root,'data'),previous:storage.existingPrevious(migration)});
    else if(message.method==='storage.change'){
     if(changing||!['default','portable','choose'].includes(p.mode))throw Error('保存先の変更を確認中です');changing=true;
     try{const job=await prepareSwitch({dialog,win,location,root,mode:p.mode});reply(true,{restarting:!!job});if(job){await session.defaultSession.cookies.flushStore();session.defaultSession.flushStorageData();app.relaunch({args:process.argv.slice(1).filter(x=>!x.startsWith('--heroes-storage-switch=')).concat('--heroes-storage-switch='+job.id)});setImmediate(()=>app.quit());}}finally{changing=false;}
    }else throw Error('この操作には対応していません');
   }catch(e){reply(false,e.message);}return;
  }
  if(ready||message?.type!=='heroes-ready'||!Number.isInteger(message.port)||message.port<1024||message.port>65535||!/^[a-f0-9]{64}$/.test(message.token))return;
  ready=true;clearTimeout(timer);const origin=`http://127.0.0.1:${message.port}`,token=message.token;
  win=new BrowserWindow({title:'Chat With AI Heroes',width:1200,height:840,minWidth:360,minHeight:500,show:false,backgroundColor:'#161616',webPreferences:{sandbox:true,contextIsolation:true,nodeIntegration:false,webSecurity:true,devTools:false}});
  attachEditionTitle(win,process.env.T3P_EDITION);
  session.defaultSession.webRequest.onBeforeSendHeaders((details,callback)=>{
   const headers=appRequestHeaders(details,win,origin,token);
   callback({requestHeaders:headers});
  });
  session.defaultSession.on('will-download',(event,item,contents)=>{const expected=liveContents(win);if(!expected||contents!==expected||!downloadAllowed(item.getURL(),origin))event.preventDefault();});
  win.webContents.on('will-prevent-unload',event=>{const choice=dialog.showMessageBoxSync(win,{type:'question',buttons:['戻る','保存せず閉じる'],defaultId:0,cancelId:0,message:'保存していない変更があります。閉じますか？'});if(choice===1)event.preventDefault();});
  win.setMenu(null);for(const eventName of ['will-navigate','will-redirect'])win.webContents.on(eventName,(event,url)=>{try{if(new URL(url).origin!==origin)event.preventDefault();}catch{event.preventDefault();}});
  win.once('ready-to-show',()=>win.show());void win.loadURL(origin);
 });
}).catch(e=>{dialog.showErrorBox('起動できません',e.message||'保存先と配布ファイルを確認してください。取り込みは再実行していません。');app.quit();});
app.on('before-quit',event=>{if(child&&child.exitCode===null){event.preventDefault();void stop();}});
app.on('window-all-closed',()=>app.quit());
async function stop(){if(quitting)return;quitting=true;if(child?.connected)child.send({type:'heroes-shutdown'});else if(!child||child.exitCode!==null)app.quit();setTimeout(()=>{if(child?.exitCode===null)dialog.showErrorBox('終了をお待ちください','処理の終了確認が続いています。アプリを重ねて起動せず、お待ちください。');},15000).unref();}
