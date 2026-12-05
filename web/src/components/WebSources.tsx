import {useContext,useState} from 'react';
import type {Run,Turn} from '../../../shared/types.ts';
import {sanitizeWebSources,webSearchCostSummary} from '../../../shared/web-search.ts';
import {AppContext} from '../context.ts';
import {externalUrl} from '../../../shared/external-url.ts';

export function WebSources({enabled,sources}:{enabled?:boolean;sources?:unknown}){
 const app=useContext(AppContext),[open,setOpen]=useState(app?.state?.settings.webSearch?.sourcesOpen??true);
 if(!enabled)return null;
 const seen=new Set<string>();
 const entries=(Array.isArray(sources)?sources:[]).filter(s=>s&&typeof s.url==='string').flatMap(s=>{const safe=sanitizeWebSources([s])[0],url=(safe?.url??s.url).slice(0,4096);if(seen.has(url))return [];seen.add(url);return [{url,title:safe?.title??(typeof s.title==='string'?s.title:url).slice(0,200),safe:!!safe&&externalUrl(url)}];}).slice(0,20);
 return <div className="web-sources">
  <div className="web-source-links" aria-label="引用">{entries.map((s,i)=>s.safe?<a key={s.url} href={s.url} target="_blank" rel="noopener noreferrer">[{i+1}] {s.title}</a>:<span key={s.url}>{s.title}：{s.url}</span>)}</div>
  <details className="detail" open={open} onToggle={e=>setOpen(e.currentTarget.open)}><summary>出典（{entries.length}件）</summary>{entries.length?<ul>{entries.map(s=><li key={s.url}>{s.title}<br/>{s.safe?<a href={s.url} target="_blank" rel="noopener noreferrer">{s.url}</a>:<span>{s.url}</span>}</li>)}</ul>:<p className="muted-small">出典は返されませんでした。検索していない場合もあります。</p>}</details>
 </div>;
}
export function SearchCostLine({turn,runs}:{turn?:Turn;runs:Run[]}){
 if(!turn?.webSearch?.enabled||turn.status==='running')return null;
 const own=runs.filter(r=>r.turnId===turn.id),cost=webSearchCostSummary(own);
 const total=cost.unknownCalls&&cost.unknownCalls===own.length?'このターンの概算は不明':`このターンの概算${cost.unknownCalls?'（分かる分）':''} $${cost.knownUSD.toFixed(3)}`;
 return <p className="web-search-cost" role="status">Web検索 {cost.webSearches}回・{total}（うち検索料 ${cost.searchUSD.toFixed(2)}）{cost.unknownCalls>0&&<>。概算できない呼び出しがあります</>}</p>;
}
