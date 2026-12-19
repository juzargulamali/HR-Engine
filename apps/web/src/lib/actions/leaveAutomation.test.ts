import { beforeEach, describe, expect, it, vi } from "vitest";
import { broken, denied, fakeClient, ok, OWNER_ID, readinessJson, stateJson, jobReadiness } from "@/lib/leaveAutomation/fixtures";

vi.mock("server-only", () => ({}));
vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));
const clientHolder = vi.hoisted(() => ({ client: null as unknown }));
vi.mock("@/lib/supabase/server", () => ({ createClient: async () => clientHolder.client }));
const admin = vi.hoisted(() => ({ create: vi.fn(), rpc: vi.fn() }));
vi.mock("@/lib/supabase/admin", () => ({ createAdminClient: () => (admin.create(), { marker: "service-client", rpc: admin.rpc }) }));
const build = vi.hoisted(() => vi.fn());
vi.mock("@/lib/leaveAutomation/review", () => ({ buildLeaveAutomationReview: build }));

import { enableLeaveAutomation, pauseLeaveAutomation, reviewLeaveAutomation } from "./leaveAutomation";

/**
 * The owner's server actions with a FAKE signed-in client and a mocked planner review. FICTIONAL aggregate figures. The real database checks (owner binding, live session, locks,
 * replay) are proven against PostgreSQL in the RLS tests; here we prove what the app does with each answer, and what it never does.
 */
const REQ = "11111111-2222-4333-8444-555555555555";
const review = (hash: string, o: Record<string, unknown> = {}) => ({ asOf: "2026-12-19", wouldPost: { people: 5, days: 12 }, held: [], heldTotal: 0, needsAttention: 0, excludedUndatedDays: 0, outsideScope: { people: 0, lots: 0, days: 0, heldForReview: 0 }, effectHash: hash, ...o });
const good = (hash = "h1") => ({ ok: true, review: review(hash) });
const enableInput = (o: Record<string, unknown> = {}) => ({ job: "leave_accrual", stateVersion: 3, readinessFingerprint: "fp-1", reviewHash: "h1", requestId: REQ, ...o });
const baseAnswers = () => ({
  owner_leave_automation_state: ok(stateJson()),
  leave_automation_readiness: ok(readinessJson()),
  owner_leave_automation_set: ok({ status: "enabled", job: "leave_accrual", enabled: true, state_version: 4, request_id: REQ }),
});
const use = (answers: Parameters<typeof fakeClient>[0]) => {
  const f = fakeClient(answers);
  clientHolder.client = f.client;
  return f;
};
const sets = (f: ReturnType<typeof fakeClient>) => f.calls.filter((c) => c.fn === "owner_leave_automation_set");

const recorded = () => admin.rpc.mock.calls.filter((c) => c[0] === "leave_automation_record_review");
beforeEach(() => {
  admin.create.mockReset();
  admin.rpc.mockReset();
  admin.rpc.mockImplementation(async (fn: string) =>
    fn === "leave_automation_authorise_review" ? { data: { status: "authorised", review_id: "r-1" }, error: null } : { data: { status: "recorded", review_id: "r-1" }, error: null });
  build.mockReset();
  build.mockResolvedValue(good());
  vi.stubEnv("CRON_SECRET", "x");
  vi.stubEnv("SUPABASE_SERVICE_ROLE_KEY", "y");
});

describe("a non-owner (HR, a manager, any other signed-in user) can do nothing", () => {
  it("Review, Enable and Pause all answer 'denied'; no planner runs and nothing is switched", async () => {
    const f = use({ ...baseAnswers(), owner_leave_automation_state: denied(), leave_automation_readiness: denied(), owner_leave_automation_set: denied() });
    expect(await reviewLeaveAutomation({ job: "leave_accrual" })).toEqual({ status: "denied" });
    expect(await enableLeaveAutomation(enableInput())).toEqual({ status: "denied" });
    expect(await pauseLeaveAutomation({ job: "leave_accrual", requestId: REQ })).toEqual({ status: "denied" });
    expect(build).not.toHaveBeenCalled();
  });
  it("no argument can carry an identity: the actions take only a job, versions, hashes and a request id, and the database call has no actor argument", async () => {
    const f = use(baseAnswers());
    await enableLeaveAutomation({ ...enableInput(), actor: "someone-else", userId: "u", role: "sys_admin", companyId: "c" });
    expect(Object.keys(sets(f)[0]!.args!).sort()).toEqual(["p_enable", "p_job", "p_readiness_fingerprint", "p_request_id", "p_review_hash", "p_state_version"]);
  });
});

describe("Review", () => {
  it("returns the aggregate review with the database's readiness and the server's setup state", async () => {
    use(baseAnswers());
    const res = await reviewLeaveAutomation({ job: "leave_accrual" });
    expect(res).toMatchObject({ status: "ok", view: { job: "leave_accrual", readinessFingerprint: "fp-1", stateVersion: 3, ready: true, needsSetup: [], review: { effectHash: "h1" } } });
  });
  it("is not ready while the server is missing its secret or key ('Needs setup'), without exposing either", async () => {
    vi.stubEnv("CRON_SECRET", "");
    use(baseAnswers());
    const res = await reviewLeaveAutomation({ job: "comp_day_expiry" });
    expect(res.status === "ok" && res.view.ready).toBe(false);
    expect(res.status === "ok" && res.view.needsSetup.join(" ")).toContain("CRON_SECRET");
    expect(JSON.stringify(res)).not.toMatch(/"y"|service-client/);
  });
  it("is not ready while a record needs HR attention, even when the database says ready", async () => {
    use(baseAnswers());
    build.mockResolvedValue({ ok: true, review: review("h1", { needsAttention: 2 }) });
    const res = await reviewLeaveAutomation({ job: "leave_accrual" });
    expect(res.status === "ok" && res.view.ready).toBe(false);
  });
  it("reflects the database's own 'not ready' reasons (people still unchecked)", async () => {
    use({ ...baseAnswers(), leave_automation_readiness: ok(readinessJson({ jobs: { leave_accrual: jobReadiness({ ready: false, reasons: ["2 employees still need their balances checked."] }), comp_day_expiry: jobReadiness() } })) });
    const res = await reviewLeaveAutomation({ job: "leave_accrual" });
    expect(res.status === "ok" && res.view.ready).toBe(false);
    expect(res.status === "ok" && res.view.reasons).toContain("2 employees still need their balances checked.");
  });
  it("a failed read says it could not load; it never returns an empty or zero review", async () => {
    use({ ...baseAnswers(), owner_leave_automation_state: broken() });
    expect(await reviewLeaveAutomation({ job: "leave_accrual" })).toMatchObject({ status: "failed", message: expect.stringContaining("Nothing was changed") });
    use(baseAnswers());
    build.mockResolvedValue({ ok: false, error: "leave ledger history unreadable" });
    expect(await reviewLeaveAutomation({ job: "leave_accrual" })).toMatchObject({ status: "failed", message: expect.stringContaining("Could not load what this job would do") });
    expect(await reviewLeaveAutomation({ job: "payroll" })).toMatchObject({ status: "failed" });
  });
});

describe("Enable", () => {
  it("switches on exactly what was reviewed: the same state version, readiness fingerprint, effect hash and ONE request id go to the database", async () => {
    const f = use(baseAnswers());
    expect(await enableLeaveAutomation(enableInput())).toEqual({ status: "enabled", replayed: false });
    expect(sets(f)).toHaveLength(1);
    expect(sets(f)[0]!.args).toEqual({ p_job: "leave_accrual", p_enable: true, p_state_version: 3, p_readiness_fingerprint: "fp-1", p_review_hash: "h1", p_request_id: REQ });
  });
  it("RECOMPUTES the effect at the moment of enabling: a different effect hash means 'review again' with the fresh summary, and NOTHING is switched", async () => {
    const f = use(baseAnswers());
    build.mockResolvedValue(good("h2"));
    const res = await enableLeaveAutomation(enableInput({ reviewHash: "h1" }));
    expect(res).toMatchObject({ status: "review_again", view: { review: { effectHash: "h2" } } });
    expect(sets(f)).toEqual([]);
  });
  it("a forged or stale request is refused: an old state version or fingerprint reaches the database, which answers review_again; the app re-reads the CURRENT state, records that fresh review once, and leaves the job off for an explicit second click", async () => {
    const f = use({ ...baseAnswers(), leave_automation_readiness: ok(readinessJson({ fingerprint: "fp-9" })), owner_leave_automation_set: ok({ status: "review_again", readiness: readinessJson({ fingerprint: "fp-9" }) }) });
    const res = await enableLeaveAutomation(enableInput({ readinessFingerprint: "forged", stateVersion: 1 }));
    expect(res).toMatchObject({ status: "review_again", view: { readinessFingerprint: "fp-9", ready: true } });
    expect(sets(f)).toHaveLength(1); // the app never retries the write by itself
    expect(recorded()).toHaveLength(1);
    expect(recorded()[0]![1]).toMatchObject({ p_readiness_fingerprint: "fp-9" });
  });
  it("an EXPIRED review (the database answers review_again although the effect still matches): the revised summary is recorded once, the job stays off, and the explicit second click then works from that new review", async () => {
    const f = use({ ...baseAnswers(), owner_leave_automation_set: ok({ status: "review_again", readiness: null }) });
    const first = await enableLeaveAutomation(enableInput());
    expect(first).toMatchObject({ status: "review_again", view: { ready: true, review: { effectHash: "h1" } } });
    expect(recorded()).toHaveLength(1);
    expect(sets(f)).toHaveLength(1);
    // the second explicit click: the database now finds the review it was just given
    use(baseAnswers());
    expect(await enableLeaveAutomation(enableInput())).toEqual({ status: "enabled", replayed: false });
    expect(admin.rpc.mock.calls.filter((c) => c[0] === "leave_automation_authorise_review")).toHaveLength(2); // one per explicit click, never an automatic retry
    expect(recorded()).toHaveLength(1); // the second click recorded nothing new
  });
  it("a CHANGED effect with the same totals: the hash differs, the new summary is recorded, nothing is authorised and nothing is switched; the next click needs the owner to confirm the revised summary", async () => {
    const f = use(baseAnswers());
    build.mockResolvedValue(good("h2"));
    const res = await enableLeaveAutomation(enableInput({ reviewHash: "h1" }));
    expect(res).toMatchObject({ status: "review_again", view: { ready: true, review: { effectHash: "h2" } } });
    expect(recorded()).toHaveLength(1);
    expect(recorded()[0]![1]).toMatchObject({ p_effect_hash: "h2" });
    expect(admin.rpc.mock.calls.filter((c) => c[0] === "leave_automation_authorise_review")).toEqual([]);
    expect(sets(f)).toEqual([]);
  });
  it("when the revised review cannot be recorded, the view is NOT ready (no actionable Enable), says to press Review again, and never loops", async () => {
    const f = use(baseAnswers());
    build.mockResolvedValue(good("h2"));
    admin.rpc.mockImplementation(async () => ({ data: null, error: { message: "boom" } }));
    const res = await enableLeaveAutomation(enableInput({ reviewHash: "h1" }));
    expect(res).toMatchObject({ status: "review_again", view: { ready: false } });
    expect(JSON.stringify(res)).toContain("Press Review again");
    expect(sets(f)).toEqual([]);
    expect(admin.rpc.mock.calls.filter((c) => c[0] === "leave_automation_record_review")).toHaveLength(1);
  });
  it("the final decision is authorised at the click: if the authorisation cannot be made, nothing is switched", async () => {
    const f = use(baseAnswers());
    admin.rpc.mockImplementation(async (fn: string) => (fn === "leave_automation_authorise_review" ? { data: null, error: { message: "boom" } } : { data: { status: "recorded", review_id: "r" }, error: null }));
    const res = await enableLeaveAutomation(enableInput());
    expect(JSON.stringify(res)).toContain("Nothing was changed");
    expect(sets(f)).toEqual([]);
  });
  it("the database's 'not ready' (for example people still unchecked) is passed on with its reasons", async () => {
    use({ ...baseAnswers(), owner_leave_automation_set: ok({ status: "not_ready", reasons: ["2 left"], readiness: null }) });
    expect(await enableLeaveAutomation(enableInput())).toEqual({ status: "not_ready", reasons: ["2 left"] });
  });
  it("a job that needs setup or HR attention is refused before the database is asked", async () => {
    vi.stubEnv("SUPABASE_SERVICE_ROLE_KEY", "");
    const f = use(baseAnswers());
    expect(await enableLeaveAutomation(enableInput())).toMatchObject({ status: "not_ready", reasons: [expect.stringContaining("SUPABASE_SERVICE_ROLE_KEY")] });
    expect(sets(f)).toEqual([]);
    vi.stubEnv("SUPABASE_SERVICE_ROLE_KEY", "y");
    build.mockResolvedValue({ ok: true, review: review("h1", { needsAttention: 3 }) });
    expect(await enableLeaveAutomation(enableInput())).toMatchObject({ status: "not_ready" });
    expect(sets(f)).toEqual([]);
  });
  it("a job that is already on goes straight to the database without a planner run: a replayed or double request gets the ORIGINAL answer and applies nothing twice", async () => {
    const f = use({ ...baseAnswers(), owner_leave_automation_state: ok(stateJson({ enabled: true, state: "enabled_awaiting_first_run", state_version: 4 })), owner_leave_automation_set: ok({ status: "enabled", job: "leave_accrual", enabled: true, state_version: 4, request_id: REQ, replayed: true }) });
    expect(await enableLeaveAutomation(enableInput())).toEqual({ status: "enabled", replayed: true });
    expect(build).not.toHaveBeenCalled();
    expect(sets(f)).toHaveLength(1);
  });
  it("a replay of an old enable AFTER a later pause never switches anything on: the database returns the original result (replayed) and the app READS the state and says the job is off now", async () => {
    // state: currently OFF (paused later). The effect still matches, so the call reaches the database, which replays the original answer.
    const f = use({ ...baseAnswers(), owner_leave_automation_set: ok({ status: "enabled", job: "leave_accrual", enabled: true, state_version: 4, request_id: REQ, replayed: true }) });
    const res = await enableLeaveAutomation(enableInput());
    expect(res).toMatchObject({ status: "uncertain", now: "off", message: expect.stringContaining("paused since") });
    expect(sets(f)).toHaveLength(1);
    expect(sets(f)[0]!.args!.p_request_id).toBe(REQ); // the same id: the database, not the app, decides it is a replay
  });
  it("a replay that finds the job on says it is on (read, not assumed)", async () => {
    let reads = 0;
    use({ ...baseAnswers(), owner_leave_automation_state: () => ok(stateJson(reads++ === 0 ? {} : { enabled: true, state: "enabled_awaiting_first_run", state_version: 4 })), owner_leave_automation_set: ok({ status: "enabled", job: "leave_accrual", enabled: true, state_version: 4, request_id: REQ, replayed: true }) });
    expect(await enableLeaveAutomation(enableInput())).toEqual({ status: "enabled", replayed: true });
  });
  it("invalid input (not a uuid, an unknown job, a missing fingerprint or review hash) is refused before anything is read", async () => {
    const f = use(baseAnswers());
    for (const bad of [{ requestId: "nope" }, { job: "payroll" }, { readinessFingerprint: "" }, { reviewHash: "" }, { stateVersion: -1 }, { stateVersion: 1.5 }]) {
      expect(await enableLeaveAutomation(enableInput(bad))).toMatchObject({ status: "failed" });
    }
    expect(await enableLeaveAutomation(null)).toMatchObject({ status: "failed" });
    expect(f.calls).toEqual([]);
  });
  it("a failed database call is UNCERTAIN, not 'nothing changed': the current state is read again and only then is the outcome described", async () => {
    // the switch call fails (lost reply), the re-read says the job is OFF: nothing was switched on
    let reads = 0;
    const f = use({ ...baseAnswers(), owner_leave_automation_state: () => (reads++, ok(stateJson())), owner_leave_automation_set: broken("connection reset") });
    const res = await enableLeaveAutomation(enableInput());
    expect(res).toMatchObject({ status: "uncertain", now: "off", message: expect.stringContaining("still off") });
    expect(JSON.stringify(res)).not.toMatch(/Nothing was changed/);
    expect(reads).toBe(2); // once before the attempt, once after it
    expect(f.calls.map((c) => c.fn).at(-1)).toBe("owner_leave_automation_state");
  });
  it("the reply was lost but the job IS on: it says it is on (confirmed by reading), never 'nothing changed'", async () => {
    let reads = 0;
    use({ ...baseAnswers(), owner_leave_automation_state: () => ok(stateJson(reads++ === 0 ? {} : { enabled: true, state: "enabled_awaiting_first_run", state_version: 4 })), owner_leave_automation_set: broken("socket hang up") });
    expect(await enableLeaveAutomation(enableInput())).toMatchObject({ status: "uncertain", now: "on", message: expect.stringContaining("on now") });
  });
  it("when the state cannot be re-read either, it says it could not confirm and claims neither", async () => {
    let reads = 0;
    use({ ...baseAnswers(), owner_leave_automation_state: () => (reads++ === 0 ? ok(stateJson()) : broken()), owner_leave_automation_set: broken("socket hang up") });
    const res = await enableLeaveAutomation(enableInput());
    expect(res).toMatchObject({ status: "uncertain", now: "unknown", message: expect.stringContaining("could not confirm") });
    expect(JSON.stringify(res)).not.toMatch(/switched on\.|Nothing was changed/);
  });
  it("a thrown error from the database client is handled the same way", async () => {
    const f = use(baseAnswers());
    const real = f.client.rpc;
    f.client.rpc = (fn: string, a?: Record<string, unknown>) => (fn === "owner_leave_automation_set" ? Promise.reject(new Error("fetch failed")) : real(fn, a));
    expect(await enableLeaveAutomation(enableInput())).toMatchObject({ status: "uncertain", now: "off" });
  });
});

describe("Pause is always available to the owner", () => {
  it("never runs a planner and never reads readiness, history or any processor status: a failing preview, history or processor cannot block it", async () => {
    build.mockRejectedValue(new Error("history unreadable"));
    const f = use({ owner_leave_automation_set: ok({ status: "paused", job: "comp_day_expiry", enabled: false, state_version: 5, request_id: REQ }), owner_leave_automation_state: broken(), leave_automation_readiness: broken(), recovery_scheduler_status: broken() });
    expect(await pauseLeaveAutomation({ job: "comp_day_expiry", requestId: REQ })).toEqual({ status: "paused", replayed: false });
    expect(build).not.toHaveBeenCalled();
    expect(f.calls.map((c) => c.fn)).toEqual(["owner_leave_automation_set"]);
    expect(sets(f)[0]!.args).toMatchObject({ p_job: "comp_day_expiry", p_enable: false, p_readiness_fingerprint: null, p_review_hash: null, p_request_id: REQ });
  });
  it("is idempotent: pausing an already-off job, or repeating the same request, is harmless", async () => {
    use({ owner_leave_automation_set: ok({ status: "already_off", job: "leave_accrual", enabled: false, state_version: 5, request_id: REQ, replayed: true }), owner_leave_automation_state: ok(stateJson()) }); // a replay is confirmed by reading the state
    expect(await pauseLeaveAutomation({ job: "leave_accrual", requestId: REQ })).toEqual({ status: "already_off", replayed: true });
  });
  it("a failed call is uncertain: the state is read again and the answer says what it found; a malformed request is refused", async () => {
    use({ owner_leave_automation_set: broken(), owner_leave_automation_state: ok(stateJson({ enabled: true, state: "enabled_awaiting_first_run" })) });
    expect(await pauseLeaveAutomation({ job: "leave_accrual", requestId: REQ })).toMatchObject({ status: "uncertain", now: "on", message: expect.stringContaining("still on") });
    use({ owner_leave_automation_set: broken(), owner_leave_automation_state: ok(stateJson()) });
    expect(await pauseLeaveAutomation({ job: "leave_accrual", requestId: REQ })).toMatchObject({ status: "uncertain", now: "off", message: expect.stringContaining("off now") });
    use({ owner_leave_automation_set: broken(), owner_leave_automation_state: broken() });
    expect(await pauseLeaveAutomation({ job: "leave_accrual", requestId: REQ })).toMatchObject({ status: "uncertain", now: "unknown" });
    expect(await pauseLeaveAutomation({ job: "leave_accrual", requestId: "x" })).toMatchObject({ status: "failed" });
  });
  it("a replayed old enable answer for a pause request, or a replayed pause after the job came back on, reads the state first", async () => {
    use({ owner_leave_automation_set: ok({ status: "paused", job: "leave_accrual", enabled: false, state_version: 5, request_id: REQ, replayed: true }), owner_leave_automation_state: ok(stateJson({ enabled: true, state: "enabled_awaiting_first_run" })) });
    expect(await pauseLeaveAutomation({ job: "leave_accrual", requestId: REQ })).toMatchObject({ status: "uncertain" });
  });
});

describe("Review records a GENUINE server review (the proof the database requires before it will switch on)", () => {
  it("after the owner is verified with the user client and the effect is computed, the service client records the review with the owner's id from the verified session and the exact state version, fingerprint and effect hash", async () => {
    use(baseAnswers());
    const res = await reviewLeaveAutomation({ job: "leave_accrual" });
    expect(res).toMatchObject({ status: "ok", view: { review: { effectHash: "h1" } } });
    expect(recorded()).toHaveLength(1);
    expect(recorded()[0]![1]).toEqual({ p_actor: OWNER_ID, p_job: "leave_accrual", p_state_version: 3, p_readiness_fingerprint: "fp-1", p_effect_hash: "h1" });
  });
  it("the owner's id never comes from the browser: Review takes only a job, and a forged actor/userId field is ignored", async () => {
    use(baseAnswers());
    await reviewLeaveAutomation({ job: "leave_accrual", actor: "someone-else", userId: "u2", p_actor: "u3" } as never);
    expect(recorded()[0]![1]).toMatchObject({ p_actor: OWNER_ID });
  });
  it("nothing is recorded for a non-owner, and the service client is never even created", async () => {
    use({ ...baseAnswers(), owner_leave_automation_state: denied(), leave_automation_readiness: denied() });
    expect(await reviewLeaveAutomation({ job: "leave_accrual" })).toEqual({ status: "denied" });
    expect(admin.create).not.toHaveBeenCalled();
  });
  it("no verified session user means nothing is recorded (it cannot be a real review)", async () => {
    const f = fakeClient(baseAnswers(), null);
    clientHolder.client = f.client;
    expect(await reviewLeaveAutomation({ job: "leave_accrual" })).toMatchObject({ status: "denied" });
    expect(recorded()).toEqual([]);
  });
  it("when the database says the review is out of date (record_review answers review_again) the changed-review response is returned with the fresh view", async () => {
    use(baseAnswers());
    admin.rpc.mockResolvedValue({ data: { status: "review_again" }, error: null });
    expect(await reviewLeaveAutomation({ job: "leave_accrual" })).toMatchObject({ status: "review_again", message: expect.stringContaining("Something changed") });
  });
  it("a failed recording is 'could not record the review': no Enable can follow from it", async () => {
    use(baseAnswers());
    admin.rpc.mockResolvedValue({ data: null, error: { message: "boom" } });
    const res = await reviewLeaveAutomation({ job: "leave_accrual" });
    expect(res).toMatchObject({ status: "failed", message: expect.stringContaining("Could not record the review") });
    admin.rpc.mockResolvedValue({ data: { status: "something-else" }, error: null });
    expect(await reviewLeaveAutomation({ job: "leave_accrual" })).toMatchObject({ status: "failed" });
  });
  it("a server that is missing its data key answers with the setup sentence and builds NO service client", async () => {
    vi.stubEnv("SUPABASE_SERVICE_ROLE_KEY", "");
    use(baseAnswers());
    const res = await reviewLeaveAutomation({ job: "leave_accrual" });
    expect(res).toMatchObject({ status: "failed", message: expect.stringContaining("SUPABASE_SERVICE_ROLE_KEY") });
    expect(admin.create).not.toHaveBeenCalled();
  });
});

describe("Enable order: setup first, then recompute, then the database", () => {
  it("a server that needs setup answers 'not ready' BEFORE any service client exists, any planner runs or the database is asked", async () => {
    vi.stubEnv("CRON_SECRET", "");
    const f = use(baseAnswers());
    expect(await enableLeaveAutomation(enableInput())).toMatchObject({ status: "not_ready", reasons: [expect.stringContaining("CRON_SECRET")] });
    expect(admin.create).not.toHaveBeenCalled();
    expect(build).not.toHaveBeenCalled();
    expect(sets(f)).toEqual([]);
  });
  it("a changed effect never reaches the database's switch call, and the changed view is returned", async () => {
    const f = use(baseAnswers());
    build.mockResolvedValue(good("h2"));
    expect(await enableLeaveAutomation(enableInput())).toMatchObject({ status: "review_again" });
    expect(sets(f)).toEqual([]);
  });
  it("the database's own 'review_again' (no genuine review, a stale one, another job's) is surfaced as review_again", async () => {
    use({ ...baseAnswers(), owner_leave_automation_set: ok({ status: "review_again", readiness: readinessJson({ fingerprint: "fp-1" }) }) });
    expect(await enableLeaveAutomation(enableInput())).toMatchObject({ status: "review_again", message: expect.stringContaining("Something changed") });
  });
});
