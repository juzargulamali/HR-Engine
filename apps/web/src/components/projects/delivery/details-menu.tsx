"use client";

import { useEffect, useRef } from "react";
import { ChevronDown } from "lucide-react";
import { buttonVariants } from "@/components/ui/button";
import { cn } from "@/lib/utils";

/**
 * A small menu on a native <details>: it stays a real disclosure (keyboard and screen readers work without script) and also closes on Escape, on a tap outside it and after a link inside it is used,
 * so two menus on one toolbar are never open on top of each other. The trigger is quiet (outline); the one primary action of the page is drawn separately.
 */
export function DetailsMenu({ label, icon, testId, panelLabel, width = "w-56", children, labelOnWide = false }: {
  label: string; icon?: React.ReactNode; testId?: string; panelLabel: string; width?: string; children: React.ReactNode;
  /** Show the word beside the icon only from the sm breakpoint (the icon alone on a phone; the word stays in the accessible name). */
  labelOnWide?: boolean;
}) {
  const ref = useRef<HTMLDetailsElement>(null);
  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    const close = () => { el.open = false; };
    const outside = (e: Event) => { if (el.open && e.target instanceof Node && !el.contains(e.target)) close(); };
    const key = (e: KeyboardEvent) => { if (e.key === "Escape" && el.open) { close(); el.querySelector<HTMLElement>("summary")?.focus(); } };
    document.addEventListener("pointerdown", outside);
    document.addEventListener("keydown", key);
    return () => { document.removeEventListener("pointerdown", outside); document.removeEventListener("keydown", key); };
  }, []);
  return (
    <details ref={ref} className="relative" data-testid={testId}>
      <summary className={cn(buttonVariants({ variant: "ghost", size: "sm" }), "min-h-9 cursor-pointer list-none text-muted-foreground hover:text-foreground [&::-webkit-details-marker]:hidden")} aria-label={label}>
        {icon}<span className={labelOnWide ? "max-sm:sr-only" : undefined}>{label}</span><ChevronDown className="h-3.5 w-3.5" aria-hidden />
      </summary>
      <div className={cn("absolute right-0 z-20 mt-1 flex lg:right-8 max-w-[calc(100vw-2rem)] flex-col rounded-md border border-border bg-raised p-1 shadow-lg", width)} role="group" aria-label={panelLabel}
        onClick={(e) => { if ((e.target as HTMLElement).closest("a")) ref.current && (ref.current.open = false); }}>
        {children}
      </div>
    </details>
  );
}
