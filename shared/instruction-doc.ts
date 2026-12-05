/**
 * 3.0.1 (SPEC v3.0.1 §A6): the instruction and the fix instruction are assembled by the app. The AIs write the text of
 * each heading; the headings, the numbered acceptance criteria and the 「検証結果の返し方」 sentence are the app's, so a
 * review can no longer drop them, and the criteria used by the verification are the ones under 「## 合格条件」.
 * No runtime dependency; used by the server and the screen.
 */
import type { PlaceholderHit } from "./review-adopt.ts";

export const INSTRUCTION_HEADINGS = ["目的", "範囲", "触らないもの", "合格条件", "検査コマンド", "テストを先に書くこと", "止める条件", "検証結果の返し方"] as const;

/**
 * The fixed sentence of 「## 検証結果の返し方」 (SPEC v3.1 B6・D31-08). The result is pasted back into the lead conversation;
 * the app does not judge it (the verification analysis was removed), so no 「確認できない」 and no `git add -N` step.
 */
export const RETURN_RULE = "作業が終わったら、次の3つを要約せずにそのまま貼って返してください。①実行したテストのコマンド、その出力全文、終了コード。②`git diff` の出力と、新しく作ったファイルの全文。③`git status --short` の出力（変更したファイルの一覧）。Git で管理していないフォルダーのときは、作業を始める前に止めて利用者に確認してください。";

export type InstructionSections = { purpose: string; scope: string; untouchable: string; acceptance: string[]; checkCommands: string[]; testFirst: string; stopConditions: string };

const TEXT_FIELDS: Array<[Exclude<keyof InstructionSections, "acceptance" | "checkCommands">, string]> = [
  ["purpose", "目的"], ["scope", "範囲"], ["untouchable", "触らないもの"], ["testFirst", "テストを先に書くこと"], ["stopConditions", "止める条件"],
];
const TEXT_MAX = 6000;
const ITEM_MAX = 800;

const str = (v: unknown, max = TEXT_MAX) => (typeof v === "string" ? v.trim().slice(0, max) : "");
const list = (v: unknown, n: number) => (Array.isArray(v) ? v.map((x) => str(x, ITEM_MAX)).filter(Boolean).slice(0, n) : []);
/** A criterion is one numbered line: an AI's own 「2. 」 and line breaks would show more criteria than the verification uses. */
const criterion = (x: string) => x.replace(/^\s*\d+[.)．]\s*/, "").replace(/\s*\r?\n\s*/g, " ").trim();

/** The example texts of the JSON form; an answer that copies them back has written nothing. */
const EXAMPLE_TEXTS = new Set(["目的", "範囲（作る・変えるもの）", "触らないもの", "確かめられる合格条件（番号は付けない）", "そのまま実行できる検査コマンド", "テストを先に書き、失敗を確かめてから実装する手順", "止めて利用者に確認する場面"]);

/** The JSON form the AIs are asked for: {"purpose","scope","untouchable","acceptance":[],"check_commands":[],"test_first","stop_conditions"}. */
export function readSections(v: unknown): InstructionSections | null {
  if (!v || typeof v !== "object" || Array.isArray(v)) return null;
  const o = v as Record<string, unknown>;
  return { purpose: str(o.purpose), scope: str(o.scope), untouchable: str(o.untouchable), acceptance: list(o.acceptance, 40).map(criterion).filter(Boolean), checkCommands: list(o.check_commands ?? o.checkCommands, 20), testFirst: str(o.test_first ?? o.testFirst), stopConditions: str(o.stop_conditions ?? o.stopConditions) };
}

/** When an AI wrote the whole Markdown instead: its 「## 見出し」 parts. Headings the app does not know are dropped. */
export function sectionsFromMarkdown(md: string): InstructionSections {
  const out: InstructionSections = { purpose: "", scope: "", untouchable: "", acceptance: [], checkCommands: [], testFirst: "", stopConditions: "" };
  const parts = new Map<string, string[]>();
  let current: string | null = null;
  let fence = false;
  for (const line of String(md ?? "").split(/\r?\n/)) {
    // Lines inside a code block are content (a shell comment 「# …」 or 「## …」 there is not a heading).
    if (/^\s*```/.test(line)) { fence = !fence; if (current) parts.get(current)!.push(line); continue; }
    if (!fence) {
      const h = /^##\s+(.+?)\s*$/.exec(line);
      if (h) { current = INSTRUCTION_HEADINGS.find((name) => h[1]!.replace(/[（(].*$/, "").trim() === name) ?? null; if (current && !parts.has(current)) parts.set(current, []); continue; }
      if (/^#\s/.test(line)) { current = null; continue; }
    }
    if (current) parts.get(current)!.push(line);
  }
  const text = (name: string) => (parts.get(name) ?? []).join("\n").trim().slice(0, TEXT_MAX);
  for (const [key, name] of TEXT_FIELDS) out[key] = text(name);
  out.acceptance = (parts.get("合格条件") ?? []).map((l) => /^\s*\d+[.)．]\s+(.+)$/.exec(l)?.[1]?.trim() ?? "").filter(Boolean).map((x) => criterion(x).slice(0, ITEM_MAX)).slice(0, 40);
  out.checkCommands = (parts.get("検査コマンド") ?? []).filter((l) => !/^\s*```/.test(l)).map((l) => l.replace(/^\s*(?:[-*]|\d+[.)．]|\$)\s+/, "").replace(/^`(.+)`$/, "$1").trim()).filter(Boolean).map((x) => x.slice(0, ITEM_MAX)).slice(0, 20);
  return out;
}

/** 「## 見出し」 of a Markdown answer that the app does not use (outside code blocks). */
export function unknownHeadings(md: string): string[] {
  const out: string[] = [];
  let fence = false;
  for (const line of String(md ?? "").split(/\r?\n/)) {
    if (/^\s*```/.test(line)) { fence = !fence; continue; }
    const h = !fence && /^##\s+(.+?)\s*$/.exec(line);
    if (h && !INSTRUCTION_HEADINGS.some((name) => h[1]!.replace(/[（(].*$/, "").trim() === name)) out.push(h[1]!);
  }
  return out;
}

/**
 * What makes the assembled instruction unusable as is. Empty means it can be handed over (blanks are checked separately).
 * markdown: when the sections were read back from an AI's own Markdown, headings the app does not use are reported (their text is dropped).
 */
export function sectionProblems(s: InstructionSections, markdown?: string): string[] {
  const problems: string[] = [];
  if (markdown) for (const h of unknownHeadings(markdown)) problems.push(`「## ${h}」はアプリの見出しにないため、中身を使っていません。`);
  if ([s.purpose, s.scope, s.untouchable, s.testFirst, s.stopConditions, ...s.acceptance, ...s.checkCommands].some((t) => EXAMPLE_TEXTS.has(t))) problems.push("答えの形式の例の文がそのまま残っています。");
  const escaped = (t: string) => !/\n/.test(t) && (t.match(/\\n/g) ?? []).length >= 2;
  for (const [key, name] of TEXT_FIELDS) {
    if (!s[key]) problems.push(`「## ${name}」が空です。`);
    else if (escaped(s[key])) problems.push(`「## ${name}」の改行が文字の \\n になっています。`);
  }
  if (!s.acceptance.length) problems.push("「## 合格条件」に番号つきの条件がありません。");
  if (!s.checkCommands.length) problems.push("「## 検査コマンド」がありません。");
  if ([...s.acceptance, ...s.checkCommands].some(escaped)) problems.push("合格条件か検査コマンドの改行が文字の \\n になっています。");
  return problems;
}

export function renderInstruction(s: InstructionSections, opts: { title: string; target: string }): string {
  const block = (name: string, body: string) => `## ${name}\n${body.trim() || "（未記入）"}`;
  return [
    `# ${opts.title}`,
    "",
    opts.target,
    "",
    block("目的", s.purpose),
    "",
    block("範囲", s.scope),
    "",
    block("触らないもの", s.untouchable),
    "",
    `## 合格条件\n${s.acceptance.length ? s.acceptance.map((a, i) => `${i + 1}. ${a}`).join("\n") : "（未記入）"}`,
    "",
    `## 検査コマンド\n${s.checkCommands.length ? ["```text", ...s.checkCommands, "```"].join("\n") : "（未記入）"}`,
    "",
    block("テストを先に書くこと", s.testFirst),
    "",
    block("止める条件", s.stopConditions),
    "",
    `## 検証結果の返し方\n${RETURN_RULE}`,
    "",
  ].join("\n");
}

/** The line under the title: where the implementing AI works. */
export function targetLine(workspace: string | null): string {
  return workspace ? `対象：作業フォルダー ${workspace}（利用者のプロジェクト）` : "対象：作業フォルダーは指定していません（実装する場所は利用者のプロジェクトのルート）";
}

/** Told to the AIs that write, review and verify (3.0.1 A-8): their own CLI environment is not the user's project. */
export function environmentNote(workspace: string | null): string {
  return [
    "# 作業する場所について",
    workspace
      ? `作業フォルダー ${workspace} が利用者のプロジェクトです。`
      : "作業フォルダーは選ばれていません。あなた（CLI）の今の作業ディレクトリ・OS・シェル・Git の有無は、利用者のプロジェクトのものではありません。それらを指示書に書かず、実装する場所は『利用者のプロジェクトのルート』と書きます。",
    "検査コマンドは node・npm・git で書き、OS に固有のもの（sha256sum、find、bash だけの書き方など）を避けます。",
  ].join("\n");
}

const APP_DATA = /data[\\/]+runtime(?:[\\/]+t3p-run-[A-Za-z0-9]+)?|t3p-run-[A-Za-z0-9]+/gi;

/** The app's own data folder written as a place to work (seen in 3.0.0): shown like a blank before export. */
export function appDataPathHits(text: string): PlaceholderHit[] {
  const hits: PlaceholderHit[] = [];
  const lines = String(text ?? "").split(/\r?\n/);
  lines.forEach((line, i) => { for (const m of line.matchAll(APP_DATA)) hits.push({ text: `${m[0]}（このアプリのデータの場所。実装する場所ではありません）`, line: i + 1 }); });
  return hits.slice(0, 10);
}
