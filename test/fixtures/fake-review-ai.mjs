#!/usr/bin/env node
// Stand-in for `codex` / `claude` in 交互レビュー tests (REVIEW-LOOP-SPEC §10.1). Nonsecret fixture only.
// As a module: reviewScenarioReply(scenario, prompt) returns the reply text for a scenario.
// As a CLI (FAKE_VENDOR set): reads the prompt from stdin, records argv to FAKE_LOG, and answers in the
// official output format (Codex: -o file + JSONL with turn.completed; Claude: result JSON).
import { appendFileSync, readFileSync, writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

export function author(draft, responses = [], questions = []) {
  return `<<<DRAFT>>>\n${draft}\n<<<RESPONSES>>>\n${JSON.stringify(responses)}\n<<<QUESTIONS>>>\n${JSON.stringify(questions)}\n<<<END>>>`;
}
export function reviewer(body, preface = "レビューしました。") {
  return `${preface}\n\`\`\`json\n${JSON.stringify(body, null, 1)}\n\`\`\``;
}
const ok = [{ item: "依頼に答えていること", status: "verified", note: "本文で確認" }];
const issue = (severity = "important", claim = "手順の順序が逆です") => ({ severity, claim, suggestion: "順序を入れ替える", location: "手順" });

/** Which call this is, read from the app's prompt headings. */
export function roleOf(prompt) {
  if (prompt.includes("# 交互レビュー：初稿の作成")) return { role: "draft", n: 1 };
  const review = /レビュー回数：(\d+)/.exec(prompt);
  if (review) return { role: "review", n: Number(review[1]) };
  const revision = /改訂（第(\d+)版を作成）/.exec(prompt);
  if (revision) return { role: "revision", n: Number(revision[1]) };
  return { role: "unknown", n: 0 };
}
export function idsToAnswer(prompt) {
  // 4.0.1: the structured (JSON) prompt says "responses", the delimiter prompt "RESPONSES".
  const m = /次の指摘すべてに accept か reject を (?:RESPONSES|responses) で返してください：([^。]+)。/.exec(prompt);
  return !m || m[1].startsWith("（なし") ? [] : m[1].split("、");
}
export function idsToCheck(prompt) {
  const m = /次の指摘すべてについて checks を返してください：([^\n]+)/.exec(prompt);
  return !m || m[1].startsWith("（なし") ? [] : m[1].split("、");
}

export function reviewScenarioReply(scenario, prompt) {
  const { role, n } = roleOf(prompt);
  const answers = (decision, reason = "") => idsToAnswer(prompt).map((id) => ({ id, decision, reason: reason || (decision === "accept" ? "反映しました" : "") }));
  const checks = (result) => idsToCheck(prompt).map((id) => ({ id, result, note: result === "still_open" ? "まだ直っていません" : "確認しました" }));
  const draftText = `# 案（${scenario}）\n\n1. 準備する\n2. 実行する`;
  switch (scenario) {
    case "too_long":
      if (role === "draft") return author("あ".repeat(20001));
      break;
    case "bad_markers":
      if (role === "draft") return "<<<DRAFT>>>\n案だけで区切りが足りない";
      break;
    case "bad_json":
      if (role === "review") return "```json\n{\"requirements\": [ \n```";
      break;
    case "empty_requirements":
      if (role === "review") return reviewer({ requirements: [], checks: [], issues: [], questions: [] });
      break;
    case "questions":
      if (role === "review") return reviewer({ requirements: ok, checks: [], issues: [], questions: ["対象者は社内だけですか？"] });
      break;
    case "minor_only":
      if (role === "review") return reviewer({ requirements: ok, checks: checks("resolved"), issues: n === 1 ? [issue("minor", "表現を短くできます")] : [], questions: [] });
      break;
    case "limit":
      if (role === "review") return reviewer({ requirements: ok, checks: checks("still_open"), issues: n === 1 ? [issue()] : [], questions: [] });
      if (role === "revision") return author(`${draftText}\n（第${n}版）`, answers("accept"));
      break;
    case "dispute":
      if (role === "review") return reviewer({ requirements: ok, checks: checks("still_open"), issues: n === 1 ? [issue("critical", "安全確認が抜けています")] : [], questions: [] });
      if (role === "revision") return author(`${draftText}\n（第${n}版）`, answers("reject", `第${n}版でも根拠があるため変更しません`));
      break;
    case "unanswered":
      if (role === "review" && n === 1) return reviewer({ requirements: ok, checks: [], issues: [issue("important", "一つ目"), issue("important", "二つ目")], questions: [] });
      if (role === "revision") return author(`${draftText}\n（第${n}版）`, idsToAnswer(prompt).slice(0, 1).map((id) => ({ id, decision: "accept", reason: "反映" })));
      if (role === "review") return reviewer({ requirements: ok, checks: checks("resolved"), issues: [], questions: [] });
      break;
    case "violated":
      if (role === "review") return reviewer({ requirements: [{ item: "30分に収める", status: n === 1 ? "violated" : "verified", note: "時間" }], checks: checks("resolved"), issues: [], questions: [] });
      if (role === "revision") return author(`${draftText}\n（第${n}版・30分）`, answers("accept"));
      break;
    case "unknown_check":
      if (role === "review" && n === 2) return reviewer({ requirements: ok, checks: [{ id: "R9-9", result: "resolved", note: "" }], issues: [], questions: [] });
      break;
  }
  // "satisfied" and the defaults of other scenarios.
  if (role === "draft") return author(draftText);
  if (role === "revision") return author(`${draftText}\n（第${n}版）`, answers("accept"));
  if (role === "review") return reviewer({ requirements: ok, checks: checks("resolved"), issues: n === 1 ? [issue()] : [], questions: [] });
  return "unknown prompt";
}

const isMain = process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1];
if (isMain && process.env.FAKE_VENDOR) {
  const vendor = process.env.FAKE_VENDOR === "claude" ? "claude" : "gpt";
  const args = process.argv.slice(2);
  const stdin = readFileSync(0, "utf8");
  // A non-secret "[scenario:name]" tag in the request overrides the launcher's scenario (used for screen checks).
  const scenario = /\[scenario:([a-z_]+)\]/.exec(stdin)?.[1] ?? process.env.FAKE_REVIEW_SCENARIO ?? "satisfied";
  if (Number(process.env.FAKE_DELAY_MS) > 0) await new Promise((resolve) => setTimeout(resolve, Number(process.env.FAKE_DELAY_MS)));
  const valueAfter = (flag) => { const i = args.indexOf(flag); return i >= 0 ? args[i + 1] : undefined; };
  if (process.env.FAKE_LOG) appendFileSync(process.env.FAKE_LOG, JSON.stringify({ vendor, args, scenario, role: roleOf(stdin) }) + "\n");
  const text = reviewScenarioReply(scenario, stdin);
  if (vendor === "gpt") {
    const out = valueAfter("-o");
    if (out) writeFileSync(out, text, "utf8");
    console.log(JSON.stringify({ type: "thread.started", thread_id: "fake-review-thread" }));
    console.log(JSON.stringify({ type: "item.completed", item: { id: "item_1", type: "agent_message", text } }));
    console.log(JSON.stringify({ type: "turn.completed", usage: { input_tokens: 12, output_tokens: 7 } }));
  } else {
    const contract = JSON.parse(readFileSync(new URL("./contracts/providers/claude-21296-contract.json", import.meta.url), "utf8"));
    console.log(JSON.stringify({ ...contract.success, result: text }));
  }
  process.exit(0);
}
