import Link from "next/link";
import { OsBadge } from "@/components/os/pills";
import { ATTENTION_LABELS, type Attention, type MilestoneProgress, type PlanSummary } from "@/lib/projects/delivery-plan/insights";
import type { DpMilestone } from "@/lib/projects/delivery-plan/model";
import { milestoneProgress } from "@/lib/projects/delivery-plan/insights";
import { dateText } from "@/lib/projects/format";
import { Muted, Panel } from "@/components/projects/parts";

/** Where a row's link goes: the Breakdown with that activation open, at the line. */
export const rowHref = (projectId: string, a: Pick<Attention, "itemKey" | "lineKey">) => `/projects/${projectId}/delivery?open=${a.itemKey}#dp-${a.lineKey}`;

/**
 * The next-step summary at the top of the Tracker: the next recorded site date, what needs attention (most urgent first, each linked to its row) and the one next action.
 * Activations and requirements are counted apart, so four activations with no requirement are never described as an empty plan. Every sentence names what it covers: nothing
 * here claims the whole project is fine.
 */
export function PlanSummaryStrip({ projectId, summary, manage, canAdd = manage, readOnly = false, releaseHint }: { projectId: string; summary: PlanSummary; manage: boolean; canAdd?: boolean; readOnly?: boolean; releaseHint: string | null }) {
  const kinds = (Object.keys(ATTENTION_LABELS) as Attention["kind"][]).filter((k) => summary.counts[k] > 0);
  const noActivations = summary.activations === 0;
  const bare = readOnly ? 0 : summary.needRequirements;
  const bareHref = summary.firstNeedingRequirements ? `/projects/${projectId}/delivery?open=${summary.firstNeedingRequirements}#dp-${summary.firstNeedingRequirements}` : null;
  const bareText = `${bare} ${bare === 1 ? "activation needs" : "activations need"} requirements`;
  const nothingScoped = noActivations ? (readOnly ? "No activation was recorded." : "No activations yet.") : "No blocked, overdue, ownerless or unsourced requirement is recorded.";
  return (
    <section aria-label="Next steps" className="border-y border-border/70 py-3" data-testid="plan-summary">
      <div className="grid gap-x-6 gap-y-3 md:grid-cols-[minmax(0,1fr)_minmax(0,1.4fr)_minmax(0,1.4fr)]">
        <div data-testid="summary-site">
          <h2 className="text-[13px] font-semibold uppercase tracking-wide text-muted-foreground">Next site date</h2>
          {summary.nextSite ? <p className="mt-1 text-sm"><span className="font-medium">{dateText(summary.nextSite.date)}</span> <span className="text-muted-foreground">· {summary.nextSite.label}</span></p>
            : summary.siteRecorded ? <p className="mt-1 text-sm text-muted-foreground">The recorded site dates have passed. This plan cannot tell whether the work started: <Link href={`/projects/${projectId}/plan?plan=site`} className="font-medium underline underline-offset-2">check the Site schedule</Link>.</p>
            : <p className="mt-1 text-sm text-muted-foreground">No site date recorded yet.</p>}
        </div>
        <div data-testid="summary-attention">
          <h2 className="text-[13px] font-semibold uppercase tracking-wide text-muted-foreground">Needs attention</h2>
          {kinds.length === 0 && bare === 0 ? <p className="mt-1 text-sm text-muted-foreground">{nothingScoped}</p> : (
            <ul className="mt-1 flex flex-wrap gap-1.5">
              {bare > 0 ? <li data-testid="summary-needs-requirements">{bareHref ? <Link href={bareHref} className="underline-offset-2 hover:underline"><OsBadge tone="amber">{bareText}</OsBadge></Link> : <OsBadge tone="amber">{bareText}</OsBadge>}</li> : null}
              {kinds.map((k) => <li key={k}><OsBadge tone={k === "blocker" || k === "late_dependency" || k === "overdue" || k === "unread" ? "red" : "amber"}>{summary.counts[k]} · {ATTENTION_LABELS[k]}</OsBadge></li>)}
            </ul>
          )}
        </div>
        <div data-testid="summary-next">
          <h2 className="text-[13px] font-semibold uppercase tracking-wide text-muted-foreground">Next action</h2>
          {readOnly && !summary.next ? <p className="mt-1 text-sm text-muted-foreground">This project is closed. Its plan is kept as a record.</p>
            : summary.next ? <p className="mt-1 text-sm"><Link href={rowHref(projectId, summary.next)} className="font-medium underline underline-offset-2">{summary.next.text}</Link></p>
            : bare > 0 && bareHref ? <p className="mt-1 text-sm">{canAdd ? <Link href={bareHref} className="font-medium underline underline-offset-2">Open {summary.firstNeedingRequirements} and add its requirements</Link> : <span className="text-muted-foreground">Waiting for the Project Manager to add requirements.</span>}</p>
            : noActivations && summary.pendingScope > 0 && manage ? <p className="mt-1 text-sm">Bring the {summary.pendingScope} accepted technolog{summary.pendingScope === 1 ? "y" : "ies"} into the plan.</p>
            : noActivations ? <p className="mt-1 text-sm text-muted-foreground">{manage ? "Add the first activation." : "The Project Manager is still building the plan."}</p>
            : releaseHint && manage ? <p className="mt-1 text-sm">{releaseHint}</p>
            : <p className="mt-1 text-sm text-muted-foreground">No next step is recorded on this plan.</p>}
        </div>
      </div>
      {summary.attention.length > 1 ? (
        <details className="mt-3 border-t border-border/70 pt-2">
          <summary className="cursor-pointer text-[13px] font-medium text-muted-foreground">All {summary.attention.length} items, most urgent first</summary>
          <ul className="mt-2 space-y-1" data-testid="summary-list">
            {summary.attention.map((a, n) => (
              <li key={`${a.lineId}-${a.kind}-${n}`} className="text-sm"><Link href={rowHref(projectId, a)} className="underline-offset-2 hover:underline">{a.text}</Link></li>
            ))}
          </ul>
        </details>
      ) : null}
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
