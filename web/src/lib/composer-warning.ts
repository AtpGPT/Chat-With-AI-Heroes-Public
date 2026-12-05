import type { Vendor } from "../../../shared/types.ts";
import { displayVendorLabel as vendorLabel } from "../../../shared/providers.ts";

/**
 * 4.0.2 B-1: why the composer cannot send. An @ to an AI that is OFF says it is OFF (before 4.0.2 it said the key was
 * missing, which sent the user to the wrong screen). An AI that is ON but has no key still says the key is missing.
 */
export function composerBlockedMessage(o: { onVendors: Vendor[]; enabledVendors: Vendor[]; isReview: boolean; target: Vendor | null }): string {
  if (o.onVendors.length < 1) return "使えるAIがありません。左の「このアプリで使う」で1つ以上ONにしてください。";
  if (o.isReview && o.onVendors.length < 2) return "交互レビューを続けるには、APIキー1とAPIキー2の両方をONにしてください。";
  if (o.target && !o.onVendors.includes(o.target)) return `${vendorLabel(o.target)}はOFFです。左の「このアプリで使う」でONにすると送れます。`;
  return "送り先のAIのAPIキーが未設定です。「AI接続」で設定してください。";
}

/** 4.0.2 B-1: the line under the box for an @ to an AI that is OFF (instead of "この1通だけ…へ送ります"). */
export const offTargetCaption = (target: Vendor): string => `${vendorLabel(target)}はOFFなので、この1通は送りません（AIは呼びません）。`;
