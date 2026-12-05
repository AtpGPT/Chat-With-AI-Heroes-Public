#!/usr/bin/env node
// Stand-in for `codex` and `claude` in tests. Emulates the flags and output formats the app relies on.
// Vendor is chosen by FAKE_VENDOR (gpt|claude). Behaviour via FAKE_MODE: agree | disagree | plain | auth_error | quota_error | sleep | raw.
// raw: prints FAKE_RAW_STDOUT (default "this is not json") / FAKE_RAW_STDERR and exits with FAKE_EXIT (default 0), writing no -o file.
import { appendFileSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { spawn } from "node:child_process";
import { createInterface } from "node:readline";
import { join } from "node:path";

const codexContract = JSON.parse(readFileSync(new URL("./contracts/providers/codex-0162-metadata.json",import.meta.url),"utf8"));
const claudeContract = JSON.parse(readFileSync(new URL("./contracts/providers/claude-21296-contract.json",import.meta.url),"utf8"));
const vendor = ["gpt", "claude", "gemini", "grok"].includes(process.env.FAKE_VENDOR) ? process.env.FAKE_VENDOR : "gpt";
const args = process.argv.slice(2);
const logFile = process.env.FAKE_LOG;

function log(entry) {
  if (logFile) appendFileSync(logFile, JSON.stringify({ vendor, ...entry }) + "\n");
}
process.on("uncaughtException", (error) => {
  log({ fixtureError: { code: error.code, message: error.message } });
  process.exit(1);
});

if (args.includes("--version")) {
  log({ probe: "version", args });
  console.log(process.env.FAKE_VERSION ?? (vendor === "gpt" ? codexContract.version : vendor === "claude" ? claudeContract.version : `${vendor} 0.0.0-fake`));
  process.exit(0);
}
if (args.includes("--help")) {
  log({ probe: "help", args });
  console.log(process.env.FAKE_HELP ?? (vendor === "gpt" ? (args.includes("exec") ? codexContract.help.exec : codexContract.help.main) : claudeContract.help));
  process.exit(0);
}
if (vendor === "gpt" && args[0] === "login" && args[1] === "status") {
  log({ probe: "auth", args });
  console.log(process.env.FAKE_CODEX_LOGIN ?? "Logged in using ChatGPT");
  process.exit(0);
}
if (vendor === 'claude' && args[0] === 'auth' && args[1] === 'login') {
 log({probe:'login',args});
 if(process.env.FAKE_LOGIN==='failure'){process.stderr.write(process.env.FAKE_LOGIN_FAILURE??'Login failed: unknown fixture error');process.exit(1);}
 if(process.env.FAKE_LOGIN==='manual'){
  const lines=createInterface({input:process.stdin});
  process.stdout.write('If the browser did not open, visit: https://claude.com/cai/oauth/authorize?response_type=code&state=fixture-state\nPaste code here if prompted > ');
  for await(const line of lines){log({probe:'manual-code-received'});process.exit(line==='fixture-authorization#fixture-state'?0:1);}
  process.exit(2);
 }
 if(process.env.FAKE_LOGIN==='url'){
  const url=process.env.FAKE_LOGIN_URL??'https://claude.ai/oauth/authorize?response_type=code&state=fixture';
  process.stdout.write('Official login: '+url.slice(0,30));await new Promise(r=>setTimeout(r,50));
  process.stdout.write(url.slice(30)+'\nPRIVATE-DIAGNOSTIC-FIXTURE\nPaste code here if prompted > ');await new Promise(r=>setTimeout(r,500));process.exit(0);
 }
 process.exit(process.env.FAKE_LOGIN === 'success' ? 0 : 1);
}
if (vendor === "claude" && args[0] === "auth" && args[1] === "status") {
  log({ probe: "auth", args });
  const method = process.env.FAKE_CLAUDE_AUTH ?? "claude.ai";
  console.log(JSON.stringify({ loggedIn: method !== "none", authMethod: method, configDirectory: process.env.FAKE_CLAUDE_CONFIG_DIR ?? process.env.CLAUDE_CONFIG_DIR }));
  process.exit(method === "none" ? 1 : 0);
}
if (vendor === "claude" && args.includes("doctor")) {
  log({ probe: "doctor", args });
  const sequence=JSON.parse(process.env.FAKE_DOCTOR_SEQUENCE??'null');
  const doctorCount=logFile?readFileSync(logFile,'utf8').split('\n').filter(line=>{try{return JSON.parse(line).probe==='doctor';}catch{return false;}}).length:1;
  console.log((sequence?.[Math.min(doctorCount-1,sequence.length-1)]??process.env.FAKE_DOCTOR) ?? `Diagnostics\nManaged settings (remote): ${claudeContract.doctor.absentOrganization}`);
  process.exit(0);
}
if (vendor === "gpt" && args.includes("app-server")) {
  log({ probe: "app-server", args });
  const overrides = {};
  args.forEach((arg,index) => { if(arg === '-c' || arg === '--config') { const value=args[index+1];const eq=value?.indexOf('=');if(eq>0){let parsed=value.slice(eq+1);try {parsed=JSON.parse(parsed);}catch{if(parsed.startsWith("'")&&parsed.endsWith("'"))parsed=parsed.slice(1,-1);else if(parsed.startsWith('[')&&parsed.endsWith(']'))parsed=parsed.slice(1,-1).split(',').map(value=>value.trim().replace(/^'|'$/g,''));else if(parsed.startsWith('{')&&parsed.endsWith('}'))parsed=Object.fromEntries([...parsed.matchAll(/([A-Za-z_]+)='([^']*)'/g)].map(match=>[match[1],match[2]]));}overrides[value.slice(0,eq)]=parsed;} } });
  const captured = JSON.parse(readFileSync(new URL("./contracts/providers/codex-0162-config-read.json",import.meta.url),"utf8"));
  const rebase = value => typeof value==='string' && value.startsWith('<MANAGED_HOME>') ? join(process.env.CODEX_HOME,...value.slice('<MANAGED_HOME>'.length).split(/[\\/]/).filter(Boolean)) : Array.isArray(value) ? value.map(rebase) : value && typeof value==='object' ? Object.fromEntries(Object.entries(value).map(([key,child])=>[key,rebase(child)])) : value;
  const defaults = rebase(captured.config);
  const layers = rebase(captured.layers);

  for(const [path,value]of Object.entries(overrides)){const parts=path.split('.');let at=defaults;while(parts.length>1){const key=parts.shift();at[key]??={};at=at[key];}at[parts[0]]=value;}
  const rl=createInterface({input:process.stdin});
  const mergeConfig=(base,patch)=>{const out={...base};for(const [key,value]of Object.entries(patch)){out[key]=value&&typeof value==='object'&&!Array.isArray(value)?mergeConfig(base?.[key]??{},value):value;}return out;};
  rl.on('line',line=> { const request=JSON.parse(line);if(!('id' in request))return;log({probe:'rpc',method:request.method,params:request.params});let result;
    if(request.method==='initialize'){console.log(process.env.FAKE_RPC_NOTIFICATION??JSON.stringify(codexContract.notification));if(process.env.FAKE_RPC_PACKET){console.log(process.env.FAKE_RPC_PACKET);return;}result={userAgent:codexContract.version};}
    else if(request.method==='config/read')result={config:mergeConfig(defaults,JSON.parse(process.env.FAKE_CODEX_CONFIG??'{}')),layers:process.env.FAKE_CODEX_LAYERS?JSON.parse(process.env.FAKE_CODEX_LAYERS):layers};
    else if(request.method==='configRequirements/read')result=process.env.FAKE_CODEX_REQUIREMENTS?{requirements:JSON.parse(process.env.FAKE_CODEX_REQUIREMENTS)}:codexContract.requirements;
    else if(request.method==='account/login/start'){result={type:'chatgpt',loginId:'fixture-login',authUrl:'https://auth.openai.com/login?state=nonsecret-fixture'};setTimeout(()=>console.log(JSON.stringify({method:'account/login/completed',params:{loginId:'fixture-login',success:process.env.FAKE_LOGIN==='success'}})),50);}
    else if(request.method==='account/login/cancel')result={};
    else if(request.method==='account/read')result={account:JSON.parse(process.env.FAKE_CODEX_ACCOUNT??'{"type":"chatgpt","email":"fixture@example.invalid","planType":"plus"}'),requiresOpenaiAuth:true};
    else if(request.method==='windowsSandbox/readiness')result={status:process.env.FAKE_CODEX_READINESS??'ready'};
    else if(request.method==='model/list')result={data:JSON.parse(process.env.FAKE_CODEX_MODELS??'[{"id":"fixture-picker-id","model":"fixture-native-default","isDefault":true}]'),nextCursor:null};
    else {console.log(JSON.stringify({id:request.id,error:{code:-32601,message:'unsupported fixture method'}}));return;}
    console.log(JSON.stringify({id:request.id,result}));
  });
  await new Promise(resolve=>rl.once('close',resolve));
  process.exit(0);
}

let stdin = readFileSync(0, "utf8");
const valueAfter = (flag) => {
  const i = args.indexOf(flag);
  return i >= 0 ? args[i + 1] : undefined;
};
async function readFixtureFile(file) {
  // Windows child reads of freshly-written fixture files have returned EPERM; only those read errors are retried.
  for (let attempt = 0; ; attempt++) {
    try { return readFileSync(file, "utf8"); }
    catch (error) {
      if (attempt >= 10 || !["EPERM", "EBUSY"].includes(error.code)) throw error;
      await new Promise((resolve) => setTimeout(resolve, 100));
    }
  }
}
if (vendor === "grok" && valueAfter("--prompt-file")) stdin = await readFixtureFile(valueAfter("--prompt-file"));
const systemPath = valueAfter("--append-system-prompt-file") ?? valueAfter("--system-prompt-file");
const system = vendor === "claude" && systemPath ? await readFixtureFile(systemPath) : "";
const roundMatch = /第(\d+)回（(独立回答|相互確認)）/.exec(stdin);
const round = roundMatch ? Number(roundMatch[1]) : 0;
log({
  args,
  round,
  stdin,
  system,
  outputSchema: valueAfter("--output-schema") ? JSON.parse(readFileSync(valueAfter("--output-schema"), "utf8")) : undefined,
  cwd: process.cwd(),
  cwdFiles: readdirSync(process.cwd()),
  storageEnv: Object.fromEntries(["CODEX_HOME", "CLAUDE_CONFIG_DIR", "GEMINI_CLI_HOME", "GROK_HOME", "TEMP", "TMP"].map((key) => [key, process.env[key]])),
  billingEnv: Object.keys(process.env).filter((k) =>
    /API_KEY$|^ANTHROPIC_|^OPENAI_|^AZURE_OPENAI|^CLAUDE_CODE_USE_|^AWS_BEARER_TOKEN|^CODEX_API_KEY$/i.test(k),
  ),
});

const mode = process.env[`FAKE_MODE_${vendor.toUpperCase()}`] ?? process.env.FAKE_MODE ?? "agree";
const delayMs = Number(process.env.FAKE_DELAY_MS ?? 0) + (vendor === "claude" ? Number(process.env.FAKE_EXTRA_CLAUDE_MS ?? 0) : 0);
const demo = process.env.FAKE_STYLE === "demo";

function finish(text) {
  if(process.env.FAKE_REPLY_RAW)text=process.env.FAKE_REPLY_RAW;
  if(process.env.FAKE_WORKFLOW){
    let reply;try{reply=JSON.parse(text.replace(/^```json\s*|\s*```$/g,''));}catch{reply={message:text};}
    reply.workflow=JSON.parse(process.env.FAKE_WORKFLOW);
    if(process.env.FAKE_CONTROL_MODE==='clarify')reply.clarification={required:true,questions:['必要な成果を選んでください。']};
    text=JSON.stringify(reply);
  }
  if (delayMs > 0 && !finish.delayed) {
    finish.delayed = true;
    setTimeout(() => finish(text), delayMs);
    return;
  }
  if (vendor === "gpt") {
    const out = valueAfter("-o");
    if (out) writeFileSync(out, text, "utf8");
    console.log(JSON.stringify({ type: "thread.started", thread_id: "fake-thread" }));
    console.log(JSON.stringify({ type: "item.completed", item: { id: "item_1", type: "agent_message", text } }));
    console.log(JSON.stringify({ type: "turn.completed", usage: { input_tokens: 10, output_tokens: 5 } }));
  } else if (vendor === "gemini") {
    console.log(JSON.stringify({ response: text, stats: { models: {} } }));
  } else if (vendor === "grok") {
    console.log(JSON.stringify({ text, stopReason: "end_turn", usage: { input_tokens: 10, output_tokens: 5 } }));
  } else {
    console.log(JSON.stringify({ ...claudeContract.success, result: text }));
  }
  process.exit(0);
}

if (mode === "auth_error") {
  if (vendor === "gpt") {
    console.log(JSON.stringify({ type: "error", message: "Not logged in. Please run codex login" }));
    process.exit(1);
  }
  console.log(JSON.stringify({ type: "result", is_error: true, result: "Invalid API key · Please run /login" }));
  process.exit(1);
}
if (mode === "quota_error") {
  console.error("You've hit your usage limit. Try again later.");
  process.exit(1);
}
if (mode === "raw") {
  process.stdout.write(process.env.FAKE_RAW_STDOUT ?? "this is not json\n");
  if (process.env.FAKE_RAW_STDERR) process.stderr.write(process.env.FAKE_RAW_STDERR);
  process.exitCode = Number(process.env.FAKE_EXIT ?? 0);
} else if (mode === "sleep") {
  const child = spawn(process.execPath, ["-e", "setTimeout(() => {}, 120000)"], { stdio: "ignore" });
  log({ childPid: child.pid, selfPid: process.pid });
  setTimeout(() => finish("late"), 120000);
} else if (mode === "plain") {
  finish(`${vendor} plain answer (round ${round})`);
} else if (demo && /# 交互レビュー：(初稿の作成|改訂|レビュー)/.test(stdin)) {
  finish(reviewLoopDemo(stdin));
} else if (["write", "review"].includes(councilStage(stdin))) {
  finish(v3Answer(councilStage(stdin)));
} else if (councilStage(stdin)) {
  finish(councilAnswer(councilStage(stdin)));
} else if (round === 0) {
  finish(
    demo
      ? `${vendor === "gpt" ? "API_1" : "API_2"}です。ご質問について、結論から言うと**まず小さく試す**のが安全です。\n\n1. 範囲を決める\n2. 検証方法を決める\n3. 結果を見て広げる`
      : `${vendor === "gpt" ? "API_1" : "API_2"} single answer: ${stdin.length} chars`,
  );
} else {
  const agreeFrom = Number(process.env.FAKE_AGREE_ROUND ?? 2);
  const agree = mode === "agree" && round >= agreeFrom;
  const questions = process.env.FAKE_QUESTIONS ? [process.env.FAKE_QUESTIONS] : [];
  const demoText = {
    gpt: [
      "本文の要点は「確認してから次へ進む」です。手順は3段階で、各段階の終わりに確認が入ります。例外時の扱いは本文の注記にまとめられています。",
      "図の戻り先は、本文の手順2と一致していると読みます。ただ、例外時の条件は本文の注記にしか書かれていません。図だけを見た人が誤読しないか、確認をお願いします。",
      "API_2の指摘に同意します。注意点として p.8 の注記を明記する案で合意できます。",
    ],
    claude: [
      "図では、条件を満たさない場合に「確認」へ戻る流れが描かれています。戻り先は矢印で示され、本文の手順2に対応します。",
      "本文の要点に同意します。ただし図だけでは、条件を満たさない場合にも次へ進めるように読めます。本文 p.8 の注記を、注意点として明記するべきです。",
      "その整理で合意します。",
    ],
  };
  const demoProposal =
    "**結論：**本文と図の内容は一致しています。\n\n**注意点：**図だけでは、条件を満たさない場合の戻り先が読み取りにくくなっています。本文 p.8 の注記と合わせて確認してください。\n\n1. 通常は「確認 → 次へ」の順に進む\n2. 条件を満たさない場合は、手順2の「確認」へ戻る\n3. 戻る条件は、本文 p.8 の注記にだけ書かれている";
  const reply = {
    message: demo ? demoText[vendor][Math.min(round, 3) - 1] : `${vendor} message round ${round}`,
    proposal: demo ? (agree ? demoProposal : `${vendor === "gpt" ? "API_1" : "API_2"}の推奨（第${round}回）：注記の扱いを明記する`) : `PROPOSAL-${vendor}-r${round}`,
    agree,
    common_ground: demo ? ["本文と図の基本の手順は一致している"] : [`common-${vendor}`],
    open_points: agree ? [] : demo ? [vendor === "gpt" ? "注記が手順2だけに適用されるか" : "注記が全手順に適用されるか"] : [`open-${vendor}-r${round}`],
    questions_for_user: questions,
  };
  // Nonsecret visual-control fixtures. No real provider sees these environment variables.
  if(process.env.FAKE_CONTROL_MODE==='clarify')reply.clarification={required:true,questions:['最初に必要な成果は、学習計画ですか、それとも練習ですか？']};
  if(process.env.FAKE_CONTROL_MODE==='roadmap'){
    if(vendor==='gpt')reply.roadmap={purpose:'本の根拠を確認する',start:'参考資料を探す',goal:'書名と頁を確認して判断する',steps:[{id:'sources',title:'資料を選ぶ',tasks:[{id:'read',title:'頁付き抜粋を読む'}]},{id:'compare',title:'根拠を比較する',tasks:[{id:'assess',title:'違いと未確認を整理する'}]},{id:'decide',title:'判断する',tasks:[{id:'confirm',title:'利用者が結果を確認する'}]}],currentStepId:'sources'};
    if(round>=2)reply.roadmap_reviewed_revision=1;
  }
  if (/仕様書と実装計画|#\s*この協議の目的[^\n]*plan/.test(stdin)) reply.proposal = "# 仕様書\n## 目的\n偽CLIで仕様を確認する。\n## ゴール（完了条件）\n偽CLIの検査が通る。\n## スコープ外\n本番の接続。\n## コンポーネント分割\n1つのモジュール。\n# 実装計画\n## MVP\n小さく実装する。\n## MVP（範囲と合格条件）\n最小の結果を作り、検査に通す。\n## 本実装\n仕上げる。\n## 検証\n偽CLIで検査する。\n## 検証コマンド\nnpm test\n## 担当（PM・サブエージェントとモデル・レビュー担当）\n計画で選んだ担当。\n## リスク\n偽CLIは実AIと異なる。\n## 停止条件（利用者に確認する場面）\n範囲外の変更が必要なとき。\n## レビュー\n独立した担当が確認する。";
  const target=/# 同意対象（アプリ発行・完全版）\n([^\n]+)/.exec(stdin);
  if(target){const candidate=JSON.parse(target[1]);reply.agreement={candidateId:candidate.id,revision:candidate.revision,hash:candidate.hash,decision:agree?'agree':'disagree',blockingIssues:agree?[]:reply.open_points};if(agree)reply.proposal=candidate.body;}
  finish("```json\n" + JSON.stringify(reply, null, 2) + "\n```");
}

/** 3.0.0 first turn (SPEC v3.0 §A3): which round a prompt asks for, from the app's fixed headings. */
function councilStage(text) {
  if (/この回でやること（独立意見）/.test(text)) return "r0";
  if (/この回でやること（採否）/.test(text)) return "r1";
  if (/この回でやること（直し）/.test(text)) return "r2";
  if (/この依頼でやること：実装AI向け指示書を書く/.test(text)) return "write";
  if (/この依頼でやること：指示書を1回だけレビューする/.test(text)) return "review";
  return null;
}
/** 3.0.0 instruction answers (the verification was removed in 3.1.0). */
function v3Answer(stage) {
  const json = (v) => "```json\n" + JSON.stringify(v, null, 2) + "\n```";
  const name = vendor === "gpt" ? "API_1" : "API_2";
  const instruction = "## 目的\n家計簿の入力を1か月続けられるようにする\n## 範囲\n入力画面と保存だけ\n## 触らないもの\n既存のデータと設定\n## 合格条件\n1. 入力した金額と費目を保存できる\n2. アプリを再起動しても入力が残る\n3. 空の入力は保存しない\n## 検査コマンド\nnpm test\n## テストを先に書くこと\n先に3つの合格条件のテストを書き、失敗することを確かめてから実装する\n## 止める条件\n範囲外のファイルを変える必要が出たとき\n## 検証結果の返し方\n検証結果は、テストの出力全文・git diff・変更したファイルの一覧を、要約せずにそのまま貼って返してください。要約だけでは「確認できない」になります。";
  if (stage === "write") return json({ message: `${name}が指示書を書きました。`, instruction, acceptance: ["入力した金額と費目を保存できる", "アプリを再起動しても入力が残る", "空の入力は保存しない"], check_commands: ["npm test"] });
  if (stage === "review") return json({ message: `${name}がレビューしました。直す点はありません。`, verdict: "ok", issues: [], corrected: "", acceptance: [] });
  return null;
}
/** Nonsecret fixture answers for the first turn (SPEC v3.1: round 0 points, round 1 verdicts, round 2 prose). FAKE_STYLE=demo for screenshots. */
function councilAnswer(stage) {
  const other = vendor === "gpt" ? "C" : "G", name = vendor === "gpt" ? "API_1" : "API_2";
  const demoPoints = {
    gpt: [["まず紙とスプレッドシートで1か月試す", "続くかどうかを安く確かめられる"], ["入力は1日1回、夜にまとめる", "毎回入力するより続きやすい"], ["費目は5つまでにする", "細かすぎると記録が止まる"]],
    claude: [["最初は手作業で1か月記録して習慣を確かめる", "アプリ化の前に続くかを見る"], ["レシートの写真だけ先に残す", "入力が遅れても後で戻れる"], ["家族と共有するなら費目は最小限にする", "人によって分け方が違う"]],
  };
  const json = (v) => "```json\n" + JSON.stringify(v, null, 2) + "\n```";
  if (stage === "r0") {
    const points = demo ? demoPoints[vendor].map(([claim, reason]) => ({ claim, reason })) : [{ claim: `${vendor}-common`, reason: "r" }, { claim: `${vendor}-own`, reason: "r" }];
    return `${name}の独立意見です。\n\n` + json({ message: demo ? `${name}の考えです。結論から言うと、まず小さく試して続くかを確かめるのが安全です。` : `${vendor} independent`, points });
  }
  if (stage === "r1") return json({ message: demo ? `${name}の採否です。相手の1つ目は自分の1つ目とほぼ同じなので採用します。` : `${vendor} judgement`, judgements: demo
    ? [{ point: `${other}1`, verdict: "adopt", reason: "" }, { point: `${other}2`, verdict: "conditional", reason: "写真を残す手間が増えない範囲なら" }, { point: `${other}3`, verdict: "reject", reason: "最初から家族共有を前提にすると決めることが増える" }]
    : [{ point: `${other}1`, verdict: "adopt", reason: "" }, { point: `${other}2`, verdict: "reject", reason: "reason" }] });
  return demo
    ? `${name}の直した答えです。相手の判定を受けて、${vendor === "gpt" ? "費目を5つから3つに減らします" : "家族共有は後回しにします"}。納得しない判定はそのまま残します。\n\n## 自分が主導なら\n- 進め方：1か月の試行の結果を見てから作るものを決めます\n- 最初に確かめること：1日の記録にかかる時間\n- やらないこと：最初からアプリを作らない`
    : `${vendor} revised answer\n\n## 自分が主導なら\n- 進め方：${vendor} approach\n- 最初に確かめること：c\n- やらないこと：n`;
}

/** Screenshot-only (FAKE_STYLE=demo) 交互レビュー answers: one important finding, accepted, then resolved. */
function reviewLoopDemo(text) {
  const draft = "## 入力画面（費目3つ）\n- 費目：食費・日用品・その他の3つ\n- 入力：金額と費目だけ。日付は今日を自動で入れる\n- 保存：押すとすぐ一覧に出る\n";
  if (/# 交互レビュー：初稿の作成/.test(text)) return `初稿です。\n<<<DRAFT>>>\n${draft}<<<RESPONSES>>>\n[]\n<<<QUESTIONS>>>\n[]\n<<<END>>>`;
  if (/# 交互レビュー：改訂/.test(text)) return `指摘を反映しました。\n<<<DRAFT>>>\n${draft}- 空の金額では保存ボタンを押せない\n<<<RESPONSES>>>\n[{"id":"R1-1","decision":"accept","reason":"空の入力を防ぐ記述を足しました"}]\n<<<QUESTIONS>>>\n[]\n<<<END>>>`;
  const first = /まだ指摘はありません/.test(text);
  const json = (v) => "```json\n" + JSON.stringify(v, null, 2) + "\n```";
  return "確認しました。\n" + json({ requirements: [{ item: "費目を3つにした入力画面", status: "verified", note: "案に3つの費目がある" }], checks: first ? [] : [{ id: "R1-1", result: "resolved", note: "空の入力を防ぐ記述がある" }], issues: first ? [{ severity: "important", claim: "空の金額で保存できるかが書かれていない", suggestion: "空の金額では保存できないことを書く", location: "保存" }] : [], questions: [] });
}
