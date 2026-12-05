import { useEffect, useId, useLayoutEffect, useRef, useState, type ReactNode } from "react";

/**
 * A small chip that opens a panel above it (or below when there is no room).
 * Escape or a click outside closes it and returns focus to the chip.
 */
export function Popover({ label, trigger, children, className = "chip", panelClassName = "", disabled = false, title, keepMounted = false }: { label: string; trigger: ReactNode; children: ReactNode | ((close: () => void) => ReactNode); className?: string; panelClassName?: string; disabled?: boolean; title?: string; /** Keep the panel's state (e.g. an unapplied model choice) while it is closed. */ keepMounted?: boolean }) {
  const [open, setOpen] = useState(false);
  const [below, setBelow] = useState(false);
  const [shift, setShift] = useState(0);
  const [maxHeight, setMaxHeight] = useState<number | undefined>(undefined);
  const wrap = useRef<HTMLSpanElement>(null);
  const button = useRef<HTMLButtonElement>(null);
  const panel = useRef<HTMLDivElement>(null);
  const id = useId();
  const close = () => {
    setOpen(false);
    button.current?.focus();
  };

  useEffect(() => {
    if (!open) return;
    const onDown = (event: PointerEvent) => {
      if (!wrap.current?.contains(event.target as Node)) setOpen(false);
    };
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        event.stopPropagation();
        close();
      }
    };
    document.addEventListener("pointerdown", onDown);
    document.addEventListener("keydown", onKey);
    return () => {
      document.removeEventListener("pointerdown", onDown);
      document.removeEventListener("keydown", onKey);
    };
  }, [open]);

  useLayoutEffect(() => {
    if (!open || !button.current || !panel.current) return;
    const rect = button.current.getBoundingClientRect();
    // Open toward the side with more room, and never taller than that room (the panel scrolls inside).
    // Scrolling ancestors clip the panel, so measure the room inside the nearest ones as well as the window.
    let top = 0;
    let bottom = window.innerHeight;
    for (let el = wrap.current?.parentElement; el; el = el.parentElement) {
      const overflow = getComputedStyle(el).overflowY;
      if (overflow === "auto" || overflow === "scroll" || overflow === "hidden") {
        const box = el.getBoundingClientRect();
        top = Math.max(top, box.top);
        bottom = Math.min(bottom, box.bottom);
      }
    }
    const above = rect.top - top - 16;
    const beneath = bottom - rect.bottom - 16;
    const openBelow = panel.current.scrollHeight > above && beneath > above;
    setBelow(openBelow);
    setMaxHeight(Math.max(160, Math.floor(openBelow ? beneath : above)));
    // Keep the panel inside the window horizontally (it is anchored to the chip's left edge).
    const margin = 8;
    const width = panel.current.offsetWidth;
    const overflow = rect.left + width - (window.innerWidth - margin);
    setShift(overflow > 0 ? Math.min(overflow, Math.max(0, rect.left - margin)) : 0);
    panel.current.querySelector<HTMLElement>("button, select, input, [tabindex]")?.focus({ preventScroll: true });
  }, [open]);

  return (
    <span className="popover-wrap" ref={wrap}>
      <button ref={button} type="button" className={className} aria-haspopup="dialog" aria-expanded={open} aria-controls={open ? id : undefined} aria-label={label} title={title ?? label} disabled={disabled} onClick={() => setOpen(!open)}>
        {trigger}
      </button>
      {(open || keepMounted) && (
        <div ref={panel} id={id} role="dialog" aria-label={label} hidden={!open} className={`popover${below ? " is-below" : ""} ${panelClassName}`} style={{ ...(shift ? { left: -shift } : {}), ...(maxHeight ? { maxHeight } : {}) }}>
          {typeof children === "function" ? children(close) : children}
        </div>
      )}
    </span>
  );
}
