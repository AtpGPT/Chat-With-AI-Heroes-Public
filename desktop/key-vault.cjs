const fs=require('node:fs'),path=require('node:path');
const storage=require(fs.existsSync(path.join(__dirname,'backend'))?'./backend/shared/platform-storage.cjs':'../shared/platform-storage.cjs');
const validKey=value=>typeof value==='string'&&/^[A-Za-z0-9_-]{20,400}$/.test(value);
class KeyVault{
 constructor(dataDir,safeStorage){this.dataDir=storage.checked(dataDir);this.file=storage.assertPath(path.join(dataDir,'api-keys.encrypted.json'),dataDir);this.crypto=safeStorage;}
 async available(){if(!this.crypto.isEncryptionAvailable())throw Error('キーの暗号化を利用できません。このWindows利用者でアプリを起動してください');}
 stored(){
  if(!fs.existsSync(this.file))return {};
  try{const saved=JSON.parse(fs.readFileSync(this.file,'utf8'));if(saved.format!==1||!saved.keys||typeof saved.keys!=='object'||Array.isArray(saved.keys))throw Error();for(const v of ['gpt','claude'])if(saved.keys[v]!==undefined&&typeof saved.keys[v]!=='string')throw Error();return saved.keys;}
  catch{throw Error('暗号化キーの保存形式を確認できません。元のファイルを残してサポートへ連絡してください');}
 }
 async inspect(){
  const saved=this.stored(),keys={},status=[];
  for(const [vendor,keyName] of [['gpt','API_1'],['claude','API_2']]){
   let unreadable=false;
   if(saved[vendor]!==undefined)try{await this.available();const value=this.crypto.decryptString(Buffer.from(saved[vendor],'base64'));if(!validKey(value))throw Error();keys[vendor]=value;}catch{unreadable=true;}
   status.push({vendor,keyName,configured:saved[vendor]!==undefined,last4:keys[vendor]?.slice(-4)??null,...(unreadable?{unreadable:true}:{})});
  }return {keys,status};
 }
 async read(){return (await this.inspect()).keys;}
 async status(){return (await this.inspect()).status;}
 async save(vendor,value){
  if(!['gpt','claude'].includes(vendor)||value!==null&&!validKey(value))throw Error('APIキーの形式を確認してください');await this.available();
  const keys=this.stored();if(value===null)delete keys[vendor];else keys[vendor]=this.crypto.encryptString(value).toString('base64');
  fs.mkdirSync(this.dataDir,{recursive:true});const tmp=storage.assertPath(this.file+'.tmp',this.dataDir);fs.writeFileSync(tmp,JSON.stringify({format:1,keys}),{encoding:'utf8',flag:'wx',flush:true});fs.renameSync(tmp,this.file);
 }
}
module.exports={KeyVault};
