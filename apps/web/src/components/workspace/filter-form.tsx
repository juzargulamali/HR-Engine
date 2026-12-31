"use client";

import Link from "next/link";
import { createContext, useContext, useLayoutEffect, useRef, useTransition } from "react";
import { usePathname, useRouter, useSearchParams } from "next/navigation";
import { cn } from "@/lib/utils";

/**
 * A GET filter that updates the results in place: the same address, Back/Forward and paging rules as a plain form, without loading the whole page again.
 * The form stays a real `method="get"` form, so it still submits before this code has loaded. It reads only; it is never used for a form that changes anything.
 * While the new results are on their way, the old ones (FilterResults) are dimmed and cannot be used, so they are never acted on as the new choice. The latest choice wins.
 */
type Scope = { pending: boolean; go: (href: string, same: boolean) => void };
const FilterContext = createContext<Scope | null>(null);

export function FilterScope({ children }: { children: React.ReactNode }) {
  return useContext(FilterContext) ? <>{children}</> : <OwnScope>{children}</OwnScope>;
}

function OwnScope({ children }: { children: React.ReactNode }) {
  const router = useRouter();
  const [pending, start] = useTransition();
  const go = (href: string, same: boolean) => start(() => (same ? router.refresh() : router.push(href, { scroll: false })));
  return <FilterContext.Provider value={{ pending, go }}>{children}</FilterContext.Provider>;
}

/** What the page was drawn for, field by field. The server says it, so the controls and the rows always agree, after Back and Forward too. */
export type FilterValues = Record<string, string | readonly string[]>;
type FormProps = Omit<React.ComponentProps<"form">, "method" | "action" | "onSubmit"> & { action?: string; values: FilterValues };

export function FilterForm(props: FormProps) {
  return <FilterScope><Form {...props} /></FilterScope>;
}

function Form({ action, values, children, ...rest }: FormProps) {
  const scope = useContext(FilterContext)!;
  const pathname = usePathname();
  const current = useSearchParams().toString();
  const form = useRef<HTMLFormElement>(null);
  const drawnFor = JSON.stringify(values);
  // Set the controls in place when the page is drawn for other values (Back, Reset), so focus stays where it was.
  useLayoutEffect(() => {
    for (const el of Array.from(form.current?.elements ?? [])) {
      if (!(el instanceof HTMLInputElement || el instanceof HTMLSelectElement) || !(el.name in values)) continue;
      const v = values[el.name]!;
      if (el instanceof HTMLInputElement && el.type === "checkbox") el.checked = v.includes(el.value);
      else el.value = String(v);
    }
  }, [drawnFor]); // eslint-disable-line react-hooks/exhaustive-deps -- drawnFor is `values`, compared by content

  function submit(e: React.FormEvent<HTMLFormElement>) {
    const by = (e.nativeEvent as SubmitEvent).submitter;
    if (by?.hasAttribute("formaction") || e.currentTarget.target) return; // a download or another window: leave it to the browser
    e.preventDefault();
    const query = new URLSearchParams([...new FormData(e.currentTarget)].map(([k, v]) => [k, String(v)])).toString();
    scope.go(query ? `${action ?? pathname}?${query}` : (action ?? pathname), (action ?? pathname) === pathname && query === current);
  }

  return (
    <form ref={form} method="get" action={action} onSubmit={submit} {...rest}>
      {children}
      <span role="status" className="self-center text-sm text-muted-foreground" data-testid="filter-pending">{scope.pending ? "Updating…" : ""}</span>
    </form>
  );
}

/** The part of the page the filter changes. It starts afresh for each new choice (`of`), so nothing typed or opened for one date or company carries to another. */
export function FilterResults({ of, children, className }: { of: string; children: React.ReactNode; className?: string }) {
  const scope = useContext(FilterContext);
  return (
    <div key={of} className={cn(className, scope?.pending && "opacity-50")} aria-busy={scope?.pending || undefined} inert={scope?.pending || undefined}>
      {children}
    </div>
  );
}

/** A Reset (or similar) link beside a filter: the same in-place update and waiting state. */
export function FilterLink({ href, className, children }: { href: string; className?: string; children: React.ReactNode }) {
  const scope = useContext(FilterContext);
  return (
    <Link href={href} scroll={false} className={className} onClick={(e) => {
      if (!scope || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey || e.button !== 0) return;
      e.preventDefault();
      scope.go(href, false);
    }}>{children}</Link>
  );
}
