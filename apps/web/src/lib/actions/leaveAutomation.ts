"use server";

import { revalidatePath } from "next/cache";
import { z } from "zod";
import { createClient } from "@/lib/supabase/server";
import { createAdminClient } from "@/lib/supabase/admin";
import { readOwnerState, readReadiness, setSwitch, type DbClient, type DbResult, type OwnerJobState, type Readiness } from "@/lib/leaveAutomation/db";
import { buildLeaveAutomationReview } from "@/lib/leaveAutomation/review";
import { checkLeaveAutomationSetup } from "@/lib/leaveAutomation/setup";
import { checksView } from "@/lib/leaveAutomation/server";
import type { EnableResponse, PauseResponse, ReviewResponse, ReviewView } from "@/lib/leaveAutomation/types";

/**
 * The owner's leave-automation controls (Administration > Background processing). Every action verifies the owner IN THE DATABASE with the signed-in user's own client
 * (auth.uid() is the real actor, the database re-checks the owner binding, an active profile, the global System Administrator role and a live session on every call):
 * the Administration layout is only a convenience, and there is NO identity, role or company in any argument. The service client is used only to compute the aggregate review
 * with the same planners the scheduled run uses, and only after the owner has been verified. Reviewing, enabling and pausing never post anything.
 */
const JOB = z.enum(["leave_accrual", "comp_day_expiry"]);
const enableSchema = z.object({ job: JOB, stateVersion: z.number().int().min(0), readinessFingerprint: z.string().min(1).max(200), reviewHash: z.string().min(1).max(200), requestId: z.string().uuid() });
const pauseSchema = z.object({ job: JOB, requestId: z.string().uuid() });

const fail = <T extends { status: string }>(r: Extract<DbResult<unknown>, { ok: false }>): T => (r.kind === "denied" ? { status: "denied" } : { status: "failed", message: "Could not reach the leave automation controls. Nothing was changed. Try again." }) as unknown as T;

/** Shared by Review and Enable: the aggregate review for one job from the DATABASE's readiness and the planners' effect. */
async function composeView(job: z.infer<typeof JOB>, state: OwnerJobState, readiness: Readiness): Promise<{ ok: true; view: ReviewView } | { ok: false; message: string }> {
  const built = await buildLeaveAutomationReview(job, createAdminClient());
  if (!built.ok) return { ok: false, message: "Could not load what this job would do today. Nothing was changed. Try again." };
  const setup = checkLeaveAutomationSetup();
  const jobReadiness = readiness.jobs[job];
  const needsSetup = setup.needsSetup;
  // An unresolved anomaly (a record HR must look at, not merely "not confirmed yet") blocks switching on, first time or resume.
  const blockedByReview = built.review.needsAttention > 0 ? [`${built.review.needsAttention} record(s) need HR to look at them before this can be switched on.`] : [];
  return {
    ok: true,
    view: {
      job,
      review: built.review,
      readinessFingerprint: readiness.fingerprint,
      stateVersion: state.stateVersion,
      checks: checksView(readiness),
      excluded: readiness.excluded,
      ready: jobReadiness.ready && needsSetup.length === 0 && blockedByReview.length === 0,
      reasons: [...jobReadiness.reasons, ...blockedByReview],
      needsSetup,
    },
  };
}

async function ownerAndReadiness(client: DbClient, job: z.infer<typeof JOB>): Promise<{ ok: true; state: OwnerJobState; readiness: Readiness } | { ok: false; res: Extract<DbResult<unknown>, { ok: false }> }> {
  const state = await readOwnerState(client);
  if (!state.ok) return { ok: false, res: state };
  const readiness = await readReadiness(client);
  if (!readiness.ok) return { ok: false, res: readiness };
  return { ok: true, state: state.value[job], readiness: readiness.value };
}

/** Review: what would change today, who is held and why (counts), what is excluded, and what the server still needs. Read-only. */
export async function reviewLeaveAutomation(input: { job: string }): Promise<ReviewResponse> {
  const parsed = JOB.safeParse(input?.job);
  if (!parsed.success) return { status: "failed", message: "Unknown job." };
  const client = (await createClient()) as unknown as DbClient;
  const base = await ownerAndReadiness(client, parsed.data);
  if (!base.ok) return fail<ReviewResponse>(base.res);
  const composed = await composeView(parsed.data, base.state, base.readiness);
  if (!composed.ok) return { status: "failed", message: composed.message };
  return { status: "ok", view: composed.view };
}

/**
 * Enable one job. The owner is verified first. A job that is already on goes straight to the database (a lost-response retry gets the ORIGINAL answer, nothing is applied twice).
 * Otherwise the effect is RECOMPUTED now: if it differs from what the owner reviewed (effectHash) the answer is "review again" with the fresh review and NOTHING changes. The database
 * then recomputes readiness under its own lock and refuses a stale state version or fingerprint the same way.
 */
export async function enableLeaveAutomation(input: unknown): Promise<EnableResponse> {
  const parsed = enableSchema.safeParse(input);
  if (!parsed.success) return { status: "failed", message: "That request was not valid. Nothing was changed." };
  const a = parsed.data;
  const client = (await createClient()) as unknown as DbClient;
  const base = await ownerAndReadiness(client, a.job);
  if (!base.ok) return fail<EnableResponse>(base.res);

  if (!base.state.enabled) {
    const composed = await composeView(a.job, base.state, base.readiness);
    if (!composed.ok) return { status: "failed", message: composed.message };
    if (composed.view.review.effectHash !== a.reviewHash) return { status: "review_again", view: composed.view, message: "Something changed since you reviewed. Check the new summary before switching on." };
    if (!composed.view.ready) return { status: "not_ready", reasons: [...composed.view.needsSetup, ...composed.view.reasons] };
  }

  const res = await setSwitch(client, { job: a.job, enable: true, stateVersion: a.stateVersion, readinessFingerprint: a.readinessFingerprint, reviewHash: a.reviewHash, requestId: a.requestId });
  if (!res.ok) return fail<EnableResponse>(res);
  const r = res.value;
  if (r.status === "review_again") {
    const fresh = r.readiness && !base.state.enabled ? await composeView(a.job, base.state, r.readiness) : null;
    return { status: "review_again", view: fresh && fresh.ok ? fresh.view : null, message: "Something changed since you reviewed. Check the new summary before switching on." };
  }
  if (r.status === "not_ready") return { status: "not_ready", reasons: r.reasons };
  revalidatePath("/admin/background-processing");
  if (r.status === "enabled" || r.status === "already_on") return { status: r.status, replayed: r.replayed };
  // A replay of an old request that resolves to a pause: nothing was applied. The page re-reads the truth.
  return { status: "already_on", replayed: true };
}

/**
 * Pause one job. ALWAYS available to the owner: no preview, history, readiness or processor status is read on this path (a failing planner can never block a pause). The database
 * ignores the readiness arguments for a pause. Posted leave is never reversed; the next posting batch is refused.
 */
export async function pauseLeaveAutomation(input: unknown): Promise<PauseResponse> {
  const parsed = pauseSchema.safeParse(input);
  if (!parsed.success) return { status: "failed", message: "That request was not valid. Nothing was changed." };
  const client = (await createClient()) as unknown as DbClient;
  const res = await setSwitch(client, { job: parsed.data.job, enable: false, stateVersion: 0, readinessFingerprint: null, reviewHash: null, requestId: parsed.data.requestId });
  if (!res.ok) return res.kind === "denied" ? { status: "denied" } : { status: "failed", message: "Could not pause just now. Nothing was changed. Try again." };
  revalidatePath("/admin/background-processing");
  const r = res.value;
  if (r.status === "paused" || r.status === "already_off") return { status: r.status, replayed: r.replayed };
  // A replayed old ENABLE request cannot be a pause: treated as "nothing applied"; the page re-reads the truth.
  return { status: "already_off", replayed: true };
}
