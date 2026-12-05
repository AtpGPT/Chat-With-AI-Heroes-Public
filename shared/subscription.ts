export type SubscriptionVendor = 'gpt' | 'claude';
export type SubscriptionWindow = {
  id: string;
  label: string;
  usedPercent: number | null;
  remainingPercent: number | null;
  durationMins: number | null;
  resetsAt: number | null; // Unix milliseconds, never an inferred deadline.
};
export type SubscriptionSnapshot = {
  vendor: SubscriptionVendor;
  status: 'unrequested' | 'ready' | 'unavailable' | 'unsupported' | 'disabled';
  detail: string;
  fetchedAt: number | null;
  attemptedAt: number | null;
  nextRefreshAt: number;
  refreshing: boolean;
  windows: SubscriptionWindow[];
};
export const SUBSCRIPTION_LINKS = {
  gpt: 'https://chatgpt.com/codex/settings/usage',
  claude: 'https://claude.ai/settings/usage',
} as const;
export const SUBSCRIPTION_STALE_MS = 5 * 60_000;
