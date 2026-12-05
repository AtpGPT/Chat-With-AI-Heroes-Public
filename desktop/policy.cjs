const fs=require('node:fs'),path=require('node:path');
const storage=require(fs.existsSync(path.join(__dirname,'backend'))?'./backend/shared/platform-storage.cjs':'../shared/platform-storage.cjs');
const managed=storage.checked;
const {externalUrl}=require(fs.existsSync(path.join(__dirname,'backend'))?'./backend/shared/external-url.cjs':'../shared/external-url.cjs');
function desktopPort(_settings,env=process.env){if(!env.T3P_PORT?.trim())return 0;const port=Number(env.T3P_PORT);if(!Number.isInteger(port)||port<1024||port>65535)throw new Error('試験用ポートの設定を確認してください');return port;}
/** 3.0.0 export (SPEC v3.0 §A6): only files this app's own page made (blob: URLs of the app's origin) may be saved. */
function downloadAllowed(value,origin){try{const u=new URL(value);if(u.protocol!=='blob:')return false;return new URL(u.pathname).origin===origin;}catch{return false;}}
function liveContents(win){if(!win||win.isDestroyed())return null;const contents=win.webContents;return contents&&!contents.isDestroyed()?contents:null;}
function appRequestHeaders(details,win,origin,token){
 const headers={...details.requestHeaders};for(const name of Object.keys(headers))if(name.toLowerCase()==='x-t3p-token')delete headers[name];
 const contents=liveContents(win);try{if(contents&&details.webContentsId===contents.id&&new URL(details.url).origin===origin)headers['x-t3p-token']=token;}catch{}
 return headers;
}
module.exports={managed,externalUrl,desktopPort,downloadAllowed,liveContents,appRequestHeaders};
