import { test } from 'node:test';
import assert from 'node:assert/strict';
import * as council from '../shared/council.ts';
import type { Tally, TallyItem } from '../shared/council.ts';

const item = (id: string, stars?: number): TallyItem => ({ id, text: `候補${id}`, reason: '本人の理由', by: id.startsWith('G') ? 'gpt' : 'claude', judgedBy: id.startsWith('G') ? 'claude' : 'gpt', note: '相手の理由', ...(stars === undefined ? {} : { stars }) });
const table = (patch: Partial<Tally> = {}): Tally => ({ tableOk: true, recommended: [], partial: [], rejected: [], unjudged: [], ...patch });
const rank = (t: Tally) => {
  assert.equal(typeof (council as any).rankCouncil, 'function', 'display-only ranking must be implemented');
  return (council as any).rankCouncil(t);
};
const ids = (list: TallyItem[]) => list.map(x => x.id);

test('4.1.3 tally copies self-assigned stars without changing the four verdict groups', () => {
  const r0 = (prefix: string) => ({ ok: true as const, text: '答え', data: { message: '答え', points: [1, 2, 3, 4].map(i => ({ id: `${prefix}${i}`, claim: `${prefix}${i}`, reason: '理由', stars: i })) } });
  const r1 = (prefix: string) => ({ ok: true as const, text: '採否', data: { message: '採否', judgements: [{ point: `${prefix}1`, verdict: 'adopt' as const, reason: '採用' }, { point: `${prefix}2`, verdict: 'conditional' as const, reason: '条件' }, { point: `${prefix}3`, verdict: 'reject' as const, reason: '不採用' }] } });
  const t = council.tally([{ vendor: 'gpt', round0: r0('G'), round1: r1('C') }, { vendor: 'claude', round0: r0('C'), round1: r1('G') }]);
  for (const [group, stars] of [[t.recommended, 1], [t.partial, 2], [t.rejected, 3], [t.unjudged, 4]] as const) assert.deepEqual(group.map(x => x.stars), [stars, stars]);
});

test('4.1.3 tier order uses stars, numeric candidate order, then G before C, with missing stars last', () => {
  const t = table({ recommended: [item('G10', 4), item('C2', 5), item('G2', 5), item('C1'), item('G1', 5), item('C10', 4)] });
  const before = JSON.stringify(t);
  const r = rank(t);
  assert.deepEqual(ids(r.tiers[1]), ['G1', 'G2', 'C2', 'G10', 'C10', 'C1']);
  assert.equal(JSON.stringify(t), before, 'ranking must not mutate saved arrays or items');
  assert.deepEqual(r.tiers[1].map((x: any) => x.tier), [1, 1, 1, 1, 1, 1]);
});

test('4.1.3 two highest-star candidates are shown as tied', () => {
  const r = rank(table({ recommended: [item('C1', 5), item('G1', 5), item('G2', 4)] }));
  assert.deepEqual(ids(r.conclusion.items), ['G1', 'C1']);
  assert.equal(r.conclusion.tied, true);
  assert.equal(r.conclusion.moreTied, 0);
  assert.equal(r.conclusion.agreed, true);
});

test('4.1.3 a three-way top tie shows two candidates and the remaining tie count', () => {
  const r = rank(table({ recommended: [item('G2', 5), item('C1', 5), item('G1', 5), item('C2', 4)] }));
  assert.deepEqual(ids(r.conclusion.items), ['G1', 'C1']);
  assert.equal(r.conclusion.moreTied, 1);
});

for (const tier of [2, 3] as const) test(`4.1.3 an empty higher tier falls back to Tier${tier} without claiming agreement`, () => {
  const r = rank(table(tier === 2 ? { partial: [item('G2', 3)], rejected: [item('C1', 5)] } : { rejected: [item('C1', 5)], unjudged: [item('G1', 4)] }));
  assert.equal(r.conclusion.tier, tier);
  assert.equal(r.conclusion.agreed, false);
  assert.deepEqual(ids(r.conclusion.items), [tier === 2 ? 'G2' : 'C1']);
});

test('4.1.3 Tier3 combines rejected and unjudged candidates but preserves their different verdicts', () => {
  const r = rank(table({ rejected: [item('G1'), item('C3', 5)], unjudged: [{ ...item('G2', 4), judgedBy: null, note: '' }] }));
  assert.deepEqual(ids(r.tiers[3]), ['C3', 'G2', 'G1']);
  assert.deepEqual(r.tiers[3].map((x: any) => x.verdict), ['reject', null, 'reject']);
});

test('4.1.3 each AI gets its own top3 by self-rating with the peer-derived Tier attached', () => {
  const r = rank(table({ recommended: [item('G1', 4), item('C2', 3)], partial: [item('G3', 3), item('C1', 5)], rejected: [item('G2', 5), item('C3', 4)], unjudged: [item('G4')] }));
  assert.deepEqual(ids(r.recommendations.gpt), ['G2', 'G1', 'G3']);
  assert.deepEqual(r.recommendations.gpt.map((x: any) => x.tier), [3, 1, 2]);
  assert.deepEqual(ids(r.recommendations.claude), ['C1', 'C3', 'C2']);
});

test('4.1.3 starless old records keep tiers but gain no conclusion or AI recommendations', () => {
  const r = rank(table({ recommended: [item('C2'), item('G1')] }));
  assert.deepEqual(ids(r.tiers[1]), ['G1', 'C2']);
  assert.equal(r.hasStars, false);
  assert.equal(r.conclusion, null);
  assert.deepEqual(r.recommendations, { gpt: [], claude: [] });
});

test('4.1.3 missing table or no candidates produces no conclusion or recommendations', () => {
  for (const t of [table(), table({ tableOk: false, recommended: [item('G1', 5)] })]) {
    const r = rank(t);
    assert.equal(r.conclusion, null);
    assert.deepEqual(r.recommendations, { gpt: [], claude: [] });
  }
});

test('4.1.3 tier priority remains decisive when only a lower tier has stars', () => {
  const r = rank(table({ recommended: [item('G1')], partial: [item('C1', 5)] }));
  assert.deepEqual(ids(r.conclusion.items), ['G1']);
  assert.equal(r.conclusion.tied, false);
});
