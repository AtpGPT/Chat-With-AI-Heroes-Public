/** Keep the identity outside LocalLogin while updating its location after owner-storage rotation. */
export function trackPreviewLocation(
 enabled:boolean,
 events:{addEventListener(type:string,listener:()=>void):void;removeEventListener(type:string,listener:()=>void):void},
 loadHtml:()=>Promise<string>,report:(location:string)=>void,
):()=>void {
 if(!enabled)return ()=>{};
 let alive=true,sequence=0;
 const refresh=()=>{
  const request=++sequence;report('確認しています…');
  void loadHtml().then(html=>{
   const encoded=/<meta name="heroes-preview-data" content="([^"]*)">/.exec(html)?.[1];
   if(encoded===undefined)throw Error('preview location missing');
   const current=decodeURIComponent(encoded);
   if(alive&&request===sequence)report(current);
  }).catch(()=>{if(alive&&request===sequence)report('確認できません。アプリを開き直してください。');});
 };
 events.addEventListener('heroes-locked',refresh);
 return ()=>{alive=false;sequence++;events.removeEventListener('heroes-locked',refresh);};
}
