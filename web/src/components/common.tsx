import { useEffect, useRef, useState, type ReactNode } from "react";
import type { SourceRef, Vendor } from "../../../shared/types.ts";
import { formatDateTime, formatTime, vendorName } from "../lib/format.ts";
import { IconCheck, IconCopy, IconFile } from "./icons.tsx";

/**
 * Round vendor avatar. `role="lead"` is the filled color with a ring (主導), `role="peer"` is the
 * light tint with a colored outline (確認役); without a role the avatar is plain filled.
 */
export function VendorBadge({ vendor, size = "md", role }: { vendor: Vendor; size?: "xs" | "sm" | "md" | "lg" | "xl"; role?: "lead" | "peer" }) {
  return (
    <span className={`badge badge-${vendor} badge-${size}${role ? ` is-${role}` : ""}`} aria-hidden="true">
      {{ gpt: "1", claude: "2" }[vendor]}
    </span>
  );
}

/** "主導" / "確認役" style pill in the vendor's color. */
export function RolePill({ vendor, role, children }: { vendor: Vendor; role: "lead" | "peer"; children: ReactNode }) {
  return <span className={`role-pill role-${role} role-${vendor}`}>{children}</span>;
}

export function Time({ iso, className }: { iso: string | null | undefined; className?: string }) {
  if (!iso) return null;
  return (
    <time className={className} dateTime={iso} title={formatDateTime(iso)}>
      {formatTime(iso)}
    </time>
  );
}

export function VendorName({ vendor, tinted = false }: { vendor: Vendor; tinted?: boolean }) {
  return <span className={tinted ? `vendor-ink-${vendor} strong` : undefined}>{vendorName(vendor)}</span>;
}

export function SourceChips({ sources }: { sources: SourceRef[] | undefined }) {
  if (!Array.isArray(sources) || sources.length === 0) return null;
  return (
    <ul className="chips" aria-label="出典">
      {sources.map((source, index) => (
        <li key={`${source.filePath}-${source.page}-${index}`} className="chip" title={source.filePath}>
          <IconFile size={13} />
          <span>
            {source.title} · p.{source.page}
          </span>
        </li>
      ))}
    </ul>
  );
}

export async function copyText(text: string): Promise<boolean> {
  try {
    await navigator.clipboard.writeText(text);
    return true;
  } catch {
    const area = document.createElement("textarea");
    area.value = text;
    area.setAttribute("readonly", "");
    area.style.position = "fixed";
    area.style.opacity = "0";
    document.body.appendChild(area);
    area.select();
    let ok = false;
    try {
      ok = document.execCommand("copy");
    } catch {
      ok = false;
    }
    area.remove();
    return ok;
  }
}

/** Icon button that copies `text` and briefly confirms with a check mark. */
export function CopyButton({ text, label = "コピー", withText = false }: { text: string; label?: string; withText?: boolean }) {
  const [state, setState] = useState<"idle" | "done" | "failed">("idle");
  const timer = useRef<number | undefined>(undefined);
  useEffect(() => () => window.clearTimeout(timer.current), []);
  const onClick = async () => {
    const ok = await copyText(text);
    setState(ok ? "done" : "failed");
    window.clearTimeout(timer.current);
    timer.current = window.setTimeout(() => setState("idle"), 1600);
  };
  const status = state === "done" ? "コピーしました" : state === "failed" ? "コピーできませんでした" : "";
  return (
    <button type="button" className={withText ? "btn btn-quiet btn-sm" : "icon-btn"} onClick={onClick} aria-label={withText ? undefined : label} title={label}>
      {state === "done" ? <IconCheck size={16} /> : <IconCopy size={16} />}
      {withText && <span>{state === "done" ? "コピーしました" : label}</span>}
      <span className="sr-only" aria-live="polite">
        {status}
      </span>
    </button>
  );
}

export function InlineError({ message, id }: { message: string | null | undefined; id?: string }) {
  if (!message) return null;
  return (
    <p className="inline-error" role="alert" id={id}>
      {message}
    </p>
  );
}

export function Tag({ children, tone = "neutral" }: { children: ReactNode; tone?: "neutral" | Vendor | "outline" | "danger" }) {
  return <span className={`tag tag-${tone}`}>{children}</span>;
}

/** Track a CSS media query (e.g. the narrow layout breakpoint). */
export function useMediaQuery(query: string): boolean {
  const [matches, setMatches] = useState(() => window.matchMedia(query).matches);
  useEffect(() => {
    const list = window.matchMedia(query);
    const update = () => setMatches(list.matches);
    update();
    list.addEventListener("change", update);
    return () => list.removeEventListener("change", update);
  }, [query]);
  return matches;
}
