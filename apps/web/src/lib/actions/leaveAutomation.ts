"use server";

import { revalidatePath } from "next/cache";
import { z } from "zod";
import { createClient } from "@/lib/supabase/server";
import { createAdminClient } from "@/lib/supabase/admin";
import { authoriseReview, readOwnerState, readReadiness, recordReview, setSwitch, type DbClient, type DbResult, type OwnerJobState, type Readiness } from "@/lib/leaveAutomation/db";
import { buildLeaveAutomationReview } from "@/lib/leaveAutomation/review";
import { checkLeaveAutomationSetup } from "@/lib/leaveAutomation/setup";
import { checksView } from "@/lib/leaveAutomation/server";
import type { EnableResponse, PauseResponse, ReviewResponse, ReviewView } from "@/lib/leaveAutomation/types";

/**
 * The owner's leave-automation controls (Administration > Background processing). Every action verifies the owner IN THE DATABASE with the signed-in user's own client
 * (auth.uid() is the real actor, the database re-checks the owner binding, an active profile, the global System Administrator role and a live session on every call):
 * the Administration layout is only a convenience, and there is NO identity, role or company in any argument. The service client is used only to compute the aggregate review
 * with the same planners the scheduled run uses and to RECORD that a genuine review happened (leave_automation_record_review, service role only), and only after the owner has been
 * verified and the server's setup is known to be complete. Reviewing, enabling and pausing never post anything.
 *
 * After ANY uncertain outcome (an error, a lost reply, a replayed request) the authoritative state is READ again and only then described: the answer never claims "switched on" or
 * "nothing changed" without having read it.
 */
const JOB = z.enum(["leave_accrual", "comp_day_expiry"]);
type Job = z.infer<typeof JOB>;
const enableSchema = z.object({ job: JOB, stateVersion: z.number().int().min(0), readinessFingerprint: z.string().min(1).max(200), reviewHash: z.string().min(1).max(200), requestId: z.string().uuid() });
const pauseSchema = z.object({ job: JOB, requestId: z.string().uuid() });

const fail = <T extends { status: string }>(r: Extract<DbResult<unknown>, { ok: false }>): T => (r.kind === "denied" ? { status: "denied" } : { status: "failed", message: "Could not reach the leave automation controls. Nothing was changed. Try again." }) as unknown as T;
const REVIEW_AGAIN = "Something changed since you reviewed. Check the new summary before switching on.";

type Now = "on" | "off" | "unknown";
/** The authoritative answer, read with the owner's own client. A failed read is "unknown", never a guess. */
async function readNow(client: DbClient, job: Job): Promise<Now> {
  const state = await readOwnerState(client);
  return state.ok ? (state.value[job].enabled ? "on" : "off") : "unknown";
}

/** The signed-in owner's id from the VERIFIED session (never from an argument). Null when there is no verified session. */
async function sessionUserId(supabase: { auth?: { getUser?: () => PromiseLike<{ data: { user: { id?: string } | null } }> } }): Promise<string | null> {
  try {
    const res = await supabase.auth?.getUser?.();
    const id = res?.data?.user?.id;
    return typeof id === "string" && id ? id : null;
  } catch {
    return null;
  }
}

/** Shared by Review and Enable: the aggregate review for one job from the DATABASE's readiness and the planners' effect. The service client is passed in (built only after setup was checked). */
async function composeView(job: Job, state: OwnerJobState, readiness: Readiness, admin: ReturnType<typeof createAdminClient>): Promise<{ ok: true; view: ReviewView } | { ok: false; message: string }> {
  const built = await buildLeaveAutomationReview(job, admin);
  if (!built.ok) return { ok: false, message: "Could not load what this job would do today. Nothing was changed. Try again." };
  const setup = checkLeaveAutomationSetup();
  const jobReadiness = readiness.jobs[job];
  const needsSetup = setup.needsSetup;
  // An unresolved anomaly (a record HR must look at, not merely "not confirmed yet", or someone outside the scope whose credits a run would otherwise expire) blocks switching on, first time or resume.
  const outside = built.review.outsideScope.people;
  const otherAttention = built.review.needsAttention - outside;
  const blockedByReview = [
    ...(otherAttention > 0 ? [`${otherAttention} record(s) need HR to look at them before this can be switched on.`] : []),
    ...(outside > 0 ? [`${outside} ${outside === 1 ? "person who is" : "people who are"} no longer active or ${outside === 1 ? "has" : "have"} not started ${outside === 1 ? "has" : "have"} Recovery days that would expire. They are held and nothing is posted for them. This must be looked at before it is switched on.`] : []),
  ];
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

async function ownerAndReadiness(client: DbClient, job: Job): Promise<{ ok: true; state: OwnerJobState; readiness: Readiness } | { ok: false; res: Extract<DbResult<unknown>, { ok: false }> }> {
  const state = await readOwnerState(client);
  if (!state.ok) return { ok: false, res: state };
  const readiness = await readReadiness(client);
  if (!readiness.ok) return { ok: false, res: readiness };
  return { ok: true, state: state.value[job], readiness: readiness.value };
}

/**
 * Review: what would change today, who is held and why (counts), what is excluded, and what the server still needs. It reads and computes; the one thing it writes is the database's record
 * that a genuine review of exactly this state happened (the proof Enable requires). Nothing is posted.
 */
export async function reviewLeaveAutomation(input: { job: string }): Promise<ReviewResponse> {
  const parsed = JOB.safeParse(input?.job);
  if (!parsed.success) return { status: "failed", message: "Unknown job." };
  const job = parsed.data;
  const supabase = await createClient();
  const client = supabase as unknown as DbClient;
  const base = await ownerAndReadiness(client, job);
  if (!base.ok) return fail<ReviewResponse>(base.res);
  // The owner is verified. Setup is checked BEFORE any privileged client exists: a server without its data key cannot compute or record anything, and says so in plain words.
  const setup = checkLeaveAutomationSetup();
  if (!setup.serviceKey) return { status: "failed", message: `This server is not set up yet. ${setup.needsSetup.join(" ")}` };
  const userId = await sessionUserId(supabase as never);
  if (!userId) return { status: "denied" };
  const admin = createAdminClient();
  const composed = await composeView(job, base.state, base.readiness, admin);
  if (!composed.ok) return { status: "failed", message: composed.message };
  if (!composed.view.ready) return { status: "ok", view: composed.view };
  const recorded = await recordReview(admin as unknown as DbClient, { actorUserId: userId, job, stateVersion: composed.view.stateVersion, readinessFingerprint: composed.view.readinessFingerprint, effectHash: composed.view.review.effectHash });
  if (!recorded.ok) return { status: "failed", message: "Could not record the review. Nothing was changed. Try again." };
  if (recorded.value.status === "review_again") {
    return { status: "review_again", view: await refreshAndRecord(client, admin, userId, job), message: REVIEW_AGAIN };
  }
  return { status: "ok", view: composed.view };
}

/**
 * After a review is found stale (expired, a changed effect, a moved switch version): do what Review does ONCE with the current state so the next click can work: re-read the state, compose the current summary and, only if it is ready,
 * record it. The job stays off and the owner must still press Enable on the revised summary themselves. If the review cannot be recorded the summary is returned NOT ready (no Enable is offered, only Review again). Never loops.
 */
async function refreshAndRecord(client: DbClient, admin: ReturnType<typeof createAdminClient>, userId: string | null, job: Job): Promise<ReviewView | null> {
  const again = await ownerAndReadiness(client, job);
  if (!again.ok) return null;
  const composed = await composeView(job, again.state, again.readiness, admin);
  if (!composed.ok) return null;
  const view = composed.view;
  if (!view.ready) return view;
  const recorded = userId ? await recordReview(admin as unknown as DbClient, { actorUserId: userId, job, stateVersion: view.stateVersion, readinessFingerprint: view.readinessFingerprint, effectHash: view.review.effectHash }) : null;
  if (recorded && recorded.ok && recorded.value.status === "recorded") return view;
  return { ...view, ready: false, reasons: [...view.reasons, "The review could not be recorded. Press Review again."] };
}

const UNCERTAIN_ENABLE: Record<Now, string> = {
  on: "The reply was lost, but the job is on now. Nothing more to do.",
  off: "The request could not be confirmed. The job is still off, so nothing was switched on. Press Review before trying again.",
  unknown: "We could not confirm what happened. Check the status below, then press Review before trying again.",
};
const UNCERTAIN_PAUSE: Record<Now, string> = {
  on: "The pause could not be confirmed. The job is still on. Press Pause to try again.",
  off: "The reply was lost, but the job is off now. Nothing more will be posted; what was already posted stays.",
  unknown: "We could not confirm what happened. Check the status below, then press Pause again if it is still on.",
};

/**
 * Enable one job. The owner is verified first. A job that is already on goes straight to the database (a lost-response retry gets the ORIGINAL answer, nothing is applied twice).
 * Otherwise: the server's setup is checked FIRST (no privileged client exists until it is complete), then the effect is RECOMPUTED now: if it differs from what the owner reviewed
 * (effectHash) the answer is "review again" with the fresh review and NOTHING changes, and the database is never asked. The database then requires a genuine recorded review of exactly this
 * state, recomputes readiness under its own lock and refuses a stale version, fingerprint or hash the same way.
 */
export async function enableLeaveAutomation(input: unknown): Promise<EnableResponse> {
  const parsed = enableSchema.safeParse(input);
  if (!parsed.success) return { status: "failed", message: "That request was not valid. Nothing was changed." };
  const a = parsed.data;
  const supabase = await createClient();
  const client = supabase as unknown as DbClient;
  const base = await ownerAndReadiness(client, a.job);
  if (!base.ok) return fail<EnableResponse>(base.res);

  let admin: ReturnType<typeof createAdminClient> | null = null;
  if (!base.state.enabled) {
    const setup = checkLeaveAutomationSetup();
    if (setup.needsSetup.length > 0) return { status: "not_ready", reasons: setup.needsSetup };
    const userId = await sessionUserId(supabase as never);
    if (!userId) return { status: "denied" };
    admin = createAdminClient();
    const composed = await composeView(a.job, base.state, base.readiness, admin);
    if (!composed.ok) return { status: "failed", message: composed.message };
    if (composed.view.review.effectHash !== a.reviewHash) return { status: "review_again", view: await refreshAndRecord(client, admin, userId, a.job), message: REVIEW_AGAIN };
    if (!composed.view.ready) return { status: "not_ready", reasons: [...composed.view.needsSetup, ...composed.view.reasons] };
    // The FINAL DECISION, taken now from the effect just recomputed: the database enables only a review authorised this minute (a stale or replayed review cannot be used by a direct call either).
    const authorised = await authoriseReview(admin as unknown as DbClient, { actorUserId: userId, job: a.job, stateVersion: a.stateVersion, readinessFingerprint: a.readinessFingerprint, effectHash: a.reviewHash });
    if (!authorised.ok) return { status: "failed", message: "Could not confirm the review. Nothing was changed." };
    if (authorised.value.status === "review_again") return { status: "review_again", view: await refreshAndRecord(client, admin, userId, a.job), message: REVIEW_AGAIN };
  }

  const res = await setSwitch(client, { job: a.job, enable: true, stateVersion: a.stateVersion, readinessFingerprint: a.readinessFingerprint, reviewHash: a.reviewHash, requestId: a.requestId });
  if (!res.ok) {
    if (res.kind === "denied") return { status: "denied" };
    // Uncertain: the call may or may not have been applied. Read the truth, then say it.
    const now = await readNow(client, a.job);
    revalidatePath("/admin/background-processing");
    return { status: "uncertain", now, message: UNCERTAIN_ENABLE[now] };
  }
  const r = res.value;
  if (r.status === "review_again") {
    const uid = admin ? await sessionUserId(supabase as never) : null;
    return { status: "review_again", view: admin ? await refreshAndRecord(client, admin, uid, a.job) : null, message: REVIEW_AGAIN };
  }
  if (r.status === "not_ready") return { status: "not_ready", reasons: r.reasons };
  revalidatePath("/admin/background-processing");
  if ((r.status === "enabled" || r.status === "already_on") && !r.replayed) return { status: r.status, replayed: false };
  // A replayed answer (or a replayed pause): the database returned what the original request did, which may have been superseded since. The state is READ before anything is claimed.
  const now = await readNow(client, a.job);
  if (now === "on" && (r.status === "enabled" || r.status === "already_on")) return { status: r.status, replayed: true };
  return { status: "uncertain", now, message: now === "off" ? "Your earlier request was handled, but the job has been paused since. It is off now. Press Review to switch it on again." : now === "on" ? UNCERTAIN_ENABLE.on : UNCERTAIN_ENABLE.unknown };
}

/**
 * Pause one job. ALWAYS available to the owner: no preview, history, readiness or processor status is read on this path (a failing planner can never block a pause) and no privileged client is
 * built. The database ignores the readiness arguments for a pause. Posted leave is never reversed; the next posting batch is refused. Only AFTER a failure or a replayed answer is the state read.
 */
export async function pauseLeaveAutomation(input: unknown): Promise<PauseResponse> {
  const parsed = pauseSchema.safeParse(input);
  if (!parsed.success) return { status: "failed", message: "That request was not valid. Nothing was changed." };
  const client = (await createClient()) as unknown as DbClient;
  const job = parsed.data.job;
  const res = await setSwitch(client, { job, enable: false, stateVersion: 0, readinessFingerprint: null, reviewHash: null, requestId: parsed.data.requestId });
  if (!res.ok) {
    if (res.kind === "denied") return { status: "denied" };
    const now = await readNow(client, job);
    revalidatePath("/admin/background-processing");
    return { status: "uncertain", now, message: UNCERTAIN_PAUSE[now] };
  }
  revalidatePath("/admin/background-processing");
  const r = res.value;
  if ((r.status === "paused" || r.status === "already_off") && !r.replayed) return { status: r.status, replayed: false };
  const now = await readNow(client, job);
  if (now === "off" && (r.status === "paused" || r.status === "already_off")) return { status: r.status, replayed: true };
  return { status: "uncertain", now, message: now === "on" ? "That pause request was handled earlier, but the job is on again. Press Pause if you want it off." : UNCERTAIN_PAUSE[now] };
}
