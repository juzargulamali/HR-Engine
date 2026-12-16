"use client";

import { useRef } from "react";
import { cn } from "@/lib/utils";

export function SegmentedControl<T extends string>({
  value,
  onChange,
  options,
  className,
  "aria-label": ariaLabel,
}: {
  value: T;
  onChange: (value: T) => void;
  options: readonly { value: T; label: string }[];
  className?: string;
  "aria-label"?: string;
}) {
  const list = useRef<HTMLDivElement>(null);
  // One tab stop for the whole control (the selected tab, or the first when none is selected); arrows, Home and End move between the tabs.
  const stop = options.some((o) => o.value === value) ? value : options[0]?.value;
  const onKeyDown = (e: React.KeyboardEvent) => {
    const keys = ["ArrowRight", "ArrowLeft", "ArrowDown", "ArrowUp", "Home", "End"];
    if (!keys.includes(e.key) || options.length === 0) return;
    const tabs = Array.from(list.current?.querySelectorAll<HTMLElement>('[role="tab"]') ?? []);
    const i = tabs.findIndex((t) => t === document.activeElement);
    if (i < 0) return;
    e.preventDefault();
    const next = e.key === "Home" ? 0 : e.key === "End" ? tabs.length - 1 : (i + (e.key === "ArrowRight" || e.key === "ArrowDown" ? 1 : -1) + tabs.length) % tabs.length;
    tabs[next]?.focus({ preventScroll: true });
    tabs[next]?.scrollIntoView?.({ block: "nearest", inline: "nearest" });
    const opt = options[next];
    if (opt) onChange(opt.value);
  };
  return (
    <div ref={list} role="tablist" aria-label={ariaLabel} onKeyDown={onKeyDown} className={cn("inline-flex max-w-full flex-wrap items-center gap-0.5 rounded-md border border-border bg-secondary/50 p-0.5", className)}>
      {options.map((opt) => {
        const active = opt.value === value;
        return (
          <button
            key={opt.value}
            type="button"
            role="tab"
            aria-selected={active}
            tabIndex={opt.value === stop ? 0 : -1}
            title={opt.label}
            onClick={() => onChange(opt.value)}
            className={cn(
              "max-w-[16rem] shrink-0 truncate rounded-[5px] px-3 py-1.5 in-[.os-signature]:pointer-coarse:min-h-[40px] text-sm font-medium transition-all duration-150 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring",
              active ? "bg-card text-foreground shadow-sm" : "text-muted-foreground hover:text-foreground",
            )}
          >
            {opt.label}
          </button>
        );
      })}
    </div>
  );
}
