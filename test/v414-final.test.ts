import { test } from 'node:test';
import assert from 'node:assert/strict';
import { join } from 'node:path';
import * as rounds from '../server/council/rounds.ts';
import * as council from '../shared/council.ts';
import { createApp } from '../server/app.ts';
import { tempDir } from './helpers.ts';
import { councilHistoryText } from '../server/council/council-runner.ts';
import type { CouncilResult, Point, TallyItem } from '../shared/council.ts';

const points: Point[] = ['G1', 'G2', 'G3', 'C1', 'C2'].map(id => ({ id, claim: id, reason: '' }));
const parse = (raw: string) => { assert.equal(typeof (rounds as any).parseRound2, 'function'); return (rounds as any).parseRound2(raw, points); };
const raw = (final: unknown) => '直した本文\n## 自分が主導なら\n進めます。\n```json\n' + JSON.stringify({ final }) + '\n```';

test('4.1.4 final parser normalizes real IDs, keeps first duplicate and at most three valid recommendations', () => {
  const p = parse(raw([{ point: 'Ｇ１：案', stars: 5 }, { point: 'G1', stars: 1 }, { point: 'C99', stars: 5 }, { point: 'G2', stars: 4 }, { point: 'C1', stars: 3 }, { point: 'G3', stars: 2 }]));
  assert.equal(p.ok, true); assert.deepEqual(p.data.final, [{ point: 'G1', stars: 5 }, { point: 'G2', stars: 4 }, { point: 'C1', stars: 3 }]);
  assert.equal(p.text, '直した本文\n## 自分が主導なら\n進めます。');
});
for (const input of [raw([{ point: 'G99', stars: 5 }]), raw([{ point: 'G1', stars: 6 }]), '本文\n```json\n{"final":[}\n```', '本文のみ']) {
  test('4.1.4 unreadable final JSON falls back to prose: ' + input.slice(0, 22), () => {
    const p = parse(input); assert.equal(p.ok, false); assert.ok(p.text.includes('本文')); assert.doesNotMatch(p.text, /```json|"final"/);
  });
}
test('4.1.4 final parser uses the last JSON and does not silently reuse an earlier one when the last is broken', () => {
  const p = parse(raw([{ point: 'G1', stars: 5 }]) + '\n```json\n{"final":broken}\n```'); assert.equal(p.ok, false);
});
test('4.1.4 final control removal preserves prose with leading whitespace and hides an unfinished JSON fence', () => {
  assert.equal(parse('  \n' + raw([{ point: 'G1', stars: 5 }])).text, '直した本文\n## 自分が主導なら\n進めます。');
  const p = parse('本文\n```json\n{"final":['); assert.equal(p.ok, false); assert.equal(p.text, '本文');
});
test('4.1.4 an ordinary JSON deliverable remains visible when it is not final-selection control data', () => {
  const text = '直した本文\n```json\n{"config":{"enabled":true}}\n```';
  const p = parse(text); assert.equal(p.ok, false); assert.equal(p.text, text);
});
test('4.1.4 malformed bare final control is hidden and cannot reuse an earlier valid final object', () => {
  for (const text of ['本文\n{"final":broken}', '本文\n{"final":[{"point":"G1","stars":5}]}\n{"final":broken}']) {
    const p = parse(text); assert.equal(p.ok, false); assert.equal(p.text, '本文');
  }
});
test('4.1.4 malformed final control recognizes any top-level property position without matching nested or quoted keys', () => {
  const good = '本文\n{"final":[{"point":"G1","stars":5}]}\n';
  for (const broken of ['{"message":"最終","final":broken}', '```json\n{"message":"最終","final":broken}\n```', '{"message":"最終","\\u0066inal":broken}']) {
    const p = parse(good + broken); assert.equal(p.ok, false); assert.equal(p.text, '本文');
  }
  for (const ordinary of ['{"config":{"final":"draft"}}', '{"note":"example \\"final\\":broken","setting":true}']) {
    const p = parse('本文\n```json\n' + ordinary + '\n```'); assert.equal(p.ok, false); assert.equal(p.text, '本文\n```json\n' + ordinary + '\n```');
  }
});

const item = (id: string, same?: string): TallyItem => ({ id, by: id.startsWith('G') ? 'gpt' : 'claude', text: '案' + id, reason: '', judgedBy: id.startsWith('G') ? 'claude' : 'gpt', note: '根拠', stars: 5, ...(same ? { same } : {}) });
const result = (): CouncilResult => ({ kind: 'council', formatVersion: 2, deep: true, rounds: [0, 1, 2], roundsDone: [0, 1, 2], failedRound: null, tally: { tableOk: true, recommended: [item('G1', 'C1'), item('C1'), item('G2')], partial: [], rejected: [], unjudged: [] } });
const rank = (r: CouncilResult) => { assert.equal(typeof (council as any).rankCouncilFinal, 'function'); return (council as any).rankCouncilFinal(r); };
test('4.1.4 finals intersect by same bundle, display both final scores and precede provisional conclusions', () => {
  const r = result() as any; r.finalPicks = { gpt: [{ point: 'G1', stars: 4 }], claude: [{ point: 'C1', stars: 5 }] };
  const f = rank(r); assert.equal(f.agreed.length, 1); assert.equal(f.agreed[0].item.id, 'G1'); assert.deepEqual(f.agreed[0].stars, { gpt: 4, claude: 5 });
  const text = council.councilResultText(r); assert.match(text, /^# 最終結論（両方が合意）\n- 案G1　/); assert.match(text, /APIキー1の最終評価/); assert.match(text, /APIキー2の最終評価/);
});
test('4.1.4 nonoverlapping and one-sided finals state exactly what could be read', () => {
  const r = result() as any; r.finalPicks = { gpt: [{ point: 'G1', stars: 4 }], claude: [{ point: 'G2', stars: 5 }] };
  assert.equal(rank(r).agreed.length, 0); let text = council.councilResultText(r);
  assert.match(text, /両方が最終に選んだ候補はありません/); assert.match(text, /APIキー1の最終のおすすめ/); assert.match(text, /APIキー2の最終のおすすめ/); assert.match(text, /^# 最終結論（両方が合意・同率）/);
  delete r.finalPicks.claude; text = council.councilResultText(r); assert.match(text, /APIキー2：最終のおすすめを読めませんでした/); assert.match(text, /APIキー1の最終のおすすめ/);
});
test('4.1.4 final order uses tier then total final stars then candidate order and counts each bundle once', () => {
  const r = result() as any; r.tally.partial = [item('C2')];
  r.finalPicks = { gpt: [{ point: 'C2', stars: 5 }, { point: 'G1', stars: 2 }, { point: 'G2', stars: 5 }], claude: [{ point: 'C2', stars: 5 }, { point: 'C1', stars: 2 }, { point: 'G2', stars: 5 }] };
  assert.deepEqual(rank(r).agreed.map((x: any) => x.item.id), ['G2', 'G1', 'C2']);
});
test('4.1.4 standard and old deep results do not gain final sections', () => {
  const r = result() as any; assert.equal(rank(r), null); assert.doesNotMatch(council.councilResultText(r), /最終に選んだ|最終のおすすめ/);
  r.deep = false; r.finalPicks = { gpt: [{ point: 'G1', stars: 5 }] }; assert.equal(rank(r), null);
});
test('4.1.4 final selection references do not crowd candidates and rejection reasons out of next-turn history', () => {
  const r = result(); r.tally = { tableOk: true, recommended: [], partial: [], rejected: [], unjudged: [] };
  for (const prefix of ['G', 'C']) for (let i = 1; i <= 8; i++) {
    const x = item(prefix + i); x.text = `${prefix}${i}の答え` + '候'.repeat(342); x.note = `${prefix}${i}の採否理由` + '根'.repeat(90);
    (i <= 4 ? r.tally.recommended : i <= 6 ? r.tally.rejected : r.tally.unjudged).push(x);
  }
  r.lastAnswers = { gpt: [{ round: 0, text: 'G本文' + '文'.repeat(396) }], claude: [{ round: 0, text: 'C本文' + '文'.repeat(396) }] };
  r.finalPicks = { gpt: [{ point: 'G1', stars: 5 }, { point: 'C1', stars: 5 }, { point: 'G2', stars: 5 }], claude: [{ point: 'G1', stars: 5 }, { point: 'C1', stars: 5 }, { point: 'G2', stars: 5 }] };
  const text = councilHistoryText(r);
  for (const x of [...r.tally.recommended, ...r.tally.rejected, ...r.tally.unjudged]) assert.ok(text.includes(x.text), x.id);
  for (const x of r.tally.rejected) assert.ok(text.includes(x.note), x.id + ' reason');
  assert.match(text, /# 最終結論（両方が合意）\n- G1（API_1の候補・Tier1/);
});

test('4.1.4 deep runner persists final picks with six calls, no round2 schema and no JSON in messages or carried answers', async () => {
  const dir = tempDir('v414-final-'); let calls = 0;
  const app = createApp({ dataDir: join(dir.path, 'data'), callAi: async input => {
    calls++; const own = input.vendor === 'gpt' ? 'G1' : 'C1'; const peer = input.vendor === 'gpt' ? 'C1' : 'G1'; let text: string;
    if (input.prompt.includes('この回でやること（独立意見）')) text = JSON.stringify({ message: '最初の答え', points: [{ claim: '案', reason: '理由', stars: 5 }] });
    else if (input.prompt.includes('この回でやること（採否）')) text = JSON.stringify({ message: '採否', judgements: [{ point: peer, verdict: 'adopt', reason: '根拠', same: own }] });
    else { assert.equal(input.outputSchema, undefined); assert.match(input.prompt, /最大3件/); assert.match(input.prompt, /G1/); assert.match(input.prompt, /C1/); text = raw([{ point: own, stars: 5 }]); }
    return { ok: true, text, usage: { input: 2, output: 3 }, model: input.cli.model, durationMs: 1 };
  } });
  try {
    app.settings.update({ cli: { gpt: { enabled: true }, claude: { enabled: true } } }); const c = app.store.createConversation('深く'); const t = app.engine.submit(c.id, { text: '選ぶ', mode: 'council', deep: true, useKnowledge: false }); await app.engine.idle(t.id);
    assert.equal(calls, 6); const done = app.store.getTurn(t.id)!; assert.equal(done.status, 'done'); const r = done.result as any;
    assert.deepEqual(r.finalPicks, { gpt: [{ point: 'G1', stars: 5 }], claude: [{ point: 'C1', stars: 5 }] });
    for (const m of app.store.listMessages(c.id).filter(m => m.kind === 'council_round' && m.round === 2)) assert.doesNotMatch(m.body, /```json|"final"/);
    assert.doesNotMatch(JSON.stringify(r.lastAnswers), /```json|\\"final\\"/);
  } finally { await app.close(); dir.cleanup(); }
});
