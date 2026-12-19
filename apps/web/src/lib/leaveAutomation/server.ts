import "server-only";
import type { JobKey } from "@/lib/cron/automationJob";
import { isOperator, readOwnerState, readReadiness, JOBS, type DbClient, type OwnerJobState, type Readiness } from "@/lib/leaveAutomation/db";
import type { ChecksView, PanelView, RowView } from "@/lib/leaveAutomation/types";

/** Turns the database's answers into what the browser may see. Pure over its inputs. */
export function checksView(r: Readiness): ChecksView {
  return {
    eligible: r.eligible,
    confirmed: r.confirmedBoth,
    left: r.left,
    reasons: { leave_accrual: r.jobs.leave_accrual.reasons, comp_day_expiry: r.jobs.comp_day_expiry.reasons },
    ready: { leave_accrual: r.jobs.leave_accrual.ready, comp_day_expiry: r.jobs.comp_day_expiry.ready },
  };
}

export function rowView(job: JobKey, s: OwnerJobState | undefined): RowView {
  if (!s) return { job, status: null };
  const counts = s.lastRun?.counts ?? {};
  return {
    job,
    status: {
      enabled: s.enabled,
      paused: !s.enabled && s.lastChange?.action === "pause",
      state: s.state,
      stateVersion: s.stateVersion,
      since: s.enabled && s.enabledAt ? { by: s.lastChange?.actorLabel ?? null, at: s.enabledAt } : null,
      lastRun: s.lastRun ? { status: s.lastRun.status, at: s.lastRun.at, posted: counts.posted ?? 0, held: (counts.held ?? 0) + (counts.confirmation_pending ?? 0) } : null,
    },
  };
}

/**
 * The Leave automation section's data, read with the SIGNED-IN USER's client so the database sees the real actor. Three honest outcomes:
 *  - not_operator: the viewer is not the owner: nothing actionable and no counts are returned;
 *  - load_failed: whether the viewer is the owner could not be read (never shown as "no access" or zero);
 *  - ok: the rows. A failed STATUS read leaves that job's status null (the page says "could not load" and still offers Pause); a failed readiness read leaves checks null.
 * Nothing in here calls a planner: this is cheap and independent of previews, history and the unrelated processor status.
 */
export async function loadPanel(client: DbClient): Promise<PanelView> {
  const operator = await isOperator(client);
  if (!operator.ok) return operator.kind === "denied" ? { kind: "not_operator" } : { kind: "load_failed" };
  if (!operator.value) return { kind: "not_operator" };
  const [state, readiness] = await Promise.all([readOwnerState(client), readReadiness(client)]);
  const rows = Object.fromEntries(JOBS.map((j) => [j, rowView(j, state.ok ? state.value[j] : undefined)])) as Record<JobKey, RowView>;
  return { kind: "ok", rows, checks: readiness.ok ? checksView(readiness.value) : null };
}
