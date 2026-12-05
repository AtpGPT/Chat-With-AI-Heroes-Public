import { displayVendorLabel as vendorLabel } from "../../../shared/providers.ts";
import type { Vendor } from "../../../shared/types.ts";

// All times are stored as UTC ISO strings and shown in the viewer's own time zone.
const TIME = new Intl.DateTimeFormat("ja-JP", { hour: "2-digit", minute: "2-digit", second: "2-digit", hourCycle: "h23" });
const HOUR_MINUTE = new Intl.DateTimeFormat("ja-JP", { hour: "2-digit", minute: "2-digit", hourCycle: "h23" });
const DATE = new Intl.DateTimeFormat("ja-JP", { year: "numeric", month: "numeric", day: "numeric", weekday: "short" });

function valid(iso: string | null | undefined): Date | null {
  if (!iso) return null;
  const date = new Date(iso);
  return Number.isNaN(date.getTime()) ? null : date;
}

function parts(format: Intl.DateTimeFormat, date: Date): Record<string, string> {
  const out: Record<string, string> = {};
  for (const part of format.formatToParts(date)) out[part.type] = part.value;
  return out;
}

export const timeZoneLabel: string = (() => {
  try {
    return new Intl.DateTimeFormat("ja-JP", { timeZoneName: "long" }).formatToParts(new Date()).find((p) => p.type === "timeZoneName")?.value ?? "";
  } catch {
    return "";
  }
})();

/** 16:42:04 */
export function formatTime(iso: string | null | undefined): string {
  const date = valid(iso);
  return date ? TIME.format(date) : "";
}

/** 2026年10月9日（金） */
export function formatDate(iso: string | null | undefined): string {
  const date = valid(iso);
  if (!date) return "";
  const p = parts(DATE, date);
  return `${p.year}年${p.month}月${p.day}日（${p.weekday}）`;
}

/** 2026年10月9日（金） 16:42:04 日本標準時 — used for tooltips. */
export function formatDateTime(iso: string | null | undefined): string {
  const date = valid(iso);
  if (!date) return "";
  return `${formatDate(iso)} ${TIME.format(date)}${timeZoneLabel ? " " + timeZoneLabel : ""}`;
}

/** Today: 16:42 / otherwise 2026年10月8日（木） 16:42 */
export function formatWhen(iso: string | null | undefined): string {
  const date = valid(iso);
  if (!date) return "";
  return dateKey(iso!) === dateKey(new Date().toISOString()) ? HOUR_MINUTE.format(date) : `${formatDate(iso)} ${HOUR_MINUTE.format(date)}`;
}

/** Local calendar day, for date separators. */
export function dateKey(iso: string): string {
  const date = new Date(iso);
  return `${date.getFullYear()}-${date.getMonth() + 1}-${date.getDate()}`;
}

export function vendorName(vendor: Vendor): string {
  return vendorLabel(vendor);
}

export function otherVendor(vendor: Vendor): Vendor {
  return vendor === "gpt" ? "claude" : "gpt";
}

export function formatNumber(value: number): string {
  return value.toLocaleString("ja-JP");
}
