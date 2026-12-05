import { reviewAdoptionItems } from "../../../shared/review-adopt.ts";

/** Reasons the user must explicitly acknowledge before adopting a final draft (§9, §41.2; mirrors the server check). */
export function ledgerNeedsAck(data: any): string[] {
  const issues: any[] = Array.isArray(data?.issues) ? data.issues : [];
  const open = issues.filter((i) => i.severity !== "minor" && ["open", "accepted", "rejected"].includes(i.status)).length;
  const disputed = issues.filter((i) => i.status === "disputed").length;
  const questions = Array.isArray(data?.questions) ? data.questions.length : 0;
  const items = reviewAdoptionItems({ requirements: data?.requirements, optionalQuestions: data?.optionalQuestions, finalDraft: data?.finalDraft });
  const reasons: string[] = [];
  if (open) reasons.push(`未解決の重大指摘 ${open}件`);
  if (disputed) reasons.push(`対立した指摘 ${disputed}件`);
  for (const r of items.requirements) reasons.push(`${r.status === "violated" ? "満たしていないとされた要件" : "確認できていない要件"}：${r.item}${r.note ? `（${r.note}）` : ""}`);
  if (questions) reasons.push(`未回答の質問 ${questions}件`);
  for (const q of items.optionalQuestions) reasons.push(`未回答の任意の質問：${q}`);
  if (items.placeholders.length) reasons.push(`空欄・仮の値の目印 ${items.placeholders.length}件：${items.placeholders.slice(0, 10).map((p) => `${p.text}（${p.line}行目）`).join("、")}${items.placeholders.length > 10 ? " ほか" : ""}`);
  if (data?.finalReviewed === false) reasons.push("最終案はまだレビューされていません");
  return reasons;
}
