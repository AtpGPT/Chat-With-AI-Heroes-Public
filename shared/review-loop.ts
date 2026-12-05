/**
 * 交互レビューモード（REVIEW-LOOP-SPEC v1.0）の型と定数。サーバーと画面で共有する。
 * Node固有のimportを持たない。実行時コードは定数と、呼び出し上限を数える純粋関数1つだけ。
 */
import type { ReasoningEffort } from './models.ts';

export type ReviewVendor = 'gpt' | 'claude';
export type ReviewRole = { vendor: ReviewVendor; model: string; reasoningEffort: ReasoningEffort };
export type ReviewPreset = { id: string; name: string; author: ReviewRole; reviewer: ReviewRole; maxCycles: 1 | 2 | 3 };
export type ReviewStart = 'ai_draft' | 'user_draft';
export type IssueSeverity = 'critical' | 'important' | 'minor';
export type IssueStatus = 'open' | 'accepted' | 'rejected' | 'resolved' | 'withdrawn' | 'disputed';
export type ReviewIssue = {
  /** アプリが採番: "R{reviewNo}-{n}" */
  id: string;
  severity: IssueSeverity;
  claim: string;
  suggestion: string;
  location: string;
  raisedInReview: number;
  status: IssueStatus;
  authorResponses: Array<{ revision: number; decision: 'accept' | 'reject'; reason: string }>;
  reviewerChecks: Array<{ reviewNo: number; result: 'resolved' | 'still_open' | 'withdrawn'; note: string }>;
};
export type RequirementCheck = { item: string; status: 'verified' | 'unverified' | 'violated'; note: string };
export type ReviewStopReason = 'reviewer_satisfied' | 'cycle_limit' | 'disputed' | 'awaiting_user' | 'format_unreadable' | 'error' | 'stopped' | 'draft_too_long';
export type ReviewDraft = { revision: number; author: ReviewVendor | 'user'; body: string; hash: string; messageId: string };
export type ReviewLoopState = {
  formatVersion: 1;
  /** 送信時点のスナップショット。後で設定が変わっても書き換えない。 */
  preset: ReviewPreset;
  start: ReviewStart;
  /** 「この最終案を土台に続ける」の元turn。 */
  baseTurnId: string | null;
  drafts: ReviewDraft[];
  issues: ReviewIssue[];
  /** 最新レビューの要件確認。 */
  requirements: RequirementCheck[];
  /** 実施したレビュー回数。 */
  reviews: number;
  /** 完了した往復数。 */
  cycles: number;
  /** このturnでのAI呼び出し数。 */
  calls: number;
  /** 開始時に確定する呼び出し上限（§6.3）。 */
  maxCalls: number;
  /** 利用者への未回答の質問（必須。回答待ちで止まる）。 */
  questions: string[];
  /** 任意の質問（SPEC §40.2）。止まらず、最終案と一緒に示す。古い記録には無い。 */
  optionalQuestions?: string[];
  stopReason: ReviewStopReason | null;
  /** 最新レビューが読んだ版。最終案が未レビューかを判定する（v1.0で追加、§13）。 */
  reviewedRevision?: number;
};

/** turn.result の形（§6.4）。 */
export type ReviewLoopResult = {
  kind: 'review_loop';
  reason: ReviewStopReason;
  finalRevision: number;
  finalHash: string | null;
  finalDraft: string;
  openBlocking: number;
  disputed: number;
  minor: number;
  calls: number;
};

/** 送信APIの review 欄（§4.2）。 */
export type ReviewSubmit = {
  presetId: string;
  author: ReviewRole;
  reviewer: ReviewRole;
  maxCycles: number;
  start: ReviewStart;
  baseTurnId?: string | null;
};

export const REVIEW_VENDORS: readonly ReviewVendor[] = ['gpt', 'claude'];
export const REVIEW_MAX_DRAFT_CHARS = 20000;
export const REVIEW_MAX_TEXT_CHARS = 2000;
export const REVIEW_MAX_ISSUES = 30;
export const REVIEW_MAX_QUESTIONS = 10;
export const REVIEW_MAX_REQUIREMENTS = 30;
export const REVIEW_MAX_PRESETS = 12;
export const REVIEW_PRESET_NAME_MAX = 40;
/** Claude CLI が受け付ける推論レベル（既存の validateCliSettings と同じ）。 */
export const CLAUDE_REVIEW_EFFORTS = ['low', 'medium', 'high', 'xhigh', 'max'] as const;

export const DEFAULT_REVIEW_PRESETS: readonly ReviewPreset[] = [
  { id: 'light', name: '軽い相談', author: { vendor: 'gpt', model: '', reasoningEffort: 'low' }, reviewer: { vendor: 'claude', model: '', reasoningEffort: 'low' }, maxCycles: 1 },
  { id: 'design', name: '仕様・設計', author: { vendor: 'claude', model: '', reasoningEffort: 'high' }, reviewer: { vendor: 'gpt', model: '', reasoningEffort: 'high' }, maxCycles: 2 },
  { id: 'research', name: '調査・事実確認', author: { vendor: 'gpt', model: '', reasoningEffort: 'medium' }, reviewer: { vendor: 'claude', model: '', reasoningEffort: 'high' }, maxCycles: 2 },
  { id: 'custom', name: 'カスタム', author: { vendor: 'gpt', model: '', reasoningEffort: '' }, reviewer: { vendor: 'claude', model: '', reasoningEffort: '' }, maxCycles: 2 },
];
export const DEFAULT_REVIEW_PRESET_ID = 'light';

export const REVIEW_STOP_LABELS: Record<ReviewStopReason, string> = {
  reviewer_satisfied: 'レビュー担当の重大指摘が無くなったため終了',
  cycle_limit: '往復上限に達したため終了',
  disputed: '残った重大指摘が両担当で対立したため終了',
  awaiting_user: '利用者への質問があるため終了（回答は「この最終案を土台に続ける」で送ります）',
  format_unreadable: 'AIの回答形式を読めなかったため終了',
  error: 'AI呼び出しが失敗したため終了',
  stopped: '停止操作またはAIのOFFにより終了',
  draft_too_long: '案が20,000文字を超えたため終了',
};

/**
 * §6.3：AI初稿なら1、初回レビュー1、往復ごとに改訂1＋再レビュー1。
 * 「この最終案を土台に続ける」は、初稿の代わりに作成担当が利用者の追加指示・回答を反映する改訂1回から始める（SPEC §39.3）。
 */
export function reviewMaxCalls(start: ReviewStart, maxCycles: number, continued = false): number {
  return (start === 'ai_draft' || continued ? 1 : 0) + 1 + 2 * maxCycles;
}
