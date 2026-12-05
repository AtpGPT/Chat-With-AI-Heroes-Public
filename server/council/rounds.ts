/**
 * SPEC v3.1 B4：1ターン目（主導なし）の各回の指示文と、回答の読み取り。
 * 決まった形で答えさせるのは第0回の論点の一覧と第1回の採否（アプリがIDを記入した枠）だけ（D31-03）。
 * 形式が崩れた回答は止めず、本文だけを返す（Parsed.ok=false）。第2回（直し）は本文を保ち、最後の最終選択JSONだけを読む。
 */
import type { Vendor } from "../../shared/types.ts";
import { POINT_PREFIX, VERDICT_LABELS, type Judgement, type Parsed, type Point, type Round0, type Round1, type Round2, type FinalPick } from "../../shared/council.ts";
import { head, vendorLabel } from "../util.ts";

const TEXT_MAX = 2000;
const LIST_MAX = 30;

const COMMON = [
  "結論を先に、簡潔で具体的な日本語で書きます。事実・推測・提案を区別し、根拠のない断定をしません。数字・出典・制度を作りません。",
  "相手のAIに迎合しません。自分の答えを基準に判断し、反対すべき点は根拠を示して反対します。",
  "利用者が決める選択（作る物の種類・題材・対象者・予算など）も、AIは推奨の順位を必ず付けて答えます。情報が足りないときは、置いた前提を書いたうえで仮の答えを出します。最終判断は利用者です。",
  "このアプリはWeb検索をしません。最新の情報が必要な依頼には、検索していないことと自分の知識の時点を1行書いたうえで答えます。",
  "この話し合いでは意見を書くだけです。ファイルを開く・変更する・外部へ送信する手段はなく、利用者が書いた内容だけを根拠にします。",
  "本文は利用者が読む文章です。答えの形式は、各回の指示の「答えの形式」に従います。",
];

export function councilSystemPrompt(self: Vendor, participants: Vendor[]): string {
  const peer = participants.find((v) => v !== self);
  return [
    `あなたは${vendorLabel(self)}です。利用者の依頼について${peer ? `、もう一方のAI（${vendorLabel(peer)}）と対等に意見を交わします。主導役はまだ決まっていません` : "、1人で答えます"}。`,
    ...COMMON,
  ].join("\n");
}

function json(fields: string, structured = false): string {
  if (structured) return ["", "# 答えの形式（JSON。形はアプリが指定しています）", "JSONだけを返します。message には利用者が読む本文の全文（Markdown）を入れ、要約で省略しません。コードフェンスやJSONの外の文章は付けません。", "項目の形：", fields].join("\n");
  return ["", "# 答えの形式", "本文はJSONの前に書きます。そのあと最後に、次の項目だけを持つJSONを ```json と ``` で囲んで1つだけ書きます（message には本文の要約を1〜2文）。JSONの外に別のJSONを書きません。", "```json", fields, "```"].join("\n");
}

/** 第0回（独立の答え）。相手の答えは見せない。 */
export function round0Prompt(input: { text: string; history: string; structured?: boolean }): string {
  return [
    input.history,
    "# 利用者の依頼",
    input.text,
    "",
    "# この回でやること（独立意見）",
    "もう一方のAIの答えは見ずに、自分の考えで答えてください。",
    "依頼への答えの候補を、推奨する順に書きます。依頼が数を指定していればその数（最大12個）、指定がなければ5〜8個です。12個を超える数を求められたときは、12個を候補にし、本文にそのことを書きます。",
    "各候補には、結論（候補そのものを1〜2文）、理由、⭐（自分の推奨度。1〜5の整数で、5が最も推奨）を付けます。",
    "注意書き・前置き・「まず確認する」「調べる」だけの項目は候補にしません。前提や注意は本文に書きます。",
    "アプリは候補に番号を付け、もう一方のAIが候補ごとに採否します。",
    "送信前に、依頼で指定された候補数（最大12個）と points の件数が一致し、すべての候補に stars があることを確認します。実現可能性などを理由に指定数を減らしません。",
    "「今」「流行」「最新」など現在の情報が必要な依頼では、message と本文の冒頭に、Web検索をしていないことと自分の知識の時点を1行で明記します。",
    "claim には候補の名前を短く（40字以内）書きます。番号や「最優先です」のような評価は入れず、理由は reason に書きます。",
    json(input.structured ? '{"message":"利用者が読む本文の全文","points":[{"claim":"結論（1〜2文）","reason":"理由","stars":5}]}' : '{"message":"利用者が読む本文の要約","points":[{"claim":"結論（1〜2文）","reason":"理由","stars":5}]}', input.structured),
  ].join("\n");
}

function pointsBlock(title: string, points: Point[] | null, fallback: string): string {
  if (!points) return `# ${title}（形式どおりに読めなかったため本文のまま）\n${head(fallback, 8000)}`;
  return `# ${title}\n${points.map((p) => `- ${p.id}：${p.claim}${p.reason ? `（理由：${p.reason}）` : ""}`).join("\n")}`;
}

const PEER_BODY_MAX = 6000;
const OWN_BODY_MAX = 3000;

/** 第1回（採否）。自分と相手の第0回（論点と本文）を渡し、相手の論点の ID を記入した枠を埋めさせる（SPEC v3.1 B4）。 */
export function round1Prompt(input: { text: string; self: Vendor; peer: Vendor; mine: Parsed<Round0>; theirs: Parsed<Round0>; structured?: boolean }): string {
  const peerPoints = input.theirs.ok ? input.theirs.data.points : null;
  const template = peerPoints
    ? input.structured
      ? ["# 答えの形式（JSON。形はアプリが指定しています）", "JSONだけを返します。message には採否の理由の本文全文を入れます。point は次のひな形のIDを書き換えず、行を足したり消したりせず、verdict と reason と same を埋めます。コードフェンスや外側の文章は付けません。", JSON.stringify({message:"採否の理由の本文全文",judgements:peerPoints.map(p=>({point:p.id,verdict:"adopt|conditional|reject",reason:"",same:null}))})].join("\n")
      : ["# 答えの形式", "本文（採否の理由）はJSONの前に書きます。そのあと最後に、次のひな形の verdict と reason と same だけを埋めたJSONを ```json と ``` で囲んで1つだけ書きます。point は書き換えません（IDのまま）。行を足したり消したりしません。", "```json", JSON.stringify({ message: "採否の理由の要約（1〜2文）", judgements: peerPoints.map((p) => ({ point: p.id, verdict: "adopt|conditional|reject", reason: "", same: null })) }), "```"].join("\n")
    : ["# 答えの形式", "相手の論点の一覧を形式どおりに読めなかったため、アプリは採否を数えません。相手の本文を読み、採否とその理由を文章で書きます。JSONは書きません。"].join("\n");
  return [
    "# 利用者の依頼",
    input.text,
    "",
    pointsBlock(`あなた（${vendorLabel(input.self)}）の論点`, input.mine.ok ? input.mine.data.points : null, input.mine.text),
    "",
    pointsBlock(`相手（${vendorLabel(input.peer)}）の論点`, peerPoints, input.theirs.text),
    "",
    ...(input.theirs.ok ? [`# 相手（${vendorLabel(input.peer)}）の答えの本文（論点の中身を確かめるため。採否は上の論点ごとに行う）`, head(input.theirs.text, PEER_BODY_MAX), ""] : []),
    ...(input.mine.ok ? [`# あなた（${vendorLabel(input.self)}）の答えの本文（参考）`, head(input.mine.text, OWN_BODY_MAX), ""] : []),
    "# この回でやること（採否）",
    "相手の答えに引っぱられず、自分の答えを基準にして、相手の論点を1つずつ判断します。",
    "verdict は adopt（採用）／conditional（条件つき採用）／reject（不採用）のどれか1つです。adopt には採用の理由を、conditional には条件を、reject には根拠を、reason に必ず書きます。",
    "相手の候補が、あなたの候補のどれかと実質同じ案なら、same にそのあなたの候補の ID（例：G2）を書きます。同じ案が無ければ null にします。名前が違っても中身が同じなら同じ案です。中身が違うものを同じにしません。",
    "",
    template,
  ].join("\n");
}

const PEER_ROUND0_MAX = 8000;

/**
 * 第2回（直し・深くのときだけ、SPEC v3.1 B4）。相手が自分の論点をどう判定したか（判定と理由）と、相手の第0回の本文を渡す。
 * 文章で答えを直させ、「自分が主導なら」と最終のおすすめを求める。アプリは最後のJSONだけを読む。
 */
export function round2Prompt(input: { text: string; self: Vendor; peer: Vendor; mine: Parsed<Round0>; peerRound1: Parsed<Round1>; theirs: Parsed<Round0> }): string {
  const myPoints = input.mine.ok ? input.mine.data.points : null;
  let verdicts: string;
  if (!input.peerRound1.ok) verdicts = `（相手の採否は形式どおりに読めなかったため、本文のまま渡します）\n${head(input.peerRound1.text, PEER_ROUND0_MAX)}`;
  else {
    const mine = new Map((myPoints ?? []).map((p) => [p.id, p]));
    // Only the first verdict for each point, as in the count.
    const judged = input.peerRound1.data.judgements.filter((j, i, all) => mine.has(j.point) && all.findIndex((x) => x.point === j.point) === i);
    const lines = judged.map((j: Judgement) => `- ${j.point}（${mine.get(j.point)!.claim}）：${VERDICT_LABELS[j.verdict]}${j.reason ? `｜理由：${j.reason}` : ""}`);
    const missing = (myPoints ?? []).filter((p) => !judged.some((j) => j.point === p.id)).map((p) => `- ${p.id}（${p.claim}）：判定なし`);
    verdicts = [...lines, ...missing].join("\n") || `（あなたの論点に対応する判定はありませんでした。相手の採否の本文：${head(input.peerRound1.text, 2000)}）`;
  }
  return [
    "# 利用者の依頼",
    input.text,
    "",
    `# 相手（${vendorLabel(input.peer)}）が、あなたの論点をどう判定したか`,
    verdicts,
    "",
    `# 相手（${vendorLabel(input.peer)}）の最初の答えの本文`,
    head(input.theirs.text, PEER_ROUND0_MAX),
    "",
    ...(input.mine.text ? [`# あなた（${vendorLabel(input.self)}）の最初の答えの本文`, head(input.mine.text, PEER_ROUND0_MAX), ""] : []),
    "# この回でやること（直し）",
    "相手の判定と相手の答えを読み、自分の答えを直した本文を書きます。直した点が分かるようにします。",
    "納得しない判定は、理由を書いてそのまま残します。相手に合わせるためだけに変えません。",
    "",
    "# 答えの形式",
    "直した本文は文章で書きます。最後に指定されたJSONを付けます。",
    "最後に「## 自分が主導なら」の見出しを置き、次の6項目を、この順に、それぞれ1〜3行で書きます：①☆順の結論 ②進め方 ③最初に確かめること ④置く前提 ⑤やらないこと ⑥相手の案から取り入れる点",
    "各項目は改行し、1項目を1段落で書きます。",
    "最後に、自分と相手の全候補から、最終のおすすめを最大3件選び、推奨の順に、次の形のJSONを ```json と ``` で囲んで1つだけ書きます。point は候補の ID のまま書き換えません。",
    '{"final":[{"point":"G2","stars":5}]}',
    "",
    pointsBlock("選べる全候補（自分）", myPoints, input.mine.text),
    pointsBlock("選べる全候補（相手）", input.theirs.ok ? input.theirs.data.points : null, input.theirs.text),
  ].join("\n");
}

// ---------- 読み取り ----------

/** 最後の ```json ブロック、なければ最後の完全なJSONオブジェクトを読む。 */
export function extractJson(raw: string): { value: Record<string, unknown>; body: string } | null {
  const fences = [...raw.matchAll(/```(?:json)?\s*\n([\s\S]*?)```/gi)];
  for (let i = fences.length - 1; i >= 0; i--) {
    const m = fences[i]!;
    try {
      const value = JSON.parse(m[1]!.trim());
      if (value && typeof value === "object" && !Array.isArray(value)) return { value, body: (raw.slice(0, m.index) + raw.slice(m.index! + m[0].length)).trim() };
    } catch { /* 次の候補へ */ }
  }
  let last: { value: Record<string, unknown>; start: number; end: number } | null = null;
  for (let i = raw.indexOf("{"); i >= 0; i = raw.indexOf("{", i + 1)) {
    const end = matchingBrace(raw, i);
    if (end < 0) continue;
    try {
      const value = JSON.parse(raw.slice(i, end + 1));
      if (value && typeof value === "object" && !Array.isArray(value)) { last = { value, start: i, end }; i = end; }
    } catch { /* 文中の波かっこ。次の候補へ */ }
  }
  if (last) return { value: last.value, body: (raw.slice(0, last.start) + raw.slice(last.end + 1)).trim() };
  return null;
}

function matchingBrace(raw: string, start: number): number {
  let depth = 0, inString = false;
  for (let i = start; i < raw.length; i++) {
    const ch = raw[i];
    if (inString) { if (ch === "\\") i++; else if (ch === '"') inString = false; }
    else if (ch === '"') inString = true;
    else if (ch === "{") depth++;
    else if (ch === "}" && --depth === 0) return i;
  }
  return -1;
}

const s = (v: unknown, max = TEXT_MAX): string => (typeof v === "string" ? head(v.trim(), max) : "");
const list = <T>(v: unknown, map: (x: Record<string, unknown>) => T | null): T[] =>
  Array.isArray(v) ? v.filter((x): x is Record<string, unknown> => !!x && typeof x === "object" && !Array.isArray(x)).map(map).filter((x): x is T => x !== null).slice(0, LIST_MAX) : [];

/** 3.0.1 A-3: the longer of the text outside the JSON and `message` (an AI may write the answer outside and summarise inside). */
function messageOf(found: { value: Record<string, unknown>; body: string }): string {
  const message = s(found.value.message, 20000);
  const body = head(found.body.trim(), 20000);
  return body.length > message.length ? body : message || body;
}

function starsOf(value: unknown): number | undefined {
  const normalized = typeof value === "string" ? value.normalize("NFKC") : value;
  const number = typeof normalized === "string" && /^[1-5]$/.test(normalized) ? Number(normalized) : normalized;
  return typeof number === "number" && Number.isInteger(number) && number >= 1 && number <= 5 ? number : undefined;
}

export function parseRound0(raw: string, vendor: "gpt" | "claude"): Parsed<Round0> {
  const found = extractJson(raw);
  if (!found) return { ok: false, text: raw.trim() };
  const points = list(found.value.points, (p) => {
    const claim = s(p.claim).replace(/^\s*\d{1,2}\s*[.．、)）]\s*/, "");
    const stars = starsOf(p.stars);
    return claim ? { claim, reason: s(p.reason), ...(stars === undefined ? {} : { stars }) } : null;
  }).slice(0, 12)
    .map((p, i): Point => ({ id: `${POINT_PREFIX[vendor]}${i + 1}`, ...p }));
  if (!points.length) return { ok: false, text: messageOf(found) || raw.trim() };
  return { ok: true, text: messageOf(found), data: { points, message: messageOf(found) } };
}

export function parseRound1(raw: string, ownPoints: Point[] = []): Parsed<Round1> {
  const found = extractJson(raw);
  if (!found) return { ok: false, text: raw.trim() };
  let dropped = 0;
  const judgements = list(found.value.judgements, (j): Judgement | null => {
    // 3.0.1 A-1: 「C1：要約」 is C1. Only a leading G/C number is read; a summary without an ID is kept as written (unreadable).
    // 3.1: full-width letters and digits (「Ｃ１」) are the same characters (NFKC); nothing else is guessed.
    const raw = s(j.point, 40);
    const point = /^\s*([GC]\d+)(?!\d)/.exec(raw.normalize("NFKC"))?.[1] ?? raw;
    const verdict = j.verdict;
    if (!point || (verdict !== "adopt" && verdict !== "conditional" && verdict !== "reject")) { dropped++; return null; }
    const same = /^\s*([GC]\d+)(?!\d)/.exec(s(j.same, 40).normalize("NFKC"))?.[1];
    return { point, verdict, reason: s(j.reason), ...(same && ownPoints.some(p => p.id === same) ? { same } : {}) };
  });
  if (!judgements.length) return { ok: false, text: messageOf(found) || raw.trim() };
  return { ok: true, text: messageOf(found), data: { judgements, message: messageOf(found), ...(dropped ? { dropped } : {}) } };
}

/** 第2回は文章のまま。最後のJSONだけを読み、読めなくても本文を返す。 */
export function parseRound2(raw: string, points: Point[]): Parsed<Round2> {
  type Candidate = { start: number; end: number; value: Record<string, unknown> | null; control: boolean };
  const candidates: Candidate[] = [];
  const hasFinalKey = (source: string): boolean => {
    let depth = 0, previous = "";
    for (let i = 0; i < source.length; i++) {
      const ch = source[i]!;
      if (/\s/.test(ch)) continue;
      if (ch === '"') {
        const start = i;
        for (i++; i < source.length; i++) { if (source[i] === "\\") i++; else if (source[i] === '"') break; }
        if (depth === 1 && (previous === "{" || previous === ",")) {
          let next = i + 1; while (/\s/.test(source[next] ?? "") && next < source.length) next++;
          if (source[next] === ":") try { if (JSON.parse(source.slice(start, i + 1)) === "final") return true; } catch { /* broken property name */ }
        }
        previous = "string";
      } else {
        if (ch === "{" || ch === "[") depth++;
        else if (ch === "}" || ch === "]") depth--;
        previous = ch;
      }
    }
    return false;
  };
  const read = (source: string): Pick<Candidate, "value" | "control"> => {
    try {
      const value = JSON.parse(source);
      if (value && typeof value === "object" && !Array.isArray(value)) return { value, control: Object.hasOwn(value, "final") };
    } catch { /* Keep malformed control separate from a legitimate JSON deliverable. */ }
    return { value: null, control: hasFinalKey(source) };
  };
  const fences = [...raw.matchAll(/```([^\r\n]*)\r?\n([\s\S]*?)(?:```|$)/g)];
  for (const match of fences) {
    if (match[1]!.trim() && match[1]!.trim().toLowerCase() !== "json") continue;
    const parsed = read(match[2]!);
    if (match[1]!.trim() || parsed.value || parsed.control) candidates.push({ start: match.index!, end: match.index! + match[0].length, ...parsed });
  }
  for (let i = raw.indexOf("{"); i >= 0; i = raw.indexOf("{", i + 1)) {
    const fence = fences.find(match => i >= match.index! && i < match.index! + match[0].length);
    if (fence) { i = fence.index! + fence[0].length - 1; continue; }
    const end = matchingBrace(raw, i);
    const parsed = read(raw.slice(i, end < 0 ? raw.length : end + 1));
    if (parsed.value || parsed.control) {
      candidates.push({ start: i, end: end < 0 ? raw.length : end + 1, ...parsed });
      i = end < 0 ? raw.length : end;
    }
  }
  candidates.sort((a, b) => a.start - b.start);
  let body = raw;
  for (const candidate of [...candidates].reverse()) if (candidate.control) body = body.slice(0, candidate.start) + body.slice(candidate.end);
  body = body.trim();
  const last = candidates.at(-1);
  if (!last?.control || !last.value || !Array.isArray(last.value.final)) return { ok: false, text: body };
  const ids = new Set(points.map(point => point.id));
  const seen = new Set<string>();
  const final = list(last.value.final, (row): FinalPick | null => {
    const point = /^\s*([GC]\d+)(?!\d)/.exec(s(row.point, 40).normalize("NFKC"))?.[1];
    const stars = starsOf(row.stars);
    if (!point || !ids.has(point) || stars === undefined || seen.has(point)) return null;
    seen.add(point); return { point, stars };
  }).slice(0, 3);
  return final.length ? { ok: true, text: body, data: { final } } : { ok: false, text: body };
}
