import type {CallInput} from '../server/providers/contracts.ts';
import {SECTION_FIXTURE} from './v405-fixtures.ts';
export function stage(prompt:string):string {
 if(prompt.includes('この依頼でやること：実装AI向け指示書を書く'))return 'instruction-write';
 if(prompt.includes('この依頼でやること：指示書を1回だけレビューする'))return 'instruction-review';
 if(prompt.includes('# 交互レビュー：初稿の作成'))return 'review-author';
 if(prompt.includes('# 交互レビュー：'))return 'review-reviewer';
 if(prompt.includes('この回でやること（独立意見）'))return 'round0';
 if(prompt.includes('この回でやること（採否）'))return 'round1';
 if(prompt.includes('この回でやること（直し）'))return 'round2';
 return 'single';
}
export function fixtureReply(input:Pick<CallInput,'prompt'|'vendor'>):string {
 const s=stage(input.prompt);let value:unknown;
 if(s==='instruction-write')value={message:'手順',sections:SECTION_FIXTURE};
 else if(s==='instruction-review')value={message:'確認',verdict:'ok',issues:[],corrected_sections:null};
 else if(s==='review-author')value={draft:'## 計画\n小さく実装して試験する。',responses:[],questions:[]};
 else if(s==='review-reviewer')value={summary:'確認',requirements:[{item:'計画を書く',status:'verified',note:'本文にある'}],checks:[],issues:[],questions:[]};
 else if(s==='round0')value={message:'最初に小さく試す。',points:[{claim:'小さく試す',reason:'結果を確認できる'}]};
 else if(s==='round1')value={message:'採用する。',judgements:[{point:input.vendor==='gpt'?'C1':'G1',verdict:'adopt',reason:'検証しやすい'}]};
 else if(s==='round2')return '小さく試して結果を確認する。\n## 自分が主導なら\n一つだけ実装して試験する。';
 else value={message:'確認しました。',questions_for_user:[],clarification:null};
 return JSON.stringify(value);
}
