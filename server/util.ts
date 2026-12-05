import { randomUUID, createHash } from "node:crypto";

import type { Vendor } from "../shared/types.ts";

export type { Vendor };
export { VENDORS, DEFAULT_PAIR, peerOf, vendorLabel, isVendor } from "../shared/providers.ts";

export function newId(): string {
  return randomUUID();
}

/** UTC ISO 8601 with milliseconds, the only time format stored. */
export function nowIso(): string {
  return new Date().toISOString();
}

export function sha256(text: string | Uint8Array): string {
  return createHash("sha256").update(text).digest("hex");
}


/** Keep the last `max` characters, marking that the head was cut. */
export function tail(text: string, max: number): string {
  return text.length <= max ? text : "…" + text.slice(text.length - max);
}

/** Keep the first `max` characters, marking that the end was cut. */
export function head(text: string, max: number): string {
  return text.length <= max ? text : text.slice(0, max) + "…";
}

export function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}
