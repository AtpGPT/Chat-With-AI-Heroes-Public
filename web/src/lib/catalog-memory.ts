// 3.0.1 U-05: the last ready model list per AI, kept in this browser only for the reasoning warning (never for a send check).
import type { ModelCatalog } from "../../../shared/models.ts";
import type { Vendor } from "../../../shared/types.ts";
import { readStored, writeStored } from "./storage.ts";

const key = (v: Vendor) => `t3p.lastModelList.${v}`;

export function rememberCatalog(v: Vendor, catalog: ModelCatalog | null | undefined): void {
  if (catalog?.status === "ready" && catalog.choices.length) writeStored(key(v), catalog);
}

export function rememberedCatalog(v: Vendor): ModelCatalog | null {
  const c = readStored<ModelCatalog | null>(key(v), null);
  return c && c.status === "ready" && Array.isArray(c.choices) ? c : null;
}
