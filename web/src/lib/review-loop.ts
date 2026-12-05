import type { Vendor } from "../../../shared/types.ts";
import { reviewMaxCalls } from "../../../shared/review-loop.ts";
import { vendorName } from "./format.ts";

/** 「この最終案を土台に続ける」: the 交互レビュー turn and the revision the next send continues from. */
export type ReviewBase = { turnId: string; revision: number };

/**
 * SPEC v3.1 D31-06: a 交互レビュー is always the chosen lead's. The lead writes (or revises the carried draft), the other AI
 * reviews, up to the default preset's cycles; the models are the ones chosen in the settings.
 */
export function leadReviewCaption(lead: Vendor, peer: Vendor, maxCycles: number, continued: boolean): string {
  const calls = reviewMaxCalls(continued ? "user_draft" : "ai_draft", maxCycles, continued);
  return `${vendorName(lead)}が${continued ? "直し" : "書き"}、${vendorName(peer)}が指摘し、${vendorName(lead)}が直します（最大${maxCycles}往復）。AIを最大${calls}回呼びます。終了の判断はアプリ、採用はあなたが行います。鍵・トークンに見える文字は伏せ字にしてから送ります。`;
}
