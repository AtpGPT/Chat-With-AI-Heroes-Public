import assert from 'node:assert/strict';
import { join } from 'node:path';
import { createApp } from '../server/app.ts';
import type { ApiProvider } from '../shared/types.ts';
import type { CallInput } from '../server/providers/contracts.ts';
import { tempDir } from './helpers.ts';

export const LONG_TEXT = '本文 { "引用": "値" }\n次の行をそのまま残す。'.repeat(180);
export const SECTION_FIXTURE = { purpose:'図書室の貸出記録を一元化する', scope:'台帳と返却記録を実装する', untouchable:'既存の原資料には変更を加えない', acceptance:['貸出と返却の記録が保存される'], check_commands:['npm test'], test_first:'失敗する保存試験を先に書いて実装する', stop_conditions:'想定外のデータ移行が必要なら利用者に聞く' };
export type ScenarioCall = { stage:string; input:Pick<CallInput,'vendor'|'system'|'prompt'|'cli'|'outputSchema'>; reply:string };

export async function structuredScenario(provider:ApiProvider, model=provider==='openai'?'gpt-6-luna':'claude-haiku-5-5'):Promise<ScenarioCall[]> {
  const dir=tempDir('v405-contract-');
  const calls:ScenarioCall[]=[];
  const app=createApp({dataDir:join(dir.path,'data'),callAi:async(input)=>{
    let stage:string, value:unknown;
    if(input.prompt.includes('この依頼でやること：実装AI向け指示書を書く')) {stage='instruction-write';value={message:'作成しました',sections:SECTION_FIXTURE};}
    else if(input.prompt.includes('この依頼でやること：指示書を1回だけレビューする')) {stage='instruction-review';value={message:'確認しました',verdict:'ok',issues:[],corrected_sections:null};}
    else if(input.prompt.includes('# 交互レビュー：初稿の作成')) {stage='review-author';value={draft:LONG_TEXT,responses:[],questions:[]};}
    else if(input.prompt.includes('# 交互レビュー：')) {stage='review-reviewer';value={summary:'確認した',requirements:[{item:'台帳の計画を書く',status:'verified',note:'本文にある'}],checks:[],issues:[],questions:[]};}
    else if(input.prompt.includes('この回でやること（独立意見）')) {stage='round0';value={message:LONG_TEXT,points:[{claim:'台帳を1つにする',reason:'記録漏れを減らす',stars:5}]};}
    else if(input.prompt.includes('この回でやること（採否）')) {stage='round1';value={message:LONG_TEXT,judgements:[{point:input.vendor==='gpt'?'C1':'G1',verdict:'adopt',reason:'同じ方式がよい',same:null}]};}
    else if(input.prompt.includes('この回でやること（直し）')) {stage='round2';value=LONG_TEXT+'\n## 自分が主導なら\n台帳を作る。';}
    else {stage='single';value={message:LONG_TEXT,questions_for_user:[],clarification:null};}
    const reply=typeof value==='string'?value:JSON.stringify(value);
    calls.push({stage,input:{vendor:input.vendor,system:input.system,prompt:input.prompt,cli:structuredClone(input.cli),...(input.outputSchema?{outputSchema:structuredClone(input.outputSchema)}:{})},reply});
    return {ok:true,text:reply,usage:{input:3,output:2},model:input.cli.model,durationMs:1};
  }});
  try {
    app.settings.update({cli:{gpt:{enabled:true,provider,model},claude:{enabled:true,provider,model}}});
    const single=app.store.createConversation('single fixture');
    const s=app.engine.submit(single.id,{text:'@API_2 本文を保存してください',mode:'single',useKnowledge:false});
    await app.engine.idle(s.id);assert.equal(app.store.getTurn(s.id)?.status,'done');
    const council=app.store.createConversation('council fixture');
    const c=app.engine.submit(council.id,{text:'台帳の計画を短く相談する',mode:'council',deep:true,useKnowledge:false});
    await app.engine.idle(c.id);assert.equal(app.store.getTurn(c.id)?.status,'done');
    const review=app.store.createConversation('review fixture');
    app.engine.setLead(review.id,'claude');
    const r=app.engine.submit(review.id,{text:'台帳の計画を書く',mode:'review',useKnowledge:false});
    await app.engine.idle(r.id);assert.equal(app.store.getTurn(r.id)?.status,'done');
    const i=app.engine.createInstruction(council.id);
    await app.engine.idle(i.id);assert.equal(app.store.getTurn(i.id)?.status,'done');
    return calls;
  } finally {await app.close();dir.cleanup();}
}

/** Only generated timestamps/UUIDs vary in the original instruction's exported basis. */
export function stableContract(calls:ScenarioCall[]) {
  return calls.map(c=>({stage:c.stage,...c.input,system:c.input.system,prompt:c.input.prompt.replace(/\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d+)?(?:Z|[+-]\d\d:\d\d)/g,'<generated-time>').replace(/作成：\d{4}-\d\d-\d\d \d\d:\d\d(?=（このアプリが会話の記録から作りました)/g,'作成：<generated-time>').replace(/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/gi,'<generated-id>')}));
}
