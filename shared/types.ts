/**
 * Data shapes shared by the server and the web UI. No runtime code and no Node-specific imports.
 */

/**
 * 4.0.0：2つのAIの「枠」。内部の識別子は 3.x との互換のため gpt／claude のまま残し、
 * 画面では gpt＝API_1、claude＝API_2 と表示する（shared/providers.ts）。中身の接続先とモデルは設定で選ぶ。
 */
export type Vendor = "gpt" | "claude";
/** 4.0.0：枠に差し込む API の接続先。openai は未検証（試験用のキーがない）。 */
export type ApiProvider = "anthropic" | "openai";
export type ImplementationAssignment = { vendor: "gpt" | "claude"; model: string; implementerModel: string; testerModel: string; reviewer: "gpt" | "claude"; reviewerModel: string; reasoningEffort?:import('./models.ts').ReasoningEffort; reviewerReasoningEffort?:import('./models.ts').ReasoningEffort };
/** review = 交互レビュー（REVIEW-LOOP-SPEC v1.0）。DB v4 で追加。 */
export type Mode = "single" | "multi" | "review";
export type Purpose = "discuss" | "plan";
export type TurnStatus = "running" | "done" | "error" | "stopped";
export type Outcome = "answered" | "agreed" | "no_agreement" | "stopped" | "finished" | "awaiting_user";
export type Author = "user" | Vendor | "system";
export type Recipient = "user" | Vendor | "both";
export type MessageKind =
  | "user"
  | "answer"
  | "independent"
  | "shared"
  | "exchange"
  | "conclusion"
  | "no_agreement"
  | "error"
  | "notice"
  | "draft"
  | "review"
  | "revision"
  | "review_summary"
  /** 3.0.0 first turn (SPEC v3.0 §A3): one AI's answer in one round, and the app's tally of the turn. */
  | "council_round"
  | "council_result"
  /** 3.0.0 実装AI向け指示書 (SPEC v3.0 §A6): the lead's draft, the other AI's single review, the app's result. */
  | "instruction_draft"
  | "instruction_review"
  | "instruction_result"
  /** 3.0.x 検証結果の解析 (SPEC v3.0 §A7). Removed in 3.1.0 (SPEC v3.1 D31-01); old records are shown read-only. */
  | "verify_submission"
  | "verify_judgement"
  | "verify_result"
  | "verify_fix";

export type TurnError = { kind: string; message: string; vendor?: Vendor; detail?: string };

export type Conversation = { id: string; title: string; createdAt: string; updatedAt: string };

export type Turn = {
  /** Send-time opt-in snapshot. Missing on old records means no web search. */
  webSearch?: import('./web-search.ts').TurnWebSearch;
  id: string;
  conversationId: string;
  seq: number;
  text: string;
  mode: Mode;
  lead: Vendor;
  participants: Vendor[];
  implementation: ImplementationAssignment | null;
  /** Single turns: the only recipient (the lead, or a one-time @mention). Null for Multi. */
  target: Vendor | null;
  purpose: Purpose;
  useKnowledge: boolean;
  status: TurnStatus;
  outcome: Outcome | null;
  maxRounds: number;
  roundsDone: number;
  error: TurnError | null;
  result: unknown;
  createdAt: string;
  updatedAt: string;
  /** Set by the conversation API: a 3.0.0 first turn (no lead). A Multi turn without `v3` is a 2.17.x record. */
  council?: boolean;
  /** Set by the conversation API for the 3.0.0 turns that use mode multi: first turn, instruction, verification. */
  v3?: "council" | "instruction" | "verify";
};

/**
 * A reply in the JSON shape the app asks for. 3.0.0 asks only for message, questions and clarification;
 * old 2.17.x replies may carry more fields (votes, workflow, roadmap, summary), which are kept but not used.
 */
export type CouncilReplyData = {
  message: string;
  proposal: string;
  agree: boolean;
  commonGround: string[];
  openPoints: string[];
  questions: string[];
  parseFallback: boolean;
  clarification?: { required: boolean; questions: string[] } | null;
};

export type SourceRef = { label: string; title: string; page: number; filePath: string };

export type Message = {
  id: string;
  conversationId: string;
  turnId: string | null;
  seq: number;
  round: number;
  author: Author;
  recipient: Recipient;
  kind: MessageKind;
  body: string;
  /**
   * user:        { mode, lead, target, oneTime, useKnowledge, purpose, sources?: PromptSource[] }
   * answer:      { model, sources: SourceRef[] }
   * independent/exchange: { reply: CouncilReplyData, model, sources?: SourceRef[] }
   * conclusion:  { round, purpose, proposedBy, agreedAt: {gpt, claude}, commonGround, questions }
   * no_agreement:{ round, purpose, proposals: {gpt, claude}, openPoints: {gpt[], claude[]}, commonGround: {gpt[], claude[]}, questions }
   * error:       { vendor, kind, detail, exitCode }
   */
  data: any;
  createdAt: string;
};

export type Run = {
  id: string;
  turnId: string;
  vendor: Vendor;
  model: string | null;
  round: number;
  status: "running" | "ok" | "error" | "stopped";
  errorKind: string | null;
  exitCode: number | null;
  stderrTail: string | null;
  usage: unknown;
  /** Null on historical records; never infer provider-reported models from old settings. */
  observation?: import('./provider-call.ts').ProviderCallObservation | null;
  startedAt: string;
  finishedAt: string | null;
};

/** 4.0.0：1つの枠（API_1／API_2）の設定。名前は 3.x との互換で CliSettings のまま。APIキーはここに入れない。 */
export type CliSettings = {
  enabled: boolean;
  provider: ApiProvider;
  model: string;
  /** 1回の呼び出しで受け取る出力の上限トークン数（費用の上限にもなる）。 */
  maxOutputTokens: number;
  /** 4.0.0 では API に送らない（3.x の設定との互換で残す）。 */
  reasoningEffort?: import('./models.ts').ReasoningEffort;
};

export type Settings = {
  webSearch: import('./web-search.ts').WebSearchSettings;
  ui: { theme: "dark" | "light" };
  port: number;
  cli: {
    gpt: CliSettings;
    claude: CliSettings;
    timeoutSec: number;
    /** 4.0.0：APIキーのファイル（`API_1=...`／`API_2=...` の行）。空ならデータフォルダーの api-keys.txt。 */
    keyFile: string;
  };
  council: {
    maxRounds: number;
    continueRounds: number;
    historyChars: number;
  };
  kit: {
    allowedRoots: string[];
  };
  /** 交互レビューのプリセット（REVIEW-LOOP-SPEC §3.4）。 */
  reviewLoop: {
    presets: import('./review-loop.ts').ReviewPreset[];
    defaultPresetId: string;
  };
  /** SPEC v3.0 §A6: Markdown/ZIP export. Older settings files without it read the default. */
  export: { logSplitChars: number };
};

/** 4.0.0：ok＝キーあり、no_key＝キーのファイルに枠のキーがない。旧値は古い記録のために残す。 */
export type AuthState = "ok" | "no_key" | "not_logged_in" | "billing_risk" | "unknown" | "cli_missing" | "error";

export type AuthStatus = {
  vendor: Vendor;
  state: AuthState;
  method: string | null;
  version: string | null;
  detail: string;
  checkedAt: string;
};

export type AppState = {
  legacyKeyFile?: string | null;
  version: string;
  platform: string;
  dataDir: string;
  settings: Settings;
  auth: Partial<Record<Vendor, AuthStatus>>;
};

export type ConversationDetail = {
  /** The lead the user chose after a first turn (SPEC v3.0 D3-02); null until chosen. Turns after it are 交互レビュー. */
  lead?: Vendor | null;
  /** Work folder the AIs may read in this conversation (SPEC §34.2). */
  conversation: Conversation;
  turns: Turn[];
  messages: Message[];
  runs: Run[];
};

export type ApiError = { error: string; code: string };
