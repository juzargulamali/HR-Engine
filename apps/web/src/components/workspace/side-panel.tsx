"use client";

import { useEffect, useRef } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { ExternalLink, X } from "lucide-react";
import { confirmDiscard } from "./unsaved";

/**
 * Record details beside the list. The record is chosen by an `open` parameter in the URL, so the list behind it (filters, sort,
 * scroll position) is exactly as it was, the browser's Back button closes the panel, and the address can be shared. The record's
 * own full page stays available through "Open full page". Closing, or opening another record, first asks about unsaved edits.
 *
 * On a phone it takes the whole screen (a narrow drawer would be cramped); from the large breakpoint up it is a column on the right.
 */
export function SidePanel({ title, subtitle, closeHref, fullPageHref, children }: { title: string; subtitle?: string; closeHref: string; fullPageHref?: string; children: React.ReactNode }) {
  const router = useRouter();
  const headingRef = useRef<HTMLHeadingElement>(null);
  const opener = useRef<HTMLElement | null>(null);
  const panelRef = useRef<HTMLElement>(null);

  const close = () => {
    if (!confirmDiscard()) return;
    router.push(closeHref, { scroll: false });
  };

  useEffect(() => {
    // The element itself is stored (never matched by href), so two links to the same record each get focus back correctly.
    const active = document.activeElement;
    opener.current = active instanceof HTMLElement && active !== document.body ? active : null;
    headingRef.current?.focus();
    return () => {
      const el = opener.current;
      if (el && el.isConnected) el.focus({ preventScroll: true });
    };
  }, []);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== "Escape" || e.defaultPrevented) return;
      // A dialog opened from the panel (hold, close as won…) handles its own Escape.
      if (document.querySelector("dialog[open]")) return;
      // An open "..." menu closes first: Escape must not also close the panel the menu sits in.
      if (document.querySelector('[role="menu"]:not([inert])')) return;
      close();
    };
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
    // eslint-disable-next-line react-hooks/exhaustive-deps -- `close` only reads the router and the module-level store
  }, [closeHref]);

  // Keyboard containment. On a phone the panel covers the page; from the large breakpoint it floats over the right of the list. In both,
  // Tab and Shift+Tab must stay on the panel's own controls: the list behind it is partly hidden, and focus must never land on a control
  // the person cannot see. The list stays usable by mouse; Escape (or Close) returns to the control that opened the panel.
  // Plain keydown/focusin handling: no positive tabindex, no `inert` on the page, and not reliant on aria-modal (which is "false" here).
  useEffect(() => {
    const panel = panelRef.current;
    if (!panel) return;
    let direction = 0; // set by a Tab press, cleared once the browser has moved focus
    const elsewhere = (el: Element | null) => {
      // Another dialog (a <dialog> opened from the panel, the command palette, Chat, JARVIS) manages its own focus: do not fight it.
      const other = el?.closest('dialog, [role="dialog"], [role="alertdialog"]');
      return !!other && other !== panel;
    };
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key !== "Tab" || e.altKey || e.ctrlKey || e.metaKey) return;
      const active = document.activeElement;
      if (document.querySelector("dialog[open]") && (!active || active === document.body || elsewhere(active))) return;
      direction = e.shiftKey ? -1 : 1;
      setTimeout(() => { direction = 0; }, 0);
      if (elsewhere(active)) return;
      // Inside an open "..." menu Tab closes the menu; the focusin guard below catches focus leaving the panel from its last control.
      if (active?.closest('[role="menu"]')) return;
      const stops = focusStops(panel);
      const heading = headingRef.current;
      if (stops.length === 0) { e.preventDefault(); heading?.focus(); return; }
      const first = stops[0]!, last = stops[stops.length - 1]!;
      const inside = !!active && panel.contains(active);
      if (e.shiftKey ? !inside || active === heading || active === first : !inside || active === last) {
        e.preventDefault();
        (e.shiftKey ? last : first).focus();
      }
    };
    const onFocusIn = (e: FocusEvent) => {
      if (direction === 0) return; // focus moved by a mouse press or a script, not by Tab
      const target = e.target instanceof Element ? e.target : null;
      if (!target || panel.contains(target) || elsewhere(target)) return;
      const stops = focusStops(panel);
      (direction < 0 ? stops[stops.length - 1] : stops[0])?.focus();
    };
    document.addEventListener("keydown", onKeyDown, true);
    document.addEventListener("focusin", onFocusIn);
    return () => {
      document.removeEventListener("keydown", onKeyDown, true);
      document.removeEventListener("focusin", onFocusIn);
    };
  }, []);

  return (
    <aside
      ref={panelRef}
      role="dialog"
      aria-modal="false"
      aria-label={title}
      className="os-sidepanel fixed inset-0 z-[45] flex flex-col bg-background"
    >
      <header className="flex items-start justify-between gap-3 border-b border-border bg-chrome px-4 py-3">
        <div className="min-w-0">
          {subtitle ? <p className="truncate text-os-ui text-muted-foreground">{subtitle}</p> : null}
          <h2 ref={headingRef} tabIndex={-1} style={{ outline: "none" }} className="break-words font-heading text-base font-semibold leading-snug">{title}</h2>
        </div>
        <div className="flex flex-none items-center gap-1">
          {fullPageHref ? (
            <Link href={fullPageHref} onClick={(e) => { if (!confirmDiscard()) e.preventDefault(); }} className="inline-flex h-8 in-[.os-signature]:pointer-coarse:min-h-[40px] items-center gap-1.5 rounded-md px-2.5 text-sm font-medium text-muted-foreground hover:bg-secondary/70 hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring">
              <ExternalLink className="h-3.5 w-3.5" aria-hidden /> Full page
            </Link>
          ) : null}
          <button type="button" onClick={close} aria-label="Close details" className="flex h-8 w-8 in-[.os-signature]:pointer-coarse:min-h-[40px] in-[.os-signature]:pointer-coarse:min-w-[40px] items-center justify-center rounded-md text-muted-foreground hover:bg-secondary/70 hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring">
            <X className="h-4 w-4" aria-hidden />
          </button>
        </div>
      </header>
      <div className="min-h-0 flex-1 overflow-y-auto overflow-x-hidden px-4 py-4 pb-24 lg:pb-6">{children}</div>
    </aside>
  );
}

const STOP_SELECTOR = 'a[href], button, input, select, textarea, summary, [tabindex], [contenteditable="true"]';

/** The controls inside `panel` that Tab can reach, in order: visible, enabled, not inert or hidden, tabindex not negative. */
function focusStops(panel: HTMLElement): HTMLElement[] {
  return Array.from(panel.querySelectorAll<HTMLElement>(STOP_SELECTOR)).filter((el) => {
    if (el.tabIndex < 0) return false;
    if ((el as HTMLButtonElement).disabled) return false;
    if (el instanceof HTMLInputElement && el.type === "hidden") return false;
    const closed = el.closest("details:not([open])");
    if (closed && !(el.tagName === "SUMMARY" && el.parentElement === closed)) return false; // a closed <details> hides everything but its summary
    for (let n: HTMLElement | null = el; n && n !== panel.parentElement; n = n.parentElement) {
      if (n.hasAttribute("inert") || n.hasAttribute("hidden")) return false;
      const st = getComputedStyle(n);
      if (st.display === "none" || st.visibility === "hidden") return false;
    }
    return true;
  });
}
