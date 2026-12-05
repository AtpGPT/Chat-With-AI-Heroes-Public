/**
 * SPEC v3.1 B4・B5・D31-07：1ターン目（主導なし）の回の型と、採否を数える集計。コードが数え、AIの答えで流れは変えない。
 * 実行時の依存はなく、サーバーと画面の両方から使う。
 */
import type { Vendor } from "./types.ts";

export type Verdict = "adopt" | "conditional" | "reject";
export const VERDICT_LABELS: Record<Verdict, string> = { adopt: "採用", conditional: "条件つき採用", reject: "不採用" };

/** 論点。id はアプリが付ける（GPT は G1…、Claude は C1…）。 */
export type Point = { id: string; claim: string; reason: string; stars?: number };
export type Judgement = { point: string; verdict: Verdict; reason: string; same?: string };

export type Round0 = { points: Point[]; message: string };
/** dropped: judgements left out because the verdict could not be read (e.g. 「採用」 or the template's placeholder). */
export type Round1 = { judgements: Judgement[]; message: string; dropped?: number };
export type FinalPick = { point: string; stars: number };
export type Round2 = { final: FinalPick[] };

/** 形式どおりに読めた回答は data、読めなかった回答は本文だけ（止めない）。 */
export type Parsed<T> = { ok: true; data: T; text: string } | { ok: false; text: string };

/** 第0回（独立の答え）・第1回（採否）・第2回（直し、深くのときだけ）。 */
export type RoundNo = 0 | 1 | 2;

export const POINT_PREFIX: Record<"gpt" | "claude", string> = { gpt: "G", claude: "C" };

/** 回の順番（SPEC v3.1 D31-04）。標準は第0回→第1回（AI 4回）、深くは第2回の直しまで（AI 6回）。 */
export function councilRounds(deep: boolean): RoundNo[] {
  return deep ? [0, 1, 2] : [0, 1];
}

/**
 * One counted point. The display groups (D31-07): recommended = 両方が賛成, partial = 条件つき, rejected = 意見が割れた,
 * unjudged = 判定なし・読めなかった. (The names are the 3.0.x ones, so old results keep the same shape.)
 */
export type TallyItem = { id: string; text: string; reason: string; by: Vendor; judgedBy: Vendor | null; note: string; stars?: number; same?: string; /** 3.0.x only. */ sameAs?: string[]; /** 3.0.1 only. */ conditional?: boolean };
export type Tally = {
  /** Both round 0 and round 1 finished (a round stopped by a CLI error leaves no table; the answers are shown instead). */
  tableOk: boolean;
  recommended: TallyItem[];
  partial: TallyItem[];
  rejected: TallyItem[];
  unjudged: TallyItem[];
  /** Per judging AI: judgements that pointed at a real point of the partner (counted) and those that did not. */
  readable?: Partial<Record<Vendor, number>>;
  unreadable?: Partial<Record<Vendor, number>>;
  /** 3.1: AIs whose round-0 point list could not be read (nothing of theirs is counted; their answers are shown). */
  noPoints?: Vendor[];
};

/**
 * 採否を数える（SPEC v3.1 D31-07）。まとめ役のAIは置かず、アプリが数える。相手の論点の ID と一致した判定だけを数え、
 * 本文から推測して当てない。読めなかった判定は件数だけ出す。
 */
export function tally(input: Array<{ vendor: Vendor; round0: Parsed<Round0> | null; round1: Parsed<Round1> | null }>): Tally {
  const empty: Tally = { tableOk: false, recommended: [], partial: [], rejected: [], unjudged: [] };
  if (input.length !== 2) return empty;
  if (input.some((side) => !side.round0 || !side.round1)) return empty;
  const points = new Map<string, { point: Point; by: Vendor }>();
  const out: Tally = { tableOk: true, recommended: [], partial: [], rejected: [], unjudged: [], readable: {}, unreadable: {}, noPoints: [] };
  for (const side of input) {
    if (side.round0!.ok) for (const p of side.round0!.data.points) points.set(p.id, { point: p, by: side.vendor });
    else out.noPoints!.push(side.vendor);
  }
  const judgementOf = new Map<string, { j: Judgement; by: Vendor }>();
  for (const side of input) {
    const partnerPoints = [...points.values()].filter((p) => p.by !== side.vendor).length;
    out.readable![side.vendor] = 0;
    // The partner's point list could not be read: this side had no IDs to judge, so nothing of it is counted or blamed.
    if (out.noPoints!.some((v) => v !== side.vendor)) { out.unreadable![side.vendor] = 0; continue; }
    if (!side.round1!.ok) {
      // The whole answer could not be read: every point of the partner is a verdict that could not be counted.
      out.unreadable![side.vendor] = partnerPoints;
      continue;
    }
    out.unreadable![side.vendor] = side.round1!.data.dropped ?? 0;
    for (const j of side.round1!.data.judgements) {
      const target = points.get(j.point);
      // Only an exact ID of a real point of the partner is counted; anything else is unreadable (never guessed from text).
      if (!target || target.by === side.vendor) { out.unreadable![side.vendor]!++; continue; }
      // A second verdict for the same point is not counted (the first one is); it is reported as not counted.
      if (judgementOf.has(j.point)) { out.unreadable![side.vendor]!++; continue; }
      out.readable![side.vendor]!++;
      judgementOf.set(j.point, { j, by: side.vendor });
    }
  }
  for (const [id, { point, by }] of points) {
    const judged = judgementOf.get(id);
    const item: TallyItem = { id, text: point.claim, reason: point.reason, by, judgedBy: judged?.by ?? null, note: judged?.j.reason ?? "", ...(point.stars === undefined ? {} : { stars: point.stars }) };
    const same = judged?.j.same;
    if (same && judged.j.verdict !== "reject" && points.get(same)?.by === judged.by) item.same = same;
    if (judged?.j.verdict === "adopt") out.recommended.push(item);
    else if (judged?.j.verdict === "conditional") out.partial.push(item);
    else if (judged?.j.verdict === "reject") out.rejected.push(item);
    else out.unjudged.push(item);
  }
  return out;
}

export type CouncilTier = 1 | 2 | 3;
export type RankedCouncilItem = TallyItem & { tier: CouncilTier; verdict: Verdict | null; sameCandidates?: RankedCouncilItem[]; bothProposed?: boolean };
export type CouncilRanking = {
  tiers: Record<CouncilTier, RankedCouncilItem[]>;
  hasStars: boolean;
  conclusion: { tier: CouncilTier; agreed: boolean; items: RankedCouncilItem[]; tied: boolean; moreTied: number } | null;
  recommendations: Record<Vendor, RankedCouncilItem[]>;
};

const validStars = (stars: unknown): number | undefined => typeof stars === "number" && Number.isInteger(stars) && stars >= 1 && stars <= 5 ? stars : undefined;
const candidateNumber = (id: string): number => Number(/^[GC](\d+)$/.exec(id)?.[1] ?? Number.MAX_SAFE_INTEGER);
const compareCandidates = (a: TallyItem, b: TallyItem): number =>
  (validStars(b.stars) ?? -1) - (validStars(a.stars) ?? -1) || candidateNumber(a.id) - candidateNumber(b.id) || (a.by === b.by ? 0 : a.by === "gpt" ? -1 : 1);

/** Display-only ranking. Never persisted, and callers keep formatVersion !== 2 on its legacy path. */
export function rankCouncil(t: Tally): CouncilRanking {
  const ranked = (items: TallyItem[], tier: CouncilTier, verdict: Verdict | null): RankedCouncilItem[] => items.map(item => {
    const { stars, ...rest } = item;
    const value = validStars(stars);
    return { ...rest, ...(value === undefined ? {} : { stars: value }), tier, verdict };
  });
  const tiers: CouncilRanking["tiers"] = {
    1: ranked(t.recommended, 1, "adopt").sort(compareCandidates),
    2: ranked(t.partial, 2, "conditional").sort(compareCandidates),
    3: [...ranked(t.rejected, 3, "reject"), ...ranked(t.unjudged, 3, null)].sort(compareCandidates),
  };
  const candidates = [...tiers[1], ...tiers[2], ...tiers[3]];
  const byId = new Map(candidates.map(item => [item.id, item]));
  const parents = new Map(candidates.map(item => [item.id, item.id]));
  const root = (id: string): string => { let next = id; while (parents.get(next) !== next) next = parents.get(next)!; return next; };
  for (const item of candidates) {
    const target = item.same ? byId.get(item.same) : undefined;
    if (item.verdict !== "reject" && target && target.by !== item.by) parents.set(root(item.id), root(target.id));
  }
  const groups = new Map<string, RankedCouncilItem[]>();
  for (const item of candidates) { const key = root(item.id); const group = groups.get(key) ?? []; group.push(item); groups.set(key, group); }
  const representativeOf = new Map<string, RankedCouncilItem>();
  for (const group of groups.values()) {
    group.sort((a, b) => a.tier - b.tier || compareCandidates(a, b));
    const first = group[0]!;
    const representative = group.length > 1 ? { ...first, sameCandidates: group.slice(1), bothProposed: new Set(group.map(item => item.by)).size === 2 } : first;
    for (const item of group) representativeOf.set(item.id, representative);
  }
  for (const tier of [1, 2, 3] as const) tiers[tier] = [...new Set(representativeOf.values())].filter(item => item.tier === tier).sort(compareCandidates);
  const all = [...tiers[1], ...tiers[2], ...tiers[3]];
  const hasStars = all.some(item => item.stars !== undefined);
  const result: CouncilRanking = { tiers, hasStars, conclusion: null, recommendations: { gpt: [], claude: [] } };
  if (!t.tableOk || !hasStars || !all.length) return result;
  const tier = ([1, 2, 3] as const).find(tier => tiers[tier].length)!;
  const first = tiers[tier][0]!;
  const tied = tiers[tier].filter(item => item.stars === first.stars);
  result.conclusion = { tier, agreed: tier === 1, items: tied.slice(0, 2), tied: tied.length > 1, moreTied: Math.max(0, tied.length - 2) };
  for (const vendor of ["gpt", "claude"] as const) result.recommendations[vendor] = [...new Set(candidates.filter(item => item.by === vendor).sort(compareCandidates).map(item => representativeOf.get(item.id)!))].slice(0, 3);
  return result;
}

/**
 * 1ターン目の結果（turn.result と council_result の発言の data）。formatVersion 2 が 3.1.0。
 * 1 は 3.0.x の記録で、外した機能（軽い・重い、案、主導の方針、AIの質問）の項目を含むことがある。画面では読むだけ。
 */
export type CouncilResult = {
  kind: "council";
  formatVersion: 1 | 2;
  /** 深く（第2回の直しまで）。 */
  deep: boolean;
  rounds: number[];
  roundsDone: number[];
  /** 止まった回（CLIのエラー・停止）。最後まで進んだときは null。 */
  failedRound: number | null;
  tally: Tally;
  /** Each AI's answer text carried into the next turn: round 0, and round 2 (直し) when it ran. */
  lastAnswers?: Partial<Record<Vendor, Array<{ round: number; text: string }>>>;
  /** 4.1.4 deep only. Missing vendor means that side's final JSON could not be read. */
  finalPicks?: Partial<Record<Vendor, FinalPick[]>>;
  /** 3.0.x only: one AI answered alone. */
  single?: Vendor | null;
  singleAnswer?: string | null;
};

const VENDOR_NAMES: Record<Vendor, string> = { gpt: "API_1", claude: "API_2" } as Record<Vendor, string>;

export const COUNCIL_TIER_LABELS: Record<CouncilTier, string> = {
  1: "Tier1　両方が賛成（相手が採用）",
  2: "Tier2　条件つき（相手が条件つきで採用）",
  3: "Tier3　片方だけが推奨（相手が不採用・判定なし）",
};
const DISPLAY_NAMES: Record<Vendor, string> = { gpt: "APIキー1", claude: "APIキー2" };
export type CouncilFinalRanking = {
  recommendations: Record<Vendor, Array<{ item: RankedCouncilItem; point: string; stars: number }>>;
  readable: Record<Vendor, boolean>;
  agreed: Array<{ item: RankedCouncilItem; stars: Record<Vendor, number> }>;
};

/** Optional final selection is derived by bundle; old deep and standard results remain unchanged. */
export function rankCouncilFinal(result: CouncilResult, ranking = rankCouncil(result.tally)): CouncilFinalRanking | null {
  if (result.formatVersion !== 2 || !result.deep || !result.finalPicks || !result.tally.tableOk) return null;
  const f: CouncilFinalRanking = { recommendations: { gpt: [], claude: [] }, readable: { gpt: false, claude: false }, agreed: [] };
  const byId = new Map<string, RankedCouncilItem>();
  for (const item of [...ranking.tiers[1], ...ranking.tiers[2], ...ranking.tiers[3]]) for (const member of [item, ...(item.sameCandidates ?? [])]) byId.set(member.id, item);
  for (const vendor of ["gpt", "claude"] as const) {
    const picks = result.finalPicks[vendor];
    f.readable[vendor] = Array.isArray(picks);
    const seen = new Set<string>();
    for (const pick of Array.isArray(picks) ? picks : []) {
      const item = byId.get(pick.point); const stars = validStars(pick.stars);
      if (!item || stars === undefined || seen.has(item.id)) continue;
      seen.add(item.id); f.recommendations[vendor].push({ item, point: pick.point, stars });
      if (f.recommendations[vendor].length === 3) break;
    }
  }
  for (const pick of f.recommendations.gpt) {
    const peer = f.recommendations.claude.find(other => other.item.id === pick.item.id);
    if (peer) f.agreed.push({ item: pick.item, stars: { gpt: pick.stars, claude: peer.stars } });
  }
  f.agreed.sort((a, b) => a.item.tier - b.item.tier || (b.stars.gpt + b.stars.claude) - (a.stars.gpt + a.stars.claude) || compareCandidates(a.item, b.item));
  f.agreed = f.agreed.slice(0, 3);
  return f;
}
/** 4.1.5 作業2：おすすめ度の5段階の表示（★と☆）。 */
export const councilStarBar = (stars: number): string => "★".repeat(stars) + "☆".repeat(5 - stars);
export const councilScoreText = (score: number | null): string => score === null ? "おすすめ度 なし" : `おすすめ度 ${councilStarBar(score)}`;
/** Rounded half up to 1–5 in integers (no floating point: floor(sum / n + 1/2)). */
const roundedAverage = (values: number[]): number | null => values.length ? Math.min(5, Math.max(1, Math.floor((2 * values.reduce((a, b) => a + b, 0) + values.length) / (2 * values.length)))) : null;
/**
 * 4.1.5 作業2：束のおすすめ度。深くの最終評価がその束に付いていればその平均（片方だけならその値）、なければ束の中の
 * 候補の自己評価（第0回）の平均。表示のときだけ計算し、保存しない。
 */
export function councilScore(item: RankedCouncilItem, final: CouncilFinalRanking | null): number | null {
  const finals = final ? (["gpt", "claude"] as const).flatMap(v => final.recommendations[v].filter(pick => pick.item.id === item.id).map(pick => pick.stars)) : [];
  if (finals.length) return roundedAverage(finals);
  return roundedAverage([item, ...(item.sameCandidates ?? [])].map(member => validStars(member.stars)).filter((s): s is number => s !== undefined));
}
export const councilConclusionTitle = (conclusion: NonNullable<CouncilRanking["conclusion"]>): string => conclusion.agreed ? "暫定の結論" : "合意していない暫定の結論";
/** 4.1.5: who gave which round-0 rating, in ★ (shown inside 議論の内容). */
export const councilStarsText = (item: TallyItem, names = DISPLAY_NAMES): string => validStars(item.stars) === undefined ? "評価なし" : `${names[item.by]}の評価 ${councilStarBar(item.stars!)}`;
export function councilItemNote(item: RankedCouncilItem, names = DISPLAY_NAMES): string {
  if (item.verdict === null) return "相手の採否がありません（否定ではありません）";
  const label = item.verdict === "adopt" ? "根拠" : item.verdict === "conditional" ? "条件" : "不採用の理由";
  return `${label}（${item.judgedBy ? names[item.judgedBy] : "相手"}）：${item.note || "記載なし"}`;
}

export function councilSameText(item: RankedCouncilItem, names = DISPLAY_NAMES): string[] {
  return (item.sameCandidates ?? []).map(other => `同じ案：${other.id}（${names[other.by]}の候補・Tier${other.tier}・${councilStarsText(other, names)}）\n  ${other.text}${other.reason ? `｜候補の理由：${other.reason}` : ""}\n  ${councilItemNote(other, names)}`);
}

export type CouncilMark = "両方が賛成" | "条件つき" | "片方だけ（相手が不採用）" | "片方だけ（判定なし）";
/** 4.1.5: the short mark of a candidate outside the final conclusion (the word Tier is not used there). */
export const councilMark = (item: RankedCouncilItem): CouncilMark => item.tier === 1 ? "両方が賛成" : item.tier === 2 ? "条件つき" : item.verdict === "reject" ? "片方だけ（相手が不採用）" : "片方だけ（判定なし）";
export type CouncilViewItem = { item: RankedCouncilItem; score: number | null; mark: CouncilMark };
export type CouncilView = {
  ranking: CouncilRanking;
  final: CouncilFinalRanking | null;
  /** final = both AIs' common final pick (deep); provisional = the 4.1.3 provisional conclusion. */
  conclusion: { source: "final" | "provisional"; agreed: boolean; tied: boolean; moreTied: number; items: CouncilViewItem[]; firstChoiceTier?:CouncilTier } | null;
  /** Every other bundle: Tier, then score (none last), then the existing order. Empty without a final conclusion. */
  others: CouncilViewItem[];
  /** The last finished round (for 議論の内容（第0回〜第N回）). */
  lastRound: number;
};
export const councilAgreementLabel = (conclusion: { agreed: boolean;firstChoiceTier?:CouncilTier }): string => conclusion.agreed ? conclusion.firstChoiceTier===2?'両方が合意（条件つき）':conclusion.firstChoiceTier===3?'両方が合意（第1回では片方だけの案）':"両方が合意" : "合意なし";
export const COUNCIL_BOTH_PROPOSED = "相手も同じ案を出しています";
const peerVendor = (vendor: Vendor): Vendor => vendor === "gpt" ? "claude" : "gpt";
/** 理由 = the reason of the AI that proposed the candidate. */
export const councilReasonLine = (item: TallyItem, names = DISPLAY_NAMES): string => `理由：${item.reason || "記載なし"}（${names[item.by]}）`;
/** 根拠 = the partner's verdict and its reason. */
export function councilBasisLine(item: RankedCouncilItem, names = DISPLAY_NAMES): string {
  const body = item.verdict === null ? "判定なし（相手の採否がありません。否定ではありません）" : `${item.verdict === "adopt" ? "採用" : item.verdict === "conditional" ? "条件つき" : "不採用"}。${item.note || "記載なし"}`;
  return `根拠：${body}（${names[item.judgedBy ?? peerVendor(item.by)]}）`;
}

/**
 * 4.1.5 作業1：結果の欄の中身。計算の規則（rankCouncil・rankCouncilFinal）はそのまま使い、選び方と並べ方だけを決める。
 * 表示のときだけ計算し、保存しない。3.0.x と表を作れない記録は null。
 */
export function councilView(result: CouncilResult): CouncilView | null {
  if (result.formatVersion !== 2 || !result.tally.tableOk) return null;
  const ranking = rankCouncil(result.tally);
  const final = rankCouncilFinal(result, ranking);
  const wrap = (item: RankedCouncilItem): CouncilViewItem => ({ item, score: councilScore(item, final), mark: councilMark(item) });
  let conclusion: CouncilView["conclusion"] = null;
  const commonFirst=final?.readable.gpt&&final.readable.claude&&final.recommendations.gpt[0]&&final.recommendations.gpt[0].item.id===final.recommendations.claude[0]?.item.id?final.recommendations.gpt[0].item:null;
  if(commonFirst){
    conclusion={source:'final',agreed:true,tied:false,moreTied:0,items:[wrap(commonFirst)],firstChoiceTier:commonFirst.tier};
  } else if (final?.agreed.length) {
    const total = (pick: CouncilFinalRanking["agreed"][number]) => pick.stars.gpt + pick.stars.claude;
    const first = final.agreed[0]!;
    const tied = final.agreed.filter(pick => pick.item.tier === first.item.tier && total(pick) === total(first));
    conclusion = { source: "final", agreed: true, tied: tied.length > 1, moreTied: Math.max(0, tied.length - 2), items: tied.slice(0, 2).map(pick => wrap(pick.item)) };
  } else if (ranking.conclusion) {
    const c = ranking.conclusion;
    conclusion = { source: "provisional", agreed: c.agreed, tied: c.tied, moreTied: c.moreTied, items: c.items.map(wrap) };
  }
  const chosen = new Set(conclusion?.items.map(x => x.item.id) ?? []);
  const others = conclusion ? [...ranking.tiers[1], ...ranking.tiers[2], ...ranking.tiers[3]].filter(item => !chosen.has(item.id)).map(wrap)
    .sort((a, b) => a.item.tier - b.item.tier || (b.score ?? 0) - (a.score ?? 0) || compareCandidates(a.item, b.item)) : [];
  return { ranking, final, conclusion, others, lastRound: Math.max(0, ...result.roundsDone) };
}

export const councilDiscussionTitle = (view: Pick<CouncilView, "lastRound">): string => `議論の内容（${view.lastRound > 0 ? `第0回〜第${view.lastRound}回` : "第0回"}）`;
export const councilLegend = (names = DISPLAY_NAMES): string => `G＝${names.gpt}、C＝${names.claude}`;

/**
 * Text for copying, the export and next-turn history, in the screen's order: 最終結論 → 結論以外の候補 → 議論の内容.
 * History (summaryReferences) names the final conclusion by ID and keeps only the Tier lists (no recommendation lines).
 * Legacy records retain the previous copy text.
 */
export function councilResultText(result: CouncilResult, names = DISPLAY_NAMES, summaryReferences = false): string {
  const t = result.tally;
  if (result.formatVersion !== 2) {
    const decide = t.partial.length + t.rejected.length + t.unjudged.length;
    return ["# 両方が賛成した点", ...(t.recommended.length ? t.recommended.map(r => `- ${r.text}`) : ["- なし"]),
      "", "# あなたが決める点", ...t.partial.map(r => `- 条件つき：${r.text}${r.note ? `（条件：${r.note}）` : ""}`),
      ...t.rejected.map(r => `- 意見が割れた：${r.text}${r.note ? `（理由：${r.note}）` : ""}`), ...t.unjudged.map(r => `- 判定なし：${r.text}`), ...(decide ? [] : ["- なし"])].join("\n");
  }
  const view = councilView(result);
  if (!view) return "採否を数えられませんでした。各AIの答えをそのまま示します。";
  const { ranking, final, conclusion } = view;
  const lines: string[] = [];
  const items = (list: RankedCouncilItem[], badge = false) => list.map(item => `- ${item.text}（${names[item.by]}の候補 ${item.id}・${councilStarsText(item, names)}${badge ? `・Tier${item.tier}` : ""}${item.bothProposed ? "・両方が出した案" : ""}）\n  ${councilItemNote(item, names)}${councilSameText(item, names).map(text => `\n  ${text}`).join("")}`);
  // Nested items, so a Markdown viewer keeps 理由・根拠 on their own lines.
  const described = (x: CouncilViewItem, head: string) => [head, `  - ${councilReasonLine(x.item, names)}`, `  - ${councilBasisLine(x.item, names)}`, ...(x.item.bothProposed ? [`  - ${COUNCIL_BOTH_PROPOSED}`] : [])];
  if (conclusion) {
    lines.push(`# 最終結論（${councilAgreementLabel(conclusion)}${conclusion.tied ? "・同率" : ""}）`);
    for (const x of conclusion.items) lines.push(...(summaryReferences ? [`- ${x.item.id}（${names[x.item.by]}の候補・Tier${x.item.tier}・${councilScoreText(x.score)}）`] : described(x, `- ${x.item.text}　${councilScoreText(x.score)}`)));
    if (conclusion.moreTied) lines.push(...(summaryReferences ? [] : [""]), `ほかに同率 ${conclusion.moreTied}件`);
    if (!summaryReferences) {
      lines.push("");
      lines.push(`# 結論以外の候補（${view.others.length}件）`);
      for (const x of view.others) lines.push(...described(x, `- ${x.item.text}　${x.score === null ? councilScoreText(null) : councilStarBar(x.score)}　［${x.mark}］`));
      if (!view.others.length) lines.push("- なし");
      lines.push("");
    }
  }
  const sub = summaryReferences ? "#" : "##";
  if (!summaryReferences) {
    lines.push(`# ${councilDiscussionTitle(view)}`, councilLegend(names));
    if (final) {
      if (!final.agreed.length && final.readable.gpt && final.readable.claude) lines.push("両方が最終に選んだ候補はありません");
      for (const vendor of ["gpt", "claude"] as const) {
        if (!final.readable[vendor]) { lines.push(`${names[vendor]}：最終のおすすめを読めませんでした`); continue; }
        lines.push(`## ${names[vendor]}の最終のおすすめ`);
        for (const pick of final.recommendations[vendor]) lines.push(...items([pick.item], true), `  ${names[vendor]}の最終評価 ${councilStarBar(pick.stars)}（選択ID：${pick.point}）`);
        if (!final.recommendations[vendor].length) lines.push("- なし");
      }
    }
  }
  for (const tier of [1, 2, 3] as const) lines.push("", `${sub} ${COUNCIL_TIER_LABELS[tier]}（${ranking.tiers[tier].length}件）`, ...(ranking.tiers[tier].length ? items(ranking.tiers[tier]) : ["- なし"]));
  lines.push(...councilAnswerView(t, ["gpt", "claude"], names).unreadableNotes);
  return lines.join("\n").trim();
}

/**
 * SPEC v3.1 B5: when nothing was agreed, or one AI's point list or judgements could not be read at all, the answers are
 * shown open, and what could not be counted is stated (a silent 「両方が賛成した論点はありません」 misleads).
 */
export function councilAnswerView(t: Tally, vendors: Vendor[], names = VENDOR_NAMES): { showAnswers: boolean; unreadableNotes: string[]; sideUnreadable?: true } {
  const notes: string[] = [];
  let sideUnreadable = false;
  for (const v of t.noPoints ?? []) { sideUnreadable = true; notes.push(`${names[v] ?? v}の論点の一覧は、決まった形で読めませんでした（数えていません。答えの本文を下に示します）。`); }
  for (const v of vendors) {
    const bad = t.unreadable?.[v] ?? 0;
    if (!bad) continue;
    if ((t.readable?.[v] ?? 0) === 0) { sideUnreadable = true; notes.push(`${names[v] ?? v}の採否は、決まった形で読めず1件も数えられませんでした（${bad}件）。`); }
    else notes.push(`${names[v] ?? v}の採否のうち${bad}件は、決まった形で読めず数えていません（相手の論点の番号でない・判定が読めない・同じ論点への2つ目の判定）。`);
  }
  return { showAnswers: t.recommended.length === 0 || sideUnreadable, unreadableNotes: notes, ...(sideUnreadable ? { sideUnreadable: true as const } : {}) };
}
