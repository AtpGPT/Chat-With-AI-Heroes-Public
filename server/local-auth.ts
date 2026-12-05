import {createCipheriv,createDecipheriv,createHash,randomBytes,scryptSync,timingSafeEqual} from 'node:crypto';
import {mkdirSync} from 'node:fs';
import {join} from 'node:path';
import {DatabaseSync} from 'node:sqlite';
import {assertManagedPath} from './paths.ts';
import {newTotpSecret,verifyTotp} from './totp.ts';

/** 3.0.0 でゲストを外した（D3-12）。古い 'guest' のセッションは受け付けない。 */
export type SessionRole='owner';
export class LocalAuthError extends Error {
 status:number;code:string;
 constructor(message:string,status=400,code='local_auth'){super(message);this.status=status;this.code=code;}
}
const digest=(value:string)=>createHash('sha256').update(value).digest('hex');
const derive=(password:string,salt:string)=>scryptSync(password,salt,32,{N:32768,r:8,p:1,maxmem:64*1024*1024});
const passwordHash=(password:string,salt:string)=>derive(password,salt).toString('hex');
const equal=(a:string,b:string)=>a.length===b.length&&timingSafeEqual(Buffer.from(a),Buffer.from(b));
function credentials(username:unknown,password:unknown):asserts password is string {
 if(typeof username!=='string'||!/^\S[^\r\n\x00-\x1f]{1,62}\S$/u.test(username)||username!==username.trim())throw new LocalAuthError('IDは前後に空白を含まない3〜64文字にしてください');
 if(typeof password!=='string'||password.length<12||password.length>256)throw new LocalAuthError('パスワードは12〜256文字にしてください');
}
function seal(secret:string,password:string,salt:string):string {
 const key=derive(password,'heroes-totp-v1:'+salt),nonce=randomBytes(12);
 try{const cipher=createCipheriv('aes-256-gcm',key,nonce);cipher.setAAD(Buffer.from('heroes-totp-v1'));
  const ciphertext=Buffer.concat([cipher.update(secret,'utf8'),cipher.final()]);
  return [nonce,cipher.getAuthTag(),ciphertext].map(x=>x.toString('base64')).join('.');
 }finally{key.fill(0);}
}
function unseal(box:string,password:string,salt:string):string {
 const key=derive(password,'heroes-totp-v1:'+salt);
 try{const parts=box.split('.');if(parts.length!==3)throw new Error('invalid TOTP envelope');
  const cipher=createDecipheriv('aes-256-gcm',key,Buffer.from(parts[0]!,'base64'));
  cipher.setAAD(Buffer.from('heroes-totp-v1'));cipher.setAuthTag(Buffer.from(parts[1]!,'base64'));
  return Buffer.concat([cipher.update(Buffer.from(parts[2]!,'base64')),cipher.final()]).toString('utf8');
 }finally{key.fill(0);}
}
type Owner={username:string;salt:string;hash:string;recovery:string;totp:string|null;pending_totp:string|null;pending_expires:number;last_counter:number};
export class LocalAuth {
 #db:DatabaseSync;#now:()=>number;
 constructor(dataDir:string,now=Date.now){
  mkdirSync(assertManagedPath(dataDir,dataDir),{recursive:true});this.#now=now;
  this.#db=new DatabaseSync(assertManagedPath(join(dataDir,'local-auth.sqlite'),dataDir));
  this.#db.exec("PRAGMA journal_mode=DELETE; PRAGMA secure_delete=ON; CREATE TABLE IF NOT EXISTS owner(id INTEGER PRIMARY KEY CHECK(id=1),username TEXT NOT NULL,salt TEXT NOT NULL,hash TEXT NOT NULL,recovery TEXT NOT NULL); CREATE TABLE IF NOT EXISTS sessions(hash TEXT PRIMARY KEY,expires INTEGER NOT NULL); CREATE TABLE IF NOT EXISTS attempts(id INTEGER PRIMARY KEY CHECK(id=1),failures INTEGER NOT NULL,until_ms INTEGER NOT NULL); INSERT OR IGNORE INTO attempts VALUES(1,0,0);");
  this.#transaction(()=>{
   const add=(table:string,column:string,definition:string)=>{if(!this.#db.prepare('PRAGMA table_info('+table+')').all().some(r=>r.name===column))this.#db.exec('ALTER TABLE '+table+' ADD COLUMN '+column+' '+definition);};
   add('owner','totp','TEXT');add('owner','pending_totp','TEXT');add('owner','pending_expires','INTEGER NOT NULL DEFAULT 0');add('owner','last_counter','INTEGER NOT NULL DEFAULT -1');
   add('sessions','role',"TEXT NOT NULL DEFAULT 'owner'");
   this.#db.exec('CREATE TABLE IF NOT EXISTS recovery_codes(hash TEXT PRIMARY KEY)');
  });
 }
 #transaction<T>(run:()=>T):T {this.#db.exec('BEGIN IMMEDIATE');try{const value=run();this.#db.exec('COMMIT');return value;}catch(error){this.#db.exec('ROLLBACK');throw error;}}
 configured(){return !!this.#owner();}
 #owner(){return this.#db.prepare('SELECT username,salt,hash,recovery,totp,pending_totp,pending_expires,last_counter FROM owner WHERE id=1').get() as Owner|undefined;}
 account(){const owner=this.#owner();return owner?{username:owner.username,mfaEnabled:!!owner.totp,recoveryRemaining:1+Number(this.#db.prepare('SELECT count(*) AS n FROM recovery_codes').get()!.n)}:null;}
 #limit(){const row=this.#db.prepare('SELECT until_ms FROM attempts WHERE id=1').get()!;if(Number(row.until_ms)>this.#now())throw new LocalAuthError('しばらく待ってからもう一度お試しください',429);}
 #fail(message='ID・パスワードまたは回復コードを確認してください',code='local_auth'):never {
  this.#db.prepare('UPDATE attempts SET failures=failures+1 WHERE id=1').run();
  const count=Number(this.#db.prepare('SELECT failures FROM attempts WHERE id=1').get()!.failures);
  if(count>=5)this.#db.prepare('UPDATE attempts SET failures=0,until_ms=? WHERE id=1').run(this.#now()+30000);
  throw new LocalAuthError(message,401,code);
 }
 #success(){this.#db.exec('UPDATE attempts SET failures=0,until_ms=0 WHERE id=1');}
 #password(password:unknown):Owner {
  this.#limit();const owner=this.#owner();
  if(!owner||typeof password!=='string'||password.length>256||!equal(passwordHash(password,owner.salt),owner.hash))return this.#fail();
  return owner;
 }
 #proof(password:unknown,otp:unknown):Owner {
  const owner=this.#password(password);
  if(owner.totp){
   const counter=verifyTotp(unseal(owner.totp,password as string,owner.salt),otp,this.#now(),owner.last_counter);
   if(counter===null)return this.#fail('認証アプリの新しい6桁のコードを入力してください。同じコードは再利用できません。','mfa_required');
   this.#db.prepare('UPDATE owner SET last_counter=? WHERE id=1').run(counter);
  }
  return owner;
 }
 #session(remember:boolean,role:SessionRole='owner'){
  const token=randomBytes(32).toString('hex'),expires=this.#now()+(remember?30*86400000:12*3600000);
  this.#db.prepare('DELETE FROM sessions WHERE expires<=?').run(this.#now());
  this.#db.prepare('DELETE FROM sessions WHERE role=? AND hash IN (SELECT hash FROM sessions WHERE role=? ORDER BY expires DESC LIMIT -1 OFFSET 19)').run(role,role);
  this.#db.prepare('INSERT INTO sessions(hash,expires,role) VALUES(?,?,?)').run(digest(token),expires,role);return {token,expires,remember};
 }
 #codes(){
  const recoveryCodes=Array.from({length:10},()=>randomBytes(24).toString('hex').match(/.{8}/g)!.join('-'));
  this.#db.exec('DELETE FROM recovery_codes');
  const hashes=recoveryCodes.map(code=>digest(code.replaceAll('-','')));
  this.#db.prepare('UPDATE owner SET recovery=? WHERE id=1').run(hashes[0]!);
  const insert=this.#db.prepare('INSERT INTO recovery_codes VALUES(?)');for(const hash of hashes.slice(1))insert.run(hash);
  return {recoveryCode:recoveryCodes[0]!,recoveryCodes};
 }
 setup(username:unknown,password:unknown,remember:boolean){
  credentials(username,password);if(this.configured())throw new LocalAuthError('初回登録は完了しています',409);
  const salt=randomBytes(16).toString('hex'),hash=passwordHash(password,salt);
  return this.#transaction(()=>{
   if(this.configured())throw new LocalAuthError('初回登録は完了しています',409);
   this.#db.prepare('INSERT INTO owner(id,username,salt,hash,recovery) VALUES(1,?,?,?,?)').run(username as string,salt,hash,'');
   return {...this.#session(remember),...this.#codes()};
  });
 }
 login(username:unknown,password:unknown,remember:boolean,otp?:unknown){
  this.#limit();const owner=this.#owner();
  if(!owner||username!==owner.username)return this.#fail();
  this.#proof(password,otp);this.#success();return this.#session(remember);
 }
 check(token:unknown):{username:string;expires:number;role:SessionRole}|null {
  if(typeof token!=='string'||!/^[a-f0-9]{64}$/.test(token))return null;
  const row=this.#db.prepare('SELECT expires,role FROM sessions WHERE hash=? AND expires>?').get(digest(token),this.#now());
  if(!row)return null;
  const owner=this.#owner();return row.role==='owner'&&owner?{username:owner.username,expires:Number(row.expires),role:'owner'}:null;
 }
 recoverAccount(username:unknown,code:unknown,password:unknown){
  this.#limit();const owner=this.#owner(),normalized=typeof code==='string'?code.replaceAll('-',''):'';
  if(!owner||username!==owner.username||!/^[a-f0-9]{48}$/.test(normalized))return this.#fail();
  const hash=digest(normalized);
  if(!equal(hash,owner.recovery)&&!this.#db.prepare('SELECT hash FROM recovery_codes WHERE hash=?').get(hash))return this.#fail();
  credentials(username,password);
  const salt=randomBytes(16).toString('hex');
  const result=this.#transaction(()=>{
   this.#db.prepare('UPDATE owner SET salt=?,hash=?,totp=NULL,pending_totp=NULL,pending_expires=0,last_counter=-1 WHERE id=1').run(salt,passwordHash(password,salt));
   this.revokeAll('owner');return this.#codes();
  });this.#success();return result;
 }
 recover(username:unknown,code:unknown,password:unknown){return this.recoverAccount(username,code,password).recoveryCode;}
 changePassword(current:unknown,password:unknown,otp?:unknown){
  const existing=this.#owner();credentials(existing?.username,password);
  const owner=this.#proof(current,otp),salt=randomBytes(16).toString('hex');
  const totp=owner.totp?seal(unseal(owner.totp,current as string,owner.salt),password,salt):null;
  this.#transaction(()=>{this.#db.prepare('UPDATE owner SET salt=?,hash=?,totp=?,pending_totp=NULL,pending_expires=0 WHERE id=1').run(salt,passwordHash(password,salt),totp);this.revokeAll('owner');});this.#success();
 }
 changeId(username:unknown,password:unknown,otp?:unknown){
  credentials(username,password);this.#proof(password,otp);
  this.#transaction(()=>{this.#db.prepare('UPDATE owner SET username=?,pending_totp=NULL,pending_expires=0 WHERE id=1').run(username as string);this.revokeAll('owner');});this.#success();
 }
 beginTotp(password:unknown){
  const owner=this.#password(password);if(owner.totp)throw new LocalAuthError('2段階認証は有効です',409);
  const secret=newTotpSecret();this.#db.prepare('UPDATE owner SET pending_totp=?,pending_expires=? WHERE id=1').run(seal(secret,password as string,owner.salt),this.#now()+600000);this.#success();
  const uri='otpauth://totp/'+encodeURIComponent('Chat With AI Heroes:'+owner.username)+'?secret='+secret+'&issuer='+encodeURIComponent('Chat With AI Heroes')+'&algorithm=SHA1&digits=6&period=30';
  return {secret,uri};
 }
 confirmTotp(password:unknown,otp:unknown){
  const owner=this.#password(password);
  if(!owner.pending_totp||owner.pending_expires<=this.#now())throw new LocalAuthError('設定が期限切れです。最初からやり直してください');
  const counter=verifyTotp(unseal(owner.pending_totp,password as string,owner.salt),otp,this.#now());
  if(counter===null)return this.#fail('認証アプリの6桁のコードを確認してください','mfa_required');
  const result=this.#transaction(()=>{this.#db.prepare('UPDATE owner SET totp=pending_totp,pending_totp=NULL,pending_expires=0,last_counter=? WHERE id=1').run(counter);this.revokeAll('owner');return this.#codes();});this.#success();return result;
 }
 disableTotp(password:unknown,otp:unknown){this.#proof(password,otp);this.#db.exec('UPDATE owner SET totp=NULL,pending_totp=NULL,pending_expires=0,last_counter=-1 WHERE id=1');this.revokeAll('owner');this.#success();}
 renewRecovery(password:unknown,otp?:unknown){this.#proof(password,otp);const result=this.#transaction(()=>{this.revokeAll('owner');return this.#codes();});this.#success();return result;}
 deleteOwner(password:unknown,otp:unknown,confirmation:unknown,beforeDelete?:()=>void){
  if(confirmation!=='ERASE')throw new LocalAuthError('確認欄にERASEと入力してください');
  this.#proof(password,otp);this.#transaction(()=>{beforeDelete?.();this.#db.exec('DELETE FROM owner; DELETE FROM recovery_codes');this.revokeAll('owner');});this.#success();
 }
 revokeAll(role?:SessionRole){if(role)this.#db.prepare('DELETE FROM sessions WHERE role=?').run(role);else this.#db.exec('DELETE FROM sessions');}
 close(){this.#db.close();}
}

export function sessionToken(cookie:string|undefined){
 const matches=(cookie??'').split(';').map(x=>x.trim()).filter(x=>x.startsWith('heroes_session='));
 return matches.length===1?matches[0]!.slice('heroes_session='.length):'';
}
export function sessionCookie(token:string,remember=false){return 'heroes_session='+token+'; Path=/; HttpOnly; SameSite=Strict'+(!token?'; Max-Age=0':remember?'; Max-Age=2592000':'');}
