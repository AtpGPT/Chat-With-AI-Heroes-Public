import {useEffect,useRef} from 'react';
const pending=new Set<symbol>();
export function allowNavigation(){return pending.size===0||window.confirm('保存していない変更があります。保存せずに移動しますか？');}
export function useUnsavedChanges(dirty:boolean){
 const id=useRef(Symbol());
 useEffect(()=>{if(dirty)pending.add(id.current);else pending.delete(id.current);return()=>{pending.delete(id.current);};},[dirty]);
 useEffect(()=>{if(!dirty)return;const before=(e:BeforeUnloadEvent)=>{e.preventDefault();e.returnValue='';};const link=(e:MouseEvent)=>{const a=(e.target as Element)?.closest?.('a[href]');if(a&&!allowNavigation()){e.preventDefault();e.stopPropagation();}};window.addEventListener('beforeunload',before);document.addEventListener('click',link,true);return()=>{window.removeEventListener('beforeunload',before);document.removeEventListener('click',link,true);};},[dirty]);
}
