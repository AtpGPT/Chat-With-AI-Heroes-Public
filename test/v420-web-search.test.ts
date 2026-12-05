import {test} from 'node:test';
import assert from 'node:assert/strict';
import {existsSync,readFileSync,writeFileSync} from 'node:fs';
import {join} from 'node:path';
import {defaultSettings,SettingsStore} from '../server/config.ts';
import {estimateCost} from '../shared/model-pricing.ts';
import {tempDir} from './helpers.ts';

const expected={enabled:false,rounds:{round0:true,round1:false,round2:false,single:false},maxUses:3,sourcesOpen:true};
async function web(){const url=new URL('../shared/web-search.ts',import.meta.url);assert.ok(existsSync(url),'Web検索の共通処理が必要');return import(url.href);}
test('v420 settings default to opt-in search and old settings acquire safe defaults',()=>{
 assert.deepEqual((defaultSettings() as any).webSearch,expected);
 const d=tempDir('v420-old-settings-');try{const old:any=defaultSettings();delete old.webSearch;writeFileSync(join(d.path,'settings.json'),JSON.stringify(old));assert.deepEqual((new SettingsStore(d.path).get() as any).webSearch,expected);}finally{d.cleanup();}
});
for(const patch of [{maxUses:0},{maxUses:11},{maxUses:1.5},{maxUses:'3'},{enabled:'true'},{rounds:{round0:1}},{sourcesOpen:null}])test('v420 invalid search setting is rejected without changing the file: '+JSON.stringify(patch),()=>{
 const d=tempDir('v420-invalid-');try{const s=new SettingsStore(d.path);s.update({});const before=readFileSync(s.file,'utf8');assert.throws(()=>s.update({webSearch:patch}));assert.equal(readFileSync(s.file,'utf8'),before);}finally{d.cleanup();}
});
test('v420 only exact verified provider/model pairs can search',async()=>{
 const w=await web();for(const [provider,model] of [['anthropic','claude-haiku-5-5'],['anthropic','claude-haiku-4-5-20251001'],['openai','gpt-6-luna'],['openai','gpt-5.4-mini'],['openai','gpt-5.4-mini-2026-03-17']])assert.equal(w.supportsWebSearch({provider,model}),true);
 for(const [provider,model] of [['anthropic','claude-haiku-5-5-new'],['openai','gpt-5.4-mini-2099-01-01'],['anthropic','gpt-6-luna'],['openai','claude-haiku-5-5']])assert.equal(w.supportsWebSearch({provider,model}),false);
});
test('v420 sources retain only safe URL/title, deduplicate, cap20 and truncate title',async()=>{
 const w=await web();const raw=[{url:'javascript:alert(1)',title:'bad'},{url:'https://example.com/a',title:'長'.repeat(250),encrypted_content:'SECRET',encrypted_index:'SECRET',cited_text:'SECRET'},{url:'https://example.com/a',title:'duplicate'},...Array.from({length:30},(_,i)=>({url:`http://example.com/${i}`,title:'資料'+i}))];
 const sources=w.sanitizeWebSources(raw);assert.equal(sources.length,20);assert.equal(sources[0].title.length,200);assert.deepEqual(Object.keys(sources[0]).sort(),['title','url']);assert.ok(!JSON.stringify(sources).includes('SECRET'));assert.ok(sources.every((x:any)=>/^https?:/.test(x.url)));
});
test('v420 fee ceilings count eligible calls and rounds for standard, deep and single',async()=>{
 const w=await web();const settings:any={...expected,enabled:true};const pair=[{provider:'anthropic',model:'claude-haiku-5-5'},{provider:'openai',model:'gpt-6-luna'}];
 assert.equal(w.webSearchEstimate(settings,'standard',pair).searchUSD,.06);assert.equal(w.webSearchEstimate({...settings,rounds:{round0:true,round1:true,round2:true,single:true}},'deep',pair).searchUSD,.18);
 assert.equal(w.webSearchEstimate(settings,'single',pair.slice(0,1)).calls,0);assert.equal(w.webSearchEstimate({...settings,rounds:{...settings.rounds,single:true},maxUses:2},'single',pair.slice(0,1)).searchUSD,.02);
 assert.equal(w.webSearchEstimate(settings,'standard',[pair[0],{provider:'openai',model:'unknown'}]).searchUSD,.03);assert.equal(w.webSearchEstimate({...settings,enabled:false},'standard',pair).calls,0);
});
test('v420 search fee is added to known token cost while old and unknown usages remain honest',()=>{
 assert.equal(estimateCost('gpt-5.4-mini',{input:100,output:20,webSearches:3}),.030165);assert.equal(estimateCost('gpt-5.4-mini',{input:100,output:20}),.000165);assert.equal(estimateCost('unknown',{input:1,output:1,webSearches:1}),null);assert.equal(estimateCost('gpt-5.4-mini',{input:1,output:1,webSearches:-1}),null);
});
test('v420 turn cost reports unknown calls instead of treating them as free',async()=>{
 const w=await web();const s=w.webSearchCostSummary([{model:'gpt-5.4-mini',usage:{input:100,output:20,webSearches:3}},{model:'unknown',usage:{input:1,output:1,webSearches:1}}]);assert.equal(s.webSearches,4);assert.equal(s.searchUSD,.04);assert.equal(s.unknownCalls,1);assert.equal(s.knownUSD,.030165);
});
