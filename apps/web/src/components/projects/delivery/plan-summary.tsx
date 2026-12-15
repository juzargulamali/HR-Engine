import Link from "next/link";
import { ArrowRight, ChevronDown, ChevronRight } from "lucide-react";
import { cn } from "@/lib/utils";
import { OsBadge } from "@/components/os/pills";
import { ATTENTION_LABELS, attentionLabel, type Attention, type MilestoneProgress, type PlanSummary } from "@/lib/projects/delivery-plan/insights";
import type { DpMilestone } from "@/lib/projects/delivery-plan/model";
import { milestoneProgress } from "@/lib/projects/delivery-plan/insights";
import type { closedOverview } from "@/lib/projects/delivery-plan/tracker";
import { dateText } from "@/lib/projects/format";

type ClosedOverview = ReturnType<typeof closedOverview>;
import { Muted, Panel } from "@/components/projects/parts";

/** Where a row's link goes: the Breakdown with that activation open, at the line. */
export const rowHref = (projectId: string, a: Pick<Attention, "itemKey" | "lineKey">) => `/projects/${projectId}/delivery?open=${a.itemKey}#dp-${a.lineKey}`;

const CRITICAL: readonly Attention["kind"][] = ["blocker", "late_dependency", "overdue", "item_overdue", "unread"];
const plural = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`;
/** "L0008 Platform video is blocked: reason. Next: the unblock action" is shown as the issue, then the action; the words are the same and a screen reader still hears "Next:". */
function splitNext(text: string): [string, string | null] {
  const i = text.indexOf(". Next: ");
  return i > 0 ? [text.slice(0, i), text.slice(i + ". Next: ".length)] : [text, null];
}

/** "L0008 Platform video is blocked: ..." -> the internal line id and the words people read. */
function splitId(issue: string): [string | null, string] {
  const m = issue.match(/^([A-Z]\d{3,5})\s+(.+)$/s);
  return m?.[1] && m[2] ? [m[1], m[2]] : [null, issue];
}

/**
 * The next-step summary at the top of the Tracker, one compact line that opens on demand. The line always shows the critical items (blockers, late or overdue work, unreadable lines), how many activations
 * need attention (the same number as the "Needs attention" filter) and the one next action; opening it adds the next site date and every item, most urgent first, each linked to its row.
 * Activations and requirements are counted apart, so four activations with no requirement are never described as an empty plan. A closed project leads with its history instead
 * (what was finished, ended without completion or never finished, and any equipment still out) and offers no set-up prompt.
 */
export function PlanSummaryStrip({ projectId, summary, manage, canAdd = manage, readOnly = false, releaseHint, activationsNeedingAttention, history = null }: {
  projectId: string; summary: PlanSummary; manage: boolean; canAdd?: boolean; readOnly?: boolean; releaseHint: string | null;
  /** Activations the Tracker's "Needs attention" filter lists: the headline repeats that number so the two never disagree. */
  activationsNeedingAttention?: number;
  /** A closed project's overview (requirements finished, ended, unfinished, units still out). */
  history?: ClosedOverview | null;
}) {
  const kinds = (Object.keys(ATTENTION_LABELS) as Attention["kind"][]).filter((k) => summary.counts[k] > 0);
  const critical = kinds.filter((k) => CRITICAL.includes(k));
  const other = kinds.filter((k) => !CRITICAL.includes(k)).reduce((n, k) => n + summary.counts[k], 0);
  const noActivations = summary.activations === 0;
  const bare = readOnly ? 0 : summary.needRequirements;
  const bareHref = summary.firstNeedingRequirements ? `/projects/${projectId}/delivery?open=${summary.firstNeedingRequirements}#dp-${summary.firstNeedingRequirements}` : null;
  const bareText = `${plural(bare, "activation needs", "activations need")} requirements`;
  const nothingScoped = noActivations ? (readOnly ? "No activation was recorded." : "No activations yet.") : "No blocked, overdue, ownerless or unsourced requirement is recorded.";
  const attentionRows = activationsNeedingAttention ?? 0;

  // A closed project's recorded blockers, overdue lines, missing owners and unsent drafts are history: they never become the next action. Only equipment still out is.
  const firstOut = history?.stillOutActivations[0];
  // `full` is the opened breakdown (line id, issue and action all visible). The one-line phone strip leads with the words of the issue and keeps the line id for screen readers.
  const makeNext = (full: boolean) => readOnly ? (firstOut && history ? <Link href={`/projects/${projectId}/delivery?open=${firstOut.key}#dp-${firstOut.key}`} className="font-medium underline underline-offset-2">{plural(history.stillOut, "unit is", "units are")} still out: confirm the return on Equipment</Link> : <span className="text-muted-foreground">Closed. The plan is kept as a record.</span>)
    : summary.next ? (() => {
      const [issue, action] = splitNext(summary.next.text); const [id, words] = splitId(issue);
      return (
        <Link href={rowHref(projectId, summary.next)} className="os-tk-next font-medium underline decoration-from-font underline-offset-2">
          <span className="font-semibold">{id ? <span className={full ? undefined : "max-sm:sr-only"}>{id} </span> : null}{words}</span>
          {action ? <><span className="sr-only">. Next: </span><ArrowRight className={cn("mx-1.5 inline h-3.5 w-3.5 align-[-2px]", !full && "max-sm:hidden")} aria-hidden /><span className={cn("os-tk-action", !full && "max-sm:sr-only")}>{action}</span></> : null}
        </Link>
      );
    })()
    : bare > 0 && bareHref ? (canAdd ? <Link href={bareHref} className="font-medium underline underline-offset-2">Open {summary.firstNeedingRequirements} and add its requirements</Link> : <span className="text-muted-foreground">Waiting for the Project Manager to add requirements.</span>)
    : noActivations && summary.pendingScope > 0 && manage ? <span>Bring the {summary.pendingScope} accepted technolog{summary.pendingScope === 1 ? "y" : "ies"} into the plan.</span>
    : noActivations ? <span className="text-muted-foreground">{manage ? "Add the first activation." : "The Project Manager is still building the plan."}</span>
    : releaseHint && manage ? <span>{releaseHint}</span>
    : <span className="text-muted-foreground">No next step is recorded on this plan.</span>;
  const historyLine = (cls: string, testId: string) => history && history.requirements > 0 ? (
    <span className={cls} data-testid={testId}>
      {history.finished} of {history.requirements} finished
      {history.ended > 0 ? ` · ${history.ended} cancelled or deferred` : ""}
      {history.unfinished > 0 ? ` · ${history.unfinished} not finished` : ""}
      {history.stillOut > 0 ? <span className="font-medium text-[hsl(var(--os-amber))]"> · {plural(history.stillOut, "unit", "units")} still out</span> : null}
    </span>
  ) : <span className={cn(cls, "text-muted-foreground")}>No requirement was recorded.</span>;
  const nextBody = makeNext(false); const nextFull = makeNext(true);

  return (
    <section aria-label="Next steps" className="os-tk-alert" data-severity={readOnly ? "history" : critical.length > 0 ? "critical" : attentionRows > 0 || bare > 0 || other > 0 ? "attention" : "ok"} data-testid="plan-summary">
      <details className="group">
        <summary className="flex min-h-11 max-sm:min-h-10 cursor-pointer list-none flex-wrap items-center max-sm:flex-nowrap max-sm:overflow-hidden gap-x-4 gap-y-0 rounded-md px-3 py-1 sm:gap-y-1 sm:py-2 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring [&::-webkit-details-marker]:hidden" data-testid="summary-headline">
          <span className="flex items-center gap-1.5 text-sm font-semibold">
            <ChevronRight className="h-4 w-4 text-muted-foreground transition-transform group-open:rotate-90" aria-hidden />
            <span className="max-sm:sr-only">{readOnly ? "History" : "Needs attention"}</span>
            <span className="sr-only"> (show or hide the details)</span>
          </span>
          {readOnly ? (
            historyLine("text-sm max-sm:min-w-0 max-sm:flex-1 max-sm:truncate", "summary-history")
          ) : critical.length > 0 || attentionRows > 0 || bare > 0 || other > 0 ? (
            <span className="flex flex-wrap items-center gap-x-3 text-sm max-sm:flex-none max-sm:flex-nowrap max-sm:whitespace-nowrap" data-testid="summary-counts">
              {critical.map((k, n) => <span key={k} className={cn("os-tk-pill inline-flex items-center font-medium", n > 0 && "max-sm:hidden")} data-tone="red"><span className="os-dot mr-1.5 align-middle" data-tone="red" aria-hidden />{summary.counts[k]} {attentionLabel(k, summary.counts[k]).toLowerCase()}</span>)}
              {critical.length > 1 ? <span className="font-medium text-[hsl(var(--os-red))] sm:hidden">+{critical.length - 1}<span className="sr-only"> more</span></span> : null}
              {bare > 0 ? <span className="os-tk-pill inline-flex items-center max-sm:hidden" data-tone="amber">{bareText}</span> : null}
              {attentionRows > 0 && (bare === 0 || attentionRows > bare) ? <span className="os-tk-pill inline-flex items-center max-sm:hidden" data-tone="quiet">{plural(attentionRows, "activation", "activations")} to review</span> : null}
              {attentionRows > 0 && critical.length === 0 ? <span className="text-muted-foreground sm:hidden">{attentionRows} to review</span> : null}
            </span>
          ) : <span className="text-sm text-muted-foreground">{noActivations ? "No activations yet" : "Nothing flagged"}</span>}
          <span className="os-tk-allitems ml-auto hidden items-center gap-1 text-[13px] font-medium text-muted-foreground sm:inline-flex" aria-hidden>All items<ChevronDown className="h-4 w-4 transition-transform group-open:rotate-180" /></span>
          <span className="relative min-w-0 basis-64 flex-1 text-sm max-sm:basis-0 max-sm:truncate sm:basis-full" data-testid="summary-next"><span className="font-semibold text-muted-foreground">Next: </span>{nextBody}</span>
        </summary>
        <div className="grid gap-x-6 gap-y-3 px-3 pb-3 pt-1 md:grid-cols-[minmax(0,1fr)_minmax(0,2fr)]">
          {/* The one-line phone strip cuts its words with an ellipsis; opened, the same information is here in full and visible (no hover, title or screen-reader-only text needed). */}
          <div className="space-y-1 text-sm sm:hidden md:col-span-2" data-testid="summary-full">
            {readOnly ? <p data-testid="summary-history-full">{historyLine("", "summary-history-full-text")}</p> : null}
            <p data-testid="summary-next-full"><span className="font-semibold text-muted-foreground">Next: </span>{nextFull}</p>
          </div>
          {readOnly ? null : (
            <div data-testid="summary-site">
              <h2 className="text-[13px] font-semibold uppercase tracking-wide text-muted-foreground">Next site date</h2>
              {summary.nextSite ? <p className="mt-1 text-sm"><span className="font-medium">{dateText(summary.nextSite.date)}</span> <span className="text-muted-foreground">· {summary.nextSite.label}</span></p>
                : summary.siteRecorded ? <p className="mt-1 text-sm text-muted-foreground">The recorded site dates have passed. This plan cannot tell whether the work started: <Link href={`/projects/${projectId}/plan?plan=site`} className="font-medium underline underline-offset-2">check the Site schedule</Link>.</p>
                : <p className="mt-1 text-sm text-muted-foreground">No site date recorded yet.</p>}
            </div>
          )}
          <div data-testid="summary-attention" className={readOnly ? "md:col-span-2" : undefined}>
            <h2 className="text-[13px] font-semibold uppercase tracking-wide text-muted-foreground">{readOnly ? "Equipment still out" : "All items, most urgent first"}</h2>
            {readOnly ? (
              history && history.stillOutActivations.length > 0 ? (
                <ul className="mt-1 space-y-0.5 text-sm" data-testid="summary-list">
                  {history.stillOutActivations.map((o) => <li key={o.key}><Link href={`/projects/${projectId}/delivery?open=${o.key}#dp-${o.key}`} className="underline-offset-2 hover:underline">{o.key} {o.title}: {plural(o.units, "unit", "units")} still out</Link></li>)}
                </ul>
              ) : <p className="mt-1 text-sm text-muted-foreground">No equipment is recorded as still out.</p>
            ) : kinds.length === 0 && bare === 0 ? <p className="mt-1 text-sm text-muted-foreground">{nothingScoped}</p> : (
              <>
                <ul className="mt-1 flex flex-wrap gap-x-4 gap-y-1 text-sm">
                  {bare > 0 ? <li data-testid="summary-needs-requirements">{bareHref ? <Link href={bareHref} className="underline-offset-2 hover:underline">{bareText}</Link> : bareText}</li> : null}
                  {kinds.map((k) => <li key={k} className={CRITICAL.includes(k) ? "text-[hsl(var(--os-red))]" : undefined}>{summary.counts[k]} · {attentionLabel(k, summary.counts[k])}</li>)}
                </ul>
                {summary.attention.length > 0 ? (
                  <ul className="mt-2 space-y-1" data-testid="summary-list">
                    {summary.attention.map((a, n) => <li key={`${a.lineId}-${a.kind}-${n}`} className="text-sm"><Link href={rowHref(projectId, a)} className="underline-offset-2 hover:underline">{a.text}</Link></li>)}
                  </ul>
                ) : null}
              </>
            )}
          </div>
        </div>
      </details>
    </section>
  );
}

/** Milestones with the work they wait for: "3 of 5 complete" and the outstanding tasks. Readiness is shown apart from the milestone's own confirmation, which stays an existing action. */
export function MilestonePanel({ projectId, milestones }: { projectId: string; milestones: DpMilestone[] }) {
  const rows = milestones.map((m) => ({ m, p: milestoneProgress(m) })).filter((x) => x.p.total > 0 || x.m.status !== "accepted");
  if (rows.length === 0) return null;
  const word = (p: MilestoneProgress) => (p.confirmed ? "Confirmed" : p.ready ? "All tasks complete: ready to confirm" : p.total === 0 ? "No tasks linked yet" : "Not ready");
  return (
    <Panel title="Milestones" hint="Each milestone counts the tasks linked to it. Complete tasks make it ready; confirming the milestone is a separate step on the Work page.">
      <ul className="divide-y divide-border" data-testid="plan-milestones">
        {rows.map(({ m, p }) => (
          <li key={m.id} className="space-y-1.5 py-2.5" data-testid={`milestone-${m.title}`}>
            <div className="flex flex-wrap items-center justify-between gap-2">
              <p className="text-sm font-medium">{m.title}{m.due_date ? <span className="font-normal text-muted-foreground"> · due {dateText(m.due_date)}</span> : null}</p>
              <div className="flex flex-wrap items-center gap-1.5">
                <OsBadge tone={p.total === 0 ? "quiet" : p.ready ? "green" : "blue"}>{p.label}</OsBadge>
                <OsBadge tone={p.confirmed ? "green" : p.ready ? "amber" : "quiet"}>{word(p)}</OsBadge>
                {m.status !== "planned" && !p.confirmed ? <OsBadge tone="quiet">{m.status.replace(/_/g, " ")}</OsBadge> : null}
              </div>
            </div>
            {p.atRisk ? <p className="text-[13px] text-[hsl(var(--os-red))]">At risk: {p.atRisk}.</p> : null}
            {p.outstanding.length > 0 ? (
              <ul className="list-disc space-y-0.5 pl-5 text-sm">
                {p.outstanding.map((o) => (
                  <li key={o.key} className="break-words">
                    {o.planned ? o.title : <Link href={`/projects/${projectId}/work?task=${o.key}`} className="underline-offset-2 hover:underline">{o.title}</Link>}
                    <span className="text-muted-foreground"> · {o.planned ? "not released yet" : o.status.replace(/_/g, " ")}{o.blocked ? ", blocked" : ""}{o.who ? ` · ${o.who}` : ""}{o.due ? ` · due ${dateText(o.due)}` : ""}</span>
                  </li>
                ))}
              </ul>
            ) : null}
          </li>
        ))}
      </ul>
      <Muted className="mt-2">Open the <Link href={`/projects/${projectId}/work?ms=1#milestone-list`} className="underline underline-offset-2">milestone list</Link> to confirm one.</Muted>
    </Panel>
  );
}
