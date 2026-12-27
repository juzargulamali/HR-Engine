"use client";

import { useEffect, useId, useLayoutEffect, useRef } from "react";
import { X } from "lucide-react";
import { InfoHint } from "@/components/ui/info-hint";

/**
 * Accessible modal built on the native <dialog> element (focus trapping, Escape to close and inertness of the page
 * behind are handled by the browser). Rendered only while `open`, so its form state resets each time it is opened.
 * It is a child of whatever opened it (a table cell, a menu), so it takes that element's text rules; `whitespace-normal` stops a
 * "do not wrap" cell from making the dialog's text run out of its box.
 */
export function Modal({ open, onClose, title, description, help, children, size = "default" }: { open: boolean; onClose: () => void; title: string; description?: string; /** Longer optional explanation: sits behind an ⓘ beside the title. */ help?: React.ReactNode; children: React.ReactNode; size?: "default" | "wide" | "xl" }) {
  const ref = useRef<HTMLDialogElement>(null);
  const titleId = useId();
  // The element that really had focus when the dialog opened (not one found by label or href, so two identical triggers each get their own focus back).
  // The dialog is unmounted as soon as `open` is false, which skips the browser's own focus restore, so it is done here.
  const opener = useRef<HTMLElement | null>(null);
  useLayoutEffect(() => {
    if (!open) return undefined;
    const active = document.activeElement;
    opener.current = active instanceof HTMLElement && active !== document.body ? active : null;
    return () => {
      const el = opener.current;
      opener.current = null;
      if (el && el.isConnected) el.focus();
    };
  }, [open]);
  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    if (open && !el.open) {
      el.showModal();
      // A native modal gives first focus to the first focusable element. When that is a help icon, its hint opens on focus and
      // covers the first control, so the first click would only dismiss it. Put focus on the dialog itself in that case.
      if (document.activeElement?.closest("[data-help-for]")) el.focus();
    }
    if (!open && el.open) el.close();
  }, [open]);
  if (!open) return null;
  return (
    <dialog
      ref={ref}
      onClose={onClose}
      onClick={(e) => {
        if (e.target === ref.current) onClose();
      }}
      aria-labelledby={titleId}
      tabIndex={-1}
      className={`m-auto whitespace-normal rounded-xl border border-border bg-card p-0 text-left text-card-foreground shadow-xl backdrop:bg-black/50 backdrop:backdrop-blur-[2px] ${size === "xl" ? "w-[min(60rem,calc(100vw-2rem))]" : size === "wide" ? "w-[min(44rem,calc(100vw-2rem))]" : "w-[min(32rem,calc(100vw-2rem))]"}`}
    >
      <div className="flex items-start justify-between gap-4 border-b border-border px-5 py-4">
        <div className="min-w-0">
          <h2 id={titleId} className="break-words font-heading text-base font-semibold">{title}{help ? <InfoHint label={title} className="ml-1.5">{help}</InfoHint> : null}</h2>
          {description ? <p className="mt-1 break-words text-sm text-muted-foreground">{description}</p> : null}
        </div>
        <button type="button" onClick={onClose} aria-label="Close" className="-m-1 flex h-10 w-10 shrink-0 items-center justify-center rounded-md text-muted-foreground hover:bg-secondary hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring">
          <X className="h-4 w-4" aria-hidden />
        </button>
      </div>
      <div className="max-h-[75vh] overflow-y-auto break-words px-5 py-4">{children}</div>
    </dialog>
  );
}
