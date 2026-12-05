import { useEffect, useState } from "react";
import type { Message, Turn } from "../../../shared/types.ts";
import type { PlaceholderHit } from "../../../shared/review-adopt.ts";
import { api, download, errorText } from "../lib/api.ts";
import { vendorName } from "../lib/format.ts";
import { Markdown } from "./Markdown.tsx";
import { CopyButton, InlineError, Tag, Time } from "./common.tsx";
import { IconCheckCircle, IconPackage } from "./icons.tsx";

type InstructionData = {
  kind: "instruction";
  author: "gpt" | "claude";
  reviewer: "gpt" | "claude";
  instruction: string;
  acceptance: string[];
  checkCommands: string[];
  review: { verdict: "ok" | "fix" | "unknown"; issues: string[]; corrected: boolean; rejected?: string[]; unused?: string } | null;
  placeholders: PlaceholderHit[];
  failedStep: "write" | "review" | null;
  structureProblems?: string[];
};

/**
 * 3.0.1 (SPEC v3.0.1 §A6): what is missing in the assembled text, and a reviewer's version that was not used and why.
 */
export function StructureWarning({ problems, rejected, reviewer }: { problems?: string[]; rejected?: string[]; reviewer: string }) {
  return (
    <>
      {(rejected ?? []).length > 0 && (
        <div className="note" role="note">
          <div>
            <p><strong>{reviewer}の直した版は形式を満たさないため使っていません。</strong>書いた役の案を使っています。指摘は下の「レビューの指摘」にあります（未反映）。</p>
            <ul className="plain-list">{rejected!.slice(0, 8).map((p, i) => <li key={i}>{p}</li>)}</ul>
          </div>
        </div>
      )}
      {(problems ?? []).length > 0 && (
        <div className="note adopt-needs" role="alert">
          <strong>そのまま渡せない所が{problems!.length}件あります</strong>
          <ul className="plain-list">{problems!.slice(0, 12).map((p, i) => <li key={i}>{p}</li>)}</ul>
          <span className="muted-small">自動では作り直しません。入力欄で直し方を伝えて作り直すか、書き出したファイルを直してから渡してください。</span>
        </div>
      )}
    </>
  );
}

/** Blanks and placeholders left in a text, shown before it is exported (SPEC v3.0 §A6, shared/review-adopt.ts). */
export function PlaceholderWarning({ hits }: { hits: PlaceholderHit[] }) {
  if (!hits.length) return null;
  return (
    <div className="note adopt-needs" role="alert">
      <strong>空欄や仮の値が{hits.length}件あります</strong>
      <ul className="plain-list">{hits.slice(0, 12).map((h, i) => <li key={i}>{h.line}行目：<code>{h.text}</code></li>)}</ul>
      <span className="muted-small">このまま渡すと実装AIが止まるか、推測で埋めることがあります。入力欄で直し方を伝えて作り直すか、書き出したファイルを直してから渡してください。</span>
    </div>
  );
}

/** 実装AI向け指示書 (SPEC v3.0 §A6): the lead wrote it, the other AI reviewed it once. */
export function InstructionCard({ message, turn, messages = [], latest }: { message: Message; turn: Turn | undefined; messages?: Message[]; latest: boolean }) {
  const data = message.data as InstructionData;
  const [open, setOpen] = useState(false);
  const [error, setError] = useState<string | null>(null);
  if (!data || data.kind !== "instruction") return null;
  const save = async () => {
    setError(null);
    try { await download(`/api/conversations/${encodeURIComponent(turn?.conversationId ?? message.conversationId)}/export/file?name=${encodeURIComponent("実装AI向け指示書.md")}`, "実装AI向け指示書.md"); } catch (e) { setError(errorText(e)); }
  };
  return (
    <section className="card card-conclusion" aria-label="実装AI向け指示書">
      <div className="card-head">
        <IconCheckCircle size={18} />
        <h2 className="card-title">実装AI向け指示書</h2>
        <Tag tone="outline">{vendorName(data.author)}が書き、{vendorName(data.reviewer)}がレビュー</Tag>
        {data.review?.corrected && <Tag tone="outline">レビューで直した版</Tag>}
        <Time iso={message.createdAt} className="muted-small card-time" />
      </div>
      {data.failedStep && <p className="note" role="note">{data.failedStep === "write" ? "指示書を書く途中で止まりました。" : "レビューの前に止まりました。下はレビューを受けていない案です。"}自動では再試行しません。</p>}
      {data.review?.unused && <p className="note" role="note">{data.review.unused}</p>}
      <StructureWarning problems={data.structureProblems} rejected={data.review?.rejected} reviewer={vendorName(data.reviewer)} />
      <PlaceholderWarning hits={data.placeholders ?? []} />
      {data.acceptance.length > 0 && (
        <div className="council-block">
          <h3 className="card-subhead">合格条件（{data.acceptance.length}件）</h3>
          <ol className="council-list">{data.acceptance.map((a, i) => <li key={i}>{a}</li>)}</ol>
        </div>
      )}
      {data.review && data.review.issues.length > 0 && (
        <details className="detail">
          <summary>{vendorName(data.reviewer)}のレビューの指摘（{data.review.issues.length}件・{data.review.verdict === "ok" ? "問題なし" : data.review.verdict === "fix" ? "直しあり" : "判定なし"}）</summary>
          <ul className="plain-list">{data.review.issues.map((x, i) => <li key={i}>{x}</li>)}</ul>
        </details>
      )}
      <details className="detail" open={open} onToggle={(e) => setOpen((e.target as HTMLDetailsElement).open)}>
        <summary>指示書の全文（{data.instruction.length}文字）</summary>
        {open && <Markdown text={data.instruction} className="md md-answer" />}
      </details>
      {messages.some((m) => m.kind === "instruction_draft" || m.kind === "instruction_review") && (
        <details className="detail">
          <summary>各AIの本文（案とレビュー）</summary>
          {messages.filter((m) => m.kind === "instruction_draft" || m.kind === "instruction_review").map((m) => (
            <div key={m.id} className="verify-step">
              <p className="muted-small"><strong>{vendorName(m.author === "claude" ? "claude" : "gpt")}</strong>・{m.kind === "instruction_draft" ? "指示書の案" : "指示書のレビュー（1回）"}{m.data?.parseFallback ? "・形式どおりに読めませんでした" : ""}</p>
              <Markdown text={m.body} className="md" />
            </div>
          ))}
        </details>
      )}
      {data.instruction && (
        <div className="card-actions">
          {latest && <button type="button" className="btn btn-dark btn-sm" onClick={() => void save()}><IconPackage size={15} />指示書を書き出す（.md）</button>}
          <CopyButton text={data.instruction} label="指示書をコピー" />
          <span className="muted-small">実装AIに1回貼れば最後まで進む形です。実装はあなたの契約するAIで行います（このアプリは実装しません）。</span>
        </div>
      )}
      <InlineError message={error} />
    </section>
  );
}

type ExportList = { files: Array<{ name: string; chars: number }>; zipName: string };

/**
 * 書き出し（SPEC v3.0 §A6）: Markdown files and their ZIP, by download. 「実装AI向け指示書を作る」 calls the AIs twice and
 * only when pressed. The masking is shown as a best effort.
 */
export function ExportPanel({ conversationId, busy, pairOn, lead, latestInstruction, onCreateInstruction, refreshKey }: { conversationId: string; busy: boolean; pairOn: boolean; lead: "gpt" | "claude" | null; latestInstruction: Message | undefined; onCreateInstruction: () => Promise<void>; refreshKey: string }) {
  const [list, setList] = useState<ExportList | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [pending, setPending] = useState<string | null>(null);
  const base = `/api/conversations/${encodeURIComponent(conversationId)}/export`;
  const load = async () => {
    setError(null);
    try { setList(await api<ExportList>(base)); } catch (e) { setError(errorText(e)); }
  };
  // Reload the list when the conversation changes (a new instruction, new turns).
  useEffect(() => { void load(); }, [refreshKey]); // eslint-disable-line react-hooks/exhaustive-deps
  const run = async (key: string, fn: () => Promise<unknown>) => {
    setPending(key); setError(null);
    try { await fn(); } catch (e) { setError(errorText(e)); } finally { setPending(null); }
  };
  const writer = lead ?? "gpt";
  const reviewer = writer === "gpt" ? "claude" : "gpt";
  const placeholders = ((latestInstruction?.data?.placeholders ?? []) as PlaceholderHit[]);
  return (
    <div className="export-panel stack">
      <div>
        <button type="button" className="btn btn-dark btn-sm" disabled={busy || !pairOn || pending !== null} onClick={() => void run("instruction", onCreateInstruction)}>
          実装AI向け指示書を作る（AIを2回）
        </button>
        <p className="muted-small">{pairOn ? `${vendorName(writer)}${lead ? "（主導）" : "（主導が未選択のため）"}が書き、${vendorName(reviewer)}が1回レビューします。` : "APIキー1とAPIキー2の両方をONにすると作れます。"}</p>
      </div>
      <PlaceholderWarning hits={placeholders} />
      {latestInstruction && (latestInstruction.data?.failedStep || !latestInstruction.data?.review) && <p className="note" role="note">最新の指示書は、もう一方のAIのレビューを受けていません（途中で止まりました）。書き出すファイルの先頭にもその旨を書きます。必要なら作り直してください。</p>}
      {list && (
        <ul className="plain-list export-files">
          {list.files.map((f) => (
            <li key={f.name}>
              <button type="button" className="link-btn" disabled={pending !== null} onClick={() => void run(f.name, () => download(`${base}/file?name=${encodeURIComponent(f.name)}`, f.name))}>{f.name}</button>
              <span className="muted-small"> {f.chars.toLocaleString("ja-JP")}文字</span>
            </li>
          ))}
        </ul>
      )}
      <div className="btn-row">
        <button type="button" className="btn btn-outline btn-sm" disabled={pending !== null || !list} onClick={() => void run("zip", () => download(`${base}/zip`, list?.zipName ?? "export.zip"))}>ZIPで書き出す</button>
        <button type="button" className="btn btn-quiet btn-sm" disabled={pending !== null} onClick={() => void load()}>一覧を更新</button>
      </div>
      <p className="muted-small">ファイルはこの画面からダウンロードします。アプリの保存先や作業フォルダーには書き込みません。会話ログには伏せ字の処理（鍵・トークン・パスワードに見える文字）をかけていますが、完全な保証ではありません。渡す前に中身を確認してください。</p>
      <InlineError message={error} />
    </div>
  );
}
