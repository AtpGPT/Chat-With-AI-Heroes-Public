/** Presentation only; queries keep the original IANA time-zone identifier. */
export function timeZoneLabel(timeZone:string,at=new Date()):string {
 const offset=new Intl.DateTimeFormat('en-US',{timeZone,timeZoneName:'longOffset'}).formatToParts(at).find(p=>p.type==='timeZoneName')!.value;
 const match=/^GMT([+-])(\d{2}):(\d{2})$/.exec(offset);
 const utc=match?`UTC${match[1]}${Number(match[2])}${match[3]==='00'?'':':'+match[3]}`:'UTC+0';
 return utc==='UTC+9'?`日本時間（${utc}）`:utc;
}
