import {useEffect,useState,type ReactNode} from 'react';
import {trackPreviewLocation} from '../lib/edition.ts';

/** Outside LocalLogin so the edition and actual location remain visible before sign-in. */
export function EditionFrame({dataDir,children}:{dataDir?:string;children:ReactNode}) {
  const [currentPath,setCurrentPath]=useState(dataDir);
  useEffect(()=>{
    if(dataDir===undefined)return;
    return trackPreviewLocation(true,window,async()=>{
      const token=document.querySelector<HTMLMetaElement>('meta[name="t3p-token"]')?.content??'';
      const response=await fetch('/',{cache:'no-store',headers:{'x-t3p-token':token}});
      if(!response.ok)throw Error('preview location unavailable');
      return response.text();
    },setCurrentPath);
  },[dataDir]);
  if(dataDir===undefined)return <>{children}</>;
  return <div className="edition-frame"><aside className="edition-banner" aria-label="確認版の保存先"><strong>確認版（試験用データ）</strong><span>データの場所：{currentPath}</span></aside>{children}</div>;
}
