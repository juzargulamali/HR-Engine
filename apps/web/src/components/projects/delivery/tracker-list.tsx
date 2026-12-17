"use client";

import { useEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";
import { ChevronRight, FileText, ImageIcon, ListChecks, Package, Search } from "lucide-react";
import { Input } from "@/components/ui/input";
import { Button } from "@/components/ui/button";
import { OsAvatar } from "@/components/os/pills";
import { cn } from "@/lib/utils";
import { dateText } from "@/lib/projects/format";
import {
  filterTrackerRows, parseTrackerFilter, TRACKER_FILTER_LABELS, TRACKER_FILTERS, TRACKER_GROUP_LABELS, trackerColumns, trackerCounts, trackerZones,
  type TrackerCell, type TrackerFilter, type TrackerGroup, type TrackerRow,
} from "@/lib/projects/delivery-plan/tracker";

export interface TrackerEntry {
  row: TrackerRow;
  /** The existing breakdown for this activation (its actions, its requirements and their forms), drawn by the server and shown when the row is opened. */
  detail: React.ReactNode;
}

/** True below the `sm` breakpoint (640px). Used only to shorten the search box's visible hint on a phone, where "Search activations" is cut off; the accessible label is unchanged. The server render and first paint use the full hint. */
const PHONE = "(max-width: 639.98px)";
function usePhoneWidth(): boolean {
  return useSyncExternalStore(
    (notify) => { if (typeof window.matchMedia !== "function") return () => {}; const m = window.matchMedia(PHONE); m.addEventListener("change", notify); return () => m.removeEventListener("change", notify); },
    () => (typeof window.matchMedia === "function" ? window.matchMedia(PHONE).matches : false),
    () => false,
  );
}

const DOT: Record<string, string> = { quiet: "", blue: "blue", amber: "amber", green: "green", red: "red" };
const TONE_TEXT: Record<string, string> = { red: "text-[hsl(var(--os-red))]", amber: "text-foreground", green: "text-foreground", blue: "text-foreground", quiet: "text-muted-foreground" };
const TONE_BAR: Record<string, string> = { red: "bg-[hsl(var(--os-red))]", amber: "bg-[hsl(var(--os-amber))]", green: "bg-[hsl(var(--os-green))]", blue: "bg-[hsl(var(--os-info))]", quiet: "bg-muted-foreground/50" };

/** One status: a dot, a short phrase, and a thin bar that is the real share finished (a part-sent requirement counts the sent share). The full wording is in the tooltip and read out in full. */
function Status({ tone, text, detail, fraction = null, testId }: { tone: string; text: string; detail?: string; fraction?: number | null; testId?: string }) {
  return (
    <span className={cn("block text-os-ui leading-snug", TONE_TEXT[tone])} data-testid={testId} title={detail && detail !== text ? detail : undefined}>
      <span className="flex items-start gap-1.5">
        <span className="os-dot mt-1.5" data-tone={DOT[tone]} aria-hidden />
        <span className="min-w-0 break-words">{text}{detail && detail !== text ? <span className="sr-only"> ({detail})</span> : null}</span>
      </span>
      {fraction !== null ? (
        <span className="mt-1 block h-1 w-full max-w-24 overflow-hidden rounded-full bg-muted" aria-hidden data-testid={testId ? `${testId}-bar` : undefined}>
          <span className={cn("block h-full rounded-full", TONE_BAR[tone])} style={{ width: `${Math.round(fraction * 100)}%` }} />
        </span>
      ) : null}
    </span>
  );
}

/**
 * The Tracker's table: one row per activation, grouped by zone, with search and three filters over the plan already loaded (no request per row, no request per keystroke).
 * A row opens to the existing breakdown; the filters never hide the row the address names; the choice is kept in the address so Back and refresh come back to the same place.
 * One set of elements serves every width: a table from the md breakpoint, stacked rows below it (title, next action, owner and date visible, the rest on opening).
 */
export function TrackerList({ projectId, entries, initialFilter = "all", initialQuery = "", openKey = null, actions = null, menus = null, help = null }: { projectId: string; entries: TrackerEntry[]; initialFilter?: TrackerFilter; initialQuery?: string; openKey?: string | null; /** The primary buttons (add, release). */ actions?: React.ReactNode; /** The quiet menus (other views, Excel): beside the search on a phone, after the buttons on a wide screen. */ menus?: React.ReactNode; help?: React.ReactNode }) {
  const [filter, setFilter] = useState<TrackerFilter>(initialFilter);
  const phone = usePhoneWidth();
  const [query, setQuery] = useState(initialQuery);
  const [open, setOpen] = useState<Set<string>>(() => new Set(openKey ? [openKey] : entries.length <= 2 ? entries.map((e) => e.row.key) : []));
  // The row the address names, for the filters to spare. It starts as the page's own answer and is re-read from the address once the page is on screen (Back can bring a page whose
  // server answer was made for an earlier address).
  const [named, setNamed] = useState<string | null>(openKey);
  const rows = useMemo(() => entries.map((e) => e.row), [entries]);
  const detailOf = useMemo(() => new Map(entries.map((e) => [e.row.key, e.detail])), [entries]);
  const visible = useMemo(() => filterTrackerRows(rows, filter, query, named), [rows, filter, query, named]);
  const counts = useMemo(() => trackerCounts(rows), [rows]);
  const columns = useMemo(() => trackerColumns(rows), [rows]);
  const zones = useMemo(() => trackerZones(visible), [visible]);
  const showZones = zones.length > 1 || (zones[0] !== undefined && zones[0].zone !== "No zone");
  const nextCol = columns.length + 3;
  // Wide screens give each column a readable minimum; below that (tablet, small laptop) the columns share what there is and their words wrap, so the table never scrolls sideways.
  const cols = ["minmax(13rem,2.2fr)", "minmax(10.75rem,1.1fr)", ...columns.map(() => "minmax(8rem,1fr)"), "minmax(11rem,1.8fr)"].join(" ");
  const colsFit = ["minmax(0,2.3fr)", "minmax(0,1.3fr)", ...columns.map(() => "minmax(0,1.2fr)"), "minmax(0,2fr)"].join(" ");
  const filtered = filter !== "all" || query.trim() !== "";
  const pending = useRef<{ key: string; line: string | null; add: boolean } | null>(null);

  // Once on screen, take the view from the address itself (an external system, so this is a synchronisation and not a derived value): after Back from a task or a request the page can be
  // a stored one, made for the address as it was before the row was opened. It changes nothing when the address and the page agree.
  /* eslint-disable react-hooks/set-state-in-effect, react-hooks/exhaustive-deps */
  useEffect(() => {
    const sp = new URLSearchParams(window.location.search);
    const key = sp.get("open");
    if (key && rows.some((r) => r.key === key)) { setNamed(key); setOpen((s) => (s.has(key) ? s : new Set([...s, key]))); pending.current = { key, line: null, add: false }; }
    const f = parseTrackerFilter(sp.get("show") ?? undefined);
    setFilter((cur) => (cur === f ? cur : f));
    const q = sp.get("q") ?? "";
    setQuery((cur) => (cur === q ? cur : q));
  }, []);
  /* eslint-enable react-hooks/set-state-in-effect, react-hooks/exhaustive-deps */

  // The choice lives in the address (replaceState: no navigation, no new request), so Back from a task or request and a refresh come back to the same view.
  useEffect(() => {
    const url = new URL(window.location.href);
    const set = (k: string, v: string | null) => (v ? url.searchParams.set(k, v) : url.searchParams.delete(k));
    set("show", filter === "all" ? null : filter);
    set("q", query.trim() || null);
    window.history.replaceState(window.history.state, "", `${url.pathname}${url.search}${url.hash}`);
  }, [filter, query]);

  // After a row has opened from a link or button inside the table, move to the requirement it named or to the "Add requirement" control.
  useEffect(() => {
    const p = pending.current;
    if (!p) return;
    pending.current = null;
    const root = document.getElementById(`dp-${p.key}`);
    if (!root) return;
    if (p.add) {
      const target = root.querySelector<HTMLElement>("[data-dp-add] button, [data-dp-add] a");
      target?.scrollIntoView?.({ block: "center" });
      target?.focus();
    } else if (p.line) {
      const line = document.getElementById(`dp-${p.line}`);
      (line ?? root).scrollIntoView?.({ block: "center" });
    } else root.scrollIntoView?.({ block: "nearest" });
  }, [open]);

  // The row last opened by hand is the one the address names, so Back from a task, a request or the import page lands on the same row.
  const remember = (next: Set<string>) => {
    const url = new URL(window.location.href);
    const last = [...next].pop();
    if (last) url.searchParams.set("open", last); else url.searchParams.delete("open");
    window.history.replaceState(window.history.state, "", `${url.pathname}${url.search}${url.hash}`);
  };
  // A row the address named is shown even when a filter would hide it, until the person closes it or deliberately changes the search or filter: after that it must not keep appearing in
  // results it does not belong to, and the address stops naming it (or a refresh would pin it again).
  const unpin = () => {
    if (!named) return;
    setNamed(null);
    const url = new URL(window.location.href);
    if (url.searchParams.get("open") === named) { url.searchParams.delete("open"); window.history.replaceState(window.history.state, "", `${url.pathname}${url.search}${url.hash}`); }
  };
  const toggle = (key: string) => {
    if (open.has(key) && key === named) unpin();
    setOpen((s) => { const n = new Set(s); if (n.has(key)) n.delete(key); else n.add(key); remember(n); return n; });
  };
  const changeFilter = (f: TrackerFilter) => { unpin(); setFilter(f); };
  const changeQuery = (q: string) => { unpin(); setQuery(q); };
  const reveal = (key: string, line: string | null, add: boolean) => {
    pending.current = { key, line, add };
    setOpen((s) => { const n = new Set(s); n.add(key); remember(n); return n; });
    // Already open: the effect above does not rerun, so move now.
    if (open.has(key)) window.requestAnimationFrame(() => { const r = pending.current; if (r) { pending.current = null; const root = document.getElementById(`dp-${r.key}`); const t = r.add ? root?.querySelector<HTMLElement>("[data-dp-add] button, [data-dp-add] a") : (r.line ? document.getElementById(`dp-${r.line}`) : root); t?.scrollIntoView?.({ block: "center" }); if (r.add) t?.focus(); } });
  };
  // A link to a row followed while the Tracker is already on screen (the summary's items, its next action): the page is not remounted, only the address changes, so the row it names is opened,
  // pinned and scrolled to (the requirement too, when the address names one) here.
  const seen = useRef(openKey);
  /* eslint-disable react-hooks/set-state-in-effect, react-hooks/exhaustive-deps */
  useEffect(() => {
    if (openKey === seen.current) return;
    seen.current = openKey;
    if (!openKey || !rows.some((r) => r.key === openKey)) return;
    setNamed(openKey);
    window.requestAnimationFrame(() => {
      // The link's address has no filter or search in it: put the ones on screen back so Back and refresh agree with what is shown.
      const url = new URL(window.location.href);
      if (filter !== "all") url.searchParams.set("show", filter); else url.searchParams.delete("show");
      if (query.trim()) url.searchParams.set("q", query.trim()); else url.searchParams.delete("q");
      window.history.replaceState(window.history.state, "", `${url.pathname}${url.search}${url.hash}`);
      const hash = window.location.hash.replace(/^#dp-/, "");
      reveal(openKey, hash && hash !== openKey ? hash : null, false);
    });
  }, [openKey]);
  /* eslint-enable react-hooks/set-state-in-effect, react-hooks/exhaustive-deps */
  const clear = () => { unpin(); setFilter("all"); setQuery(""); };

  return (
    <div className="os-tk space-y-3" data-testid="tracker">
      <div className="os-tk-toolbar flex flex-wrap items-center gap-x-2 gap-y-2">
        <div className="relative min-w-0 flex-1 max-sm:order-1 sm:w-40 sm:flex-none">
          <label htmlFor="tracker-search" className="sr-only">Search activations and requirements</label>
          <Search className="pointer-events-none absolute left-2.5 top-1/2 h-4 w-4 -translate-y-1/2 text-muted-foreground" aria-hidden />
          <Input id="tracker-search" type="search" value={query} onChange={(e) => changeQuery(e.target.value)} placeholder={phone ? "Search" : "Search activations"} className="h-9 pl-8" autoComplete="off" data-testid="tracker-search" />
        </div>
        <div role="group" aria-label="Show" className="os-tk-filters flex flex-wrap items-center gap-1 max-sm:order-3">
          {/* Arabic and Client inputs only appear when there is something to show (or one is chosen): two empty chips would push the toolbar onto a second line and cost the list a row at 1366x900. */}
          {TRACKER_FILTERS.filter((f) => !((f === "arabic" || f === "inputs") && counts[f] === 0 && filter !== f)).map((f) => (
            <button key={f} type="button" aria-pressed={filter === f} onClick={() => changeFilter(f)} data-testid={`tracker-filter-${f}`}
              className={cn("os-tk-chip inline-flex min-h-9 in-[.os-signature]:pointer-coarse:min-h-[40px]! items-center gap-1.5 rounded-md px-2 text-sm font-medium focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring", filter === f ? "text-foreground" : "text-muted-foreground hover:text-foreground")} data-on={filter === f ? "true" : "false"}>
              {TRACKER_FILTER_LABELS[f]} <span className="tabular-nums text-os-ui font-normal">{counts[f]}</span>
            </button>
          ))}
        </div>
        {filtered ? <Button type="button" variant="ghost" size="sm" onClick={clear} data-testid="tracker-clear">Clear filters</Button> : null}
        <p className={cn("text-os-ui text-muted-foreground", !filtered && "sr-only")} role="status" data-testid="tracker-count">{filtered ? `Showing ${visible.length} of ${rows.length}` : `${rows.length} ${rows.length === 1 ? "activation" : "activations"}`}</p>
        <span className="max-sm:order-2">{help}</span>
        {actions ? <div className="flex flex-wrap items-center gap-x-1.5 gap-y-2 max-sm:order-4 max-sm:basis-full sm:ml-auto" data-testid="tracker-actions">{actions}</div> : null}
        {menus ? <div className="flex items-center max-sm:order-2" data-testid="tracker-menus">{menus}</div> : null}
      </div>

      {visible.length === 0 ? (
        <div className="rounded-lg border border-dashed border-border px-4 py-6 text-center" data-testid="tracker-no-match">
          <p className="text-sm font-medium">No activation matches{query.trim() ? ` “${query.trim()}”` : ""}{filter !== "all" ? ` in ${TRACKER_FILTER_LABELS[filter]}` : ""}.</p>
          <p className="mt-1 text-os-ui text-muted-foreground">The plan has {rows.length} {rows.length === 1 ? "activation" : "activations"}.</p>
          <Button type="button" variant="outline" size="sm" className="mt-2" onClick={clear}>Clear filters</Button>
        </div>
      ) : (
        <div role="table" aria-label="Activations" className="os-tk-table" style={{ "--cols": cols, "--cols-fit": colsFit, "--next": nextCol } as React.CSSProperties}>
          <div role="rowgroup" className="os-tk-head hidden min-[80rem]:block">
            <div role="row" className="grid gap-x-3 px-3 py-2 text-os-fine font-semibold text-muted-foreground min-[80rem]:[grid-template-columns:var(--cols)]">
              <span role="columnheader" className="min-[80rem]:[grid-column:1]">Activation</span>
              <span role="columnheader" className="min-[80rem]:[grid-column:2]">Owner · ready by</span>
              {columns.map((g, n) => <span key={g} role="columnheader" style={{ "--c": n + 3 } as React.CSSProperties} className="min-[80rem]:[grid-column:var(--c)]">{TRACKER_GROUP_LABELS[g]}</span>)}
              <span role="columnheader" className="min-[80rem]:[grid-column:var(--next)]">Next action</span>
            </div>
          </div>
          {zones.map((z) => (
            <div key={z.zone} role="rowgroup">
              {showZones ? <div role="row"><h3 role="rowheader" className="os-tk-zone px-3 py-1.5 text-os-ui font-semibold tracking-wide text-muted-foreground">{z.zone} <span className="font-normal">({z.rows.length})</span></h3></div> : null}
              {z.rows.map((row) => {
                const isOpen = open.has(row.key);
                const next = row.next;
                const nextBody = next.kind === "add_requirements" ? (
                  <a href={`/projects/${projectId}/delivery?open=${row.key}#dp-${row.key}`} onClick={(e) => { e.preventDefault(); reveal(row.key, null, true); }} className="inline-flex min-h-8 in-[.os-signature]:pointer-coarse:min-h-[40px] items-center rounded-md border border-input px-2.5 text-os-ui font-medium text-accent hover:bg-muted" data-testid={`tracker-add-${row.key}`}>{next.text}</a>
                ) : next.lineKey ? (
                  <a href={`/projects/${projectId}/delivery?open=${row.key}#dp-${next.lineKey}`} onClick={(e) => { e.preventDefault(); reveal(row.key, next.lineKey, false); }} className="in-[.os-signature]:pointer-coarse:inline-flex in-[.os-signature]:pointer-coarse:items-center in-[.os-signature]:pointer-coarse:min-h-[40px] break-words text-os-ui font-medium text-accent underline-offset-2 hover:underline" title={next.text} data-testid={`tracker-next-${row.key}`}>{next.text}</a>
                ) : <span className={cn("break-words text-os-ui", next.kind === "finished" ? "text-foreground" : "text-muted-foreground")} title={next.text} data-testid={`tracker-next-${row.key}`}>{next.text}</span>;
                return (
                  <div key={row.key} role="rowgroup" id={`dp-${row.key}`} className="os-tk-row scroll-mt-24 border-b border-border/70 last:border-b-0" data-testid={`dp-activation-${row.key}`} data-open={isOpen ? "true" : "false"}>
                    <div role="row" className="grid grid-cols-2 gap-x-3 gap-y-1 py-2 pl-3 pr-3 max-md:pr-14 md:items-start md:[grid-template-columns:minmax(0,1fr)_minmax(11rem,15rem)] min-[80rem]:[grid-template-columns:var(--cols)]">
                      <div role="cell" className="min-w-0 max-md:col-span-2 md:row-start-1 md:[grid-column:1]">
                        <button type="button" id={`dp-btn-${row.key}`} aria-expanded={isOpen} aria-controls={`dp-panel-${row.key}`} onClick={() => toggle(row.key)} data-testid={`tracker-toggle-${row.key}`}
                          className="flex w-full in-[.os-signature]:pointer-coarse:min-h-[40px] items-start gap-1.5 rounded-md text-left focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring">
                          <ChevronRight className={cn("mt-0.5 h-4 w-4 flex-none text-muted-foreground transition-transform", isOpen && "rotate-90")} aria-hidden />
                          <span className="min-w-0">
                            <span className="os-tk-title break-words text-sm font-semibold line-clamp-2 min-[80rem]:line-clamp-1" title={row.title}><span className="font-mono text-os-fine font-normal text-muted-foreground">{row.key}</span> {row.title}{row.qty ? <span className="font-normal text-muted-foreground"> × {row.qty}</span> : null}{row.hasImage ? <ImageIcon className="ml-1.5 inline h-3.5 w-3.5 align-[-2px] text-muted-foreground" role="img" aria-label="Has a reference image, shown when opened" /> : null}</span>
                            <span className="block text-os-ui text-muted-foreground line-clamp-1" title={row.progress} data-testid={`tracker-progress-${row.key}`}>{row.progress}</span>
                          </span>
                        </button>
                      </div>
                      {!isOpen && (row.cells.hardware || row.cells.content || row.cells.other) ? (
                        // A phone shows the two statuses people look for (the same calculated cells as the wide table) as one short line; the opened row shows every section in full.
                        <div role="cell" className="col-span-2 flex min-w-0 flex-wrap gap-x-4 gap-y-0.5 pl-[1.375rem] min-[80rem]:hidden" data-testid={`tracker-mobile-status-${row.key}`}>
                          {row.cells.hardware ? <MiniStatus icon={Package} label="Hardware" cell={row.cells.hardware} /> : null}
                          {row.cells.content ? <MiniStatus icon={FileText} label="Content" cell={row.cells.content} /> : null}
                          {row.cells.other ? <span className="max-md:hidden"><MiniStatus icon={ListChecks} label="Other work" cell={row.cells.other} /></span> : null}
                        </div>
                      ) : null}
                      <div role="cell" className="col-span-2 min-w-0 min-[80rem]:col-span-1 min-[80rem]:row-start-1 min-[80rem]:[grid-column:var(--next)] min-[80rem]:pr-11">
                        {next.kind === "add_requirements" ? <><span className="text-os-fine font-semibold text-muted-foreground min-[80rem]:hidden">Next: </span>{nextBody}</> : <div className="line-clamp-2 md:line-clamp-3 min-[80rem]:line-clamp-2"><span className="text-os-fine font-semibold text-muted-foreground min-[80rem]:hidden">Next: </span>{nextBody}</div>}
                      </div>
                      <div role="cell" className="min-w-0 text-os-ui md:row-start-1 md:[grid-column:2]">
                        <span className="flex items-center gap-2 max-md:inline-flex">
                          {row.ownerName ? <OsAvatar name={row.ownerName} size="sm" className="max-md:hidden" /> : null}
                          <span className="min-w-0 break-words">{row.ownerName ?? <span className="text-muted-foreground">Owner not chosen</span>}</span>
                        </span>
                        <span className="hidden text-muted-foreground max-md:inline" aria-hidden> · </span>
                        <span className={cn("block max-md:inline", row.overdue ? "font-medium text-[hsl(var(--os-red))]" : "text-muted-foreground")} data-testid={`tracker-date-${row.key}`}>{row.neededBy ? <>Ready by <span className="whitespace-nowrap">{dateText(row.neededBy)}</span>{row.overdue ? " (overdue)" : ""}</> : "No ready-by date"}</span>
                      </div>
                      {columns.map((g, n) => <GroupCell key={g} group={g} row={row} col={n + 3} />)}
                    </div>
                    <div role="row" hidden={!isOpen} id={`dp-panel-${row.key}`}>
                      <div role="cell" aria-labelledby={`dp-btn-${row.key}`} className="space-y-3 border-t border-border/70 py-3 pl-3 pr-3 max-md:pr-14 md:pl-9 md:pr-14">
                        <p className="os-tk-fulltitle text-sm font-semibold md:max-w-[70%]"><span className="font-mono text-os-fine font-normal text-muted-foreground">{row.key}</span> {row.title}</p>
                        <dl className="grid gap-2 min-[80rem]:hidden" data-testid={`tracker-summary-${row.key}`}>
                          {(["hardware", "content", "other"] as TrackerGroup[]).map((g) => row.cells[g] ? (
                            <div key={g}><dt className="text-os-fine font-semibold text-muted-foreground">{TRACKER_GROUP_LABELS[g]}</dt><dd><Status tone={row.cells[g]!.tone} text={row.cells[g]!.detail} fraction={row.cells[g]!.fraction} /></dd></div>
                          ) : null)}
                        </dl>
                        {detailOf.get(row.key)}
                      </div>
                    </div>
                  </div>
                );
              })}
            </div>
          ))}
        </div>
      )}
    </div>
  );
}

function MiniStatus({ icon: Icon, label, cell }: { icon: typeof Package; label: string; cell: TrackerCell }) {
  return (
    <span className={cn("inline-flex items-start gap-1.5 text-os-ui leading-snug", TONE_TEXT[cell.tone])} title={cell.detail}>
      <Icon className="mt-0.5 h-3.5 w-3.5 flex-none text-muted-foreground" role="img" aria-label={label} />
      <span className="os-dot mt-1.5" data-tone={DOT[cell.tone]} aria-hidden />
      <span className="min-w-0 break-words">{cell.text}<span className="sr-only"> ({cell.detail})</span></span>
    </span>
  );
}

function GroupCell({ group, row, col }: { group: TrackerGroup; row: TrackerRow; col: number }) {
  const c = row.cells[group];
  return (
    <div role="cell" style={{ "--c": col } as React.CSSProperties} className="hidden min-w-0 min-[80rem]:row-start-1 min-[80rem]:block min-[80rem]:[grid-column:var(--c)]" data-testid={`tracker-${group}-${row.key}`}>
      {c ? <Status tone={c.tone} text={c.text} detail={c.detail} fraction={c.fraction} testId={`tracker-status-${group}-${row.key}`} /> : <span className="text-os-ui text-muted-foreground">None</span>}
    </div>
  );
}
