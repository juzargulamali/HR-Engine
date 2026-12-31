"use client";

import { useSyncExternalStore } from "react";
import { Eye, EyeOff } from "lucide-react";
import { Button } from "@/components/ui/button";
import { maskFigures } from "@/lib/payroll/mask-figures";
import { FIGURES_KEY } from "@/lib/payroll/figures-key";

/**
 * "Hide figures" on the payroll screens: a presentation choice for this browser tab, for reading a run with someone looking over your shoulder. It changes nothing about who may
 * see a figure (the page was already sent to this person). While figures are hidden, nothing that sends or approves amounts can be pressed: Show figures comes first.
 * A hidden amount is replaced in the page, so a screen reader hears the same. `data-figure` marks what the pre-paint rule covers on a reload, before this code runs.
 */
const EVENT = "os-payroll-figures";
const subscribe = (cb: () => void) => { window.addEventListener(EVENT, cb); return () => window.removeEventListener(EVENT, cb); };
let fallback = false; // storage blocked: the choice lasts while the page is open
const read = () => { try { return sessionStorage.getItem(FIGURES_KEY) === "1"; } catch { return fallback; } };

export function useFiguresHidden(): boolean {
  return useSyncExternalStore(subscribe, read, () => false);
}

export function FiguresToggle() {
  const hidden = useFiguresHidden();
  const Icon = hidden ? Eye : EyeOff;
  return (
    <Button type="button" variant="outline" size="sm" aria-pressed={hidden} className="min-h-11 gap-1.5"
      onClick={() => {
        fallback = !hidden;
        try { sessionStorage.setItem(FIGURES_KEY, hidden ? "0" : "1"); } catch { /* storage blocked */ }
        document.documentElement.toggleAttribute("data-figures-hidden", !hidden);
        window.dispatchEvent(new Event(EVENT));
      }}>
      <Icon className="h-4 w-4" aria-hidden /> {hidden ? "Show figures" : "Hide figures"}
    </Button>
  );
}

/** Text that holds amounts. */
export function Money({ children }: { children: string }) {
  return useFiguresHidden() ? <>{maskFigures(children)}</> : <span data-figure="">{children}</span>;
}

/** Text a person typed (a reason, a note, a description). It can say an amount in any words, so it is closed as a whole. The stored text is untouched. */
export function TypedText({ children }: { children: React.ReactNode }) {
  return useFiguresHidden() ? <>hidden with the figures</> : <span data-figure="">{children}</span>;
}

/** A field that shows or takes an amount or typed text. Hidden, not removed, so whatever was typed stays in it. */
export function FigureField({ children, label }: { children: React.ReactNode; label?: string }) {
  const hidden = useFiguresHidden();
  return (
    <>
      <div hidden={hidden} data-figure={hidden ? undefined : ""} className={hidden ? undefined : "contents"}>{children}</div>
      {hidden ? <span className="text-sm text-muted-foreground">{label ? `${maskFigures(label)}: hidden` : "Hidden"}</span> : null}
    </>
  );
}

/** Said beside an action that needs the figures in view, with the same Show figures control. */
export function ShowFiguresFirst({ to }: { to: string }) {
  if (!useFiguresHidden()) return null;
  return (
    <div className="flex flex-wrap items-center gap-2" data-testid="show-figures-first">
      <p className="text-sm">Show figures to {to}.</p>
      <FiguresToggle />
    </div>
  );
}
