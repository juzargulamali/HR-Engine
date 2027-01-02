"use client";

import { useRef } from "react";
import { Button } from "@/components/ui/button";

/**
 * One alert's incident, reviewed without leaving the list: a compact panel on a desktop, a sheet at the bottom of a phone. A native modal dialog,
 * so Escape closes it, focus stays inside and returns to the button, and the filters and scroll position are untouched. Opening it writes nothing.
 */
export function IncidentDialog({ label, title, children }: { label: string; title: string; children: React.ReactNode }) {
  const ref = useRef<HTMLDialogElement>(null);
  return (
    <>
      <Button type="button" size="sm" aria-haspopup="dialog" onClick={() => ref.current?.showModal()}>{label}</Button>
      <dialog
        ref={ref}
        aria-label={title}
        onClick={(e) => { if (e.target === e.currentTarget) e.currentTarget.close(); }}
        className="m-auto w-[min(32rem,calc(100vw-1rem))] max-h-[85vh] overflow-y-auto rounded-xl border border-border bg-card p-0 text-foreground shadow-xl backdrop:bg-black/40 max-sm:mb-0 max-sm:w-full max-sm:max-w-full max-sm:rounded-b-none"
      >
        <div className="space-y-3 p-4 text-sm [overflow-wrap:anywhere]">
          <div className="flex items-start justify-between gap-3">
            <h2 className="text-base font-semibold">{title}</h2>
            <Button type="button" size="sm" variant="outline" className="min-h-11 sm:min-h-0" onClick={() => ref.current?.close()}>Close</Button>
          </div>
          {children}
        </div>
      </dialog>
    </>
  );
}
