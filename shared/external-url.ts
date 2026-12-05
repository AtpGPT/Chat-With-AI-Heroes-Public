/** Browser navigation policy only. Stored sources remain unchanged; no DNS lookup. */
// Keep in sync with external-url.cjs; v421-external-url.test.ts checks both input tables.
function blockedIPv4(octets:number[]){
 const [a,b]=octets;
 return a===0||a===10||a===127||(a===100&&b>=64&&b<=127)||(a===169&&b===254)||(a===172&&b>=16&&b<=31)||(a===192&&b===168)||a>=224;
}
export function externalUrl(value:unknown):boolean{
 if(typeof value!=='string')return false;
 try{
  const url=new URL(value);
  if(!['http:','https:'].includes(url.protocol)||url.username||url.password)return false;
  const host=url.hostname.toLowerCase().replace(/\.+$/,'');
  if(host.startsWith('[')){
   // URL has already validated and canonicalized the IPv6 literal, including mapped IPv4.
   const parts=host.slice(1,-1).split('::'),left=parts[0]?parts[0].split(':'):[],right=parts[1]?parts[1].split(':'):[];
   const words=[...left,...Array(parts.length===2?8-left.length-right.length:0).fill('0'),...right].map(w=>parseInt(w,16));
   if(words.every(w=>w===0)||words.slice(0,7).every(w=>w===0)&&words[7]===1)return false;
   if((words[0]&0xfe00)===0xfc00||(words[0]&0xffc0)===0xfe80||(words[0]&0xff00)===0xff00)return false;
   if(words.slice(0,5).every(w=>w===0)&&words[5]===0xffff)return !blockedIPv4([words[6]>>>8,words[6]&255,words[7]>>>8,words[7]&255]);
   return true;
  }
  if(/^\d+\.\d+\.\d+\.\d+$/.test(host))return !blockedIPv4(host.split('.').map(Number));
  return host.includes('.')&&!['localhost','local','internal','lan','home','corp'].some(s=>host===s||host.endsWith('.'+s));
 }catch{return false;}
}

