import {createHmac,randomBytes,timingSafeEqual} from 'node:crypto';
const alphabet='ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';
export function newTotpSecret():string {
 let bits=0,value=0,result='';
 for(const byte of randomBytes(20)){value=(value<<8)|byte;bits+=8;while(bits>=5){bits-=5;result+=alphabet[(value>>>bits)&31];}}
 return result;
}
function decode(secret:string):Buffer {
 let bits=0,value=0;const bytes:number[]=[];
 if(!/^[A-Z2-7]{32}$/.test(secret))throw new Error('invalid TOTP secret');
 for(const char of secret){value=(value<<5)|alphabet.indexOf(char);bits+=5;if(bits>=8){bits-=8;bytes.push((value>>>bits)&255);}}
 return Buffer.from(bytes);
}
export function generateTotp(secret:string,timeMs:number):string {
 const counter=Buffer.alloc(8);counter.writeBigUInt64BE(BigInt(Math.floor(timeMs/30000)));
 const hmac=createHmac('sha1',decode(secret)).update(counter).digest(),offset=hmac[hmac.length-1]!&15;
 return String((hmac.readUInt32BE(offset)&0x7fffffff)%1000000).padStart(6,'0');
}
export function verifyTotp(secret:string,code:unknown,timeMs:number,lastCounter=-1):number|null {
 if(typeof code!=='string'||!/^\d{6}$/.test(code))return null;
 const current=Math.floor(timeMs/30000);
 for(const delta of [0,-1,1]){const counter=current+delta;if(counter<0||counter<=lastCounter)continue;
  if(timingSafeEqual(Buffer.from(generateTotp(secret,counter*30000)),Buffer.from(code)))return counter;
 }
 return null;
}
