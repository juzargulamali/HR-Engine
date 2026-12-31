"use client";

import { useSyncExternalStore } from "react";
import { Eye, EyeOff } from "lucide-react";
import { Button } from "@/components/ui/button";
import { maskFigures } from "@/lib/payroll/mask-figures";

/**
 * "Hide figures" on the payroll screens: a presentation choice for this browser tab, for reading a run with someone looking over your shoulder. It changes nothing about who may
 * see a figure (the page was already sent to this person) and nothing about what they may do. A hidden amount is replaced in the page, so a screen reader hears the same.
 */
const KEY = "os-payroll-figures-hidden";
const EVENT = "os-payroll-figures";
const subscribe = (cb: () => void) => { window.addEventListener(EVENT, cb); return () => window.removeEventListener(EVENT, cb); };
let fallback = false; // storage blocked: the choice lasts while the page is open
const read = () => { try { return sessionStorage.getItem(KEY) === "1"; } catch { return fallback; } };

export function useFiguresHidden(): boolean {
  return useSyncExternalStore(subscribe, read, () => false);
}

export function FiguresToggle() {
  const hidden = useFiguresHidden();
  const Icon = hidden ? Eye : EyeOff;
  return (
    <Button type="button" variant="outline" size="sm" aria-pressed={hidden} className="min-h-11 gap-1.5"
      onClick={() => { fallback = !hidden; try { sessionStorage.setItem(KEY, hidden ? "0" : "1"); } catch { /* storage blocked */ } window.dispatchEvent(new Event(EVENT)); }}>
      <Icon className="h-4 w-4" aria-hidden /> {hidden ? "Show figures" : "Hide figures"}
    </Button>
  );
}

/** Text that holds amounts. */
export function Money({ children }: { children: string }) {
  return <>{useFiguresHidden() ? maskFigures(children) : children}</>;
}

/** A field that shows an amount. Hidden, not removed, so whatever was typed stays in it. */
export function FigureField({ children }: { children: React.ReactNode }) {
  const hidden = useFiguresHidden();
  return (
    <>
      <div hidden={hidden} className={hidden ? undefined : "contents"}>{children}</div>
      {hidden ? <span className="text-sm text-muted-foreground">Figure hidden</span> : null}
    </>
  );
}
