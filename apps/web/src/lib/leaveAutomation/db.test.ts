import { describe, expect, it } from "vitest";
import { isOperator, parseOwnerState, parseReadiness, parseRecordReview, parseSetResult, readOwnerState, readReadiness, recordReview, setSwitch } from "./db";
import { broken, denied, fakeClient, ok, readinessJson, stateJson } from "./fixtures";

describe("the database adapter parses strictly and tells a refusal from a failed read", () => {
  it("reads readiness and the owner's state in the documented shape", () => {
    const r = parseReadiness(readinessJson())!;
    expect(r).toMatchObject({ eligible: 8, confirmedBoth: 6, left: 2, fingerprint: "fp-1", firstActivation: true });
    expect(r.jobs.leave_accrual).toEqual({ enabled: false, stateVersion: 3, ready: true, reasons: [] });
    const s = parseOwnerState(stateJson({ enabled: true, state: "last_ok", last_run: { status: "success", reason_code: null, counts: { posted: 12, held: 2 }, at: "2026-12-19T02:30:00Z" } }))!;
    expect(s.leave_accrual).toMatchObject({ enabled: true, state: "last_ok", lastRun: { status: "success", at: "2026-12-19T02:30:00Z", counts: { posted: 12, held: 2 } } });
  });

  it("anything not in the documented shape is unreadable, never a default (no 'zero people checked', no 'off')", () => {
    expect(parseReadiness(null)).toBeNull();
    expect(parseReadiness({ ...readinessJson(), fingerprint: "" })).toBeNull();
    expect(parseReadiness({ ...readinessJson(), jobs: { leave_accrual: { enabled: false } } })).toBeNull();
    expect(parseReadiness({ ...readinessJson(), eligible: "8" })).toBeNull();
    expect(parseOwnerState({ operator: false, jobs: [] })).toBeNull();
    expect(parseOwnerState({ operator: true, jobs: [] })).toBeNull(); // both jobs must be present
    expect(parseOwnerState(stateJson({ state: "healthy" }))).toBeNull(); // an invented state is not accepted
    expect(parseSetResult({ status: "enabled" })).toBeNull();
    expect(parseSetResult({ status: "who-knows" })).toBeNull();
  });

  it("a database refusal (42501 or the plain owner message) is 'denied'; any other error is 'failed' (could not load)", async () => {
    expect(await readReadiness(fakeClient({ leave_automation_readiness: denied() }).client)).toMatchObject({ ok: false, kind: "denied" });
    expect(await readOwnerState(fakeClient({ owner_leave_automation_state: broken() }).client)).toMatchObject({ ok: false, kind: "failed" });
    expect(await isOperator(fakeClient({ leave_automation_is_operator: ok("yes") }).client)).toMatchObject({ ok: false, kind: "failed" });
    const throwing = { rpc: () => { throw new Error("network down"); } };
    expect(await readReadiness(throwing as never)).toMatchObject({ ok: false, kind: "failed", message: "network down" });
  });

  it("setSwitch sends exactly the documented arguments and nothing that identifies a person", async () => {
    const f = fakeClient({ owner_leave_automation_set: ok({ status: "paused", job: "comp_day_expiry", enabled: false, state_version: 4, request_id: "r1" }) });
    const res = await setSwitch(f.client, { job: "comp_day_expiry", enable: false, stateVersion: 0, readinessFingerprint: null, reviewHash: null, requestId: "r1" });
    expect(res).toEqual({ ok: true, value: { status: "paused", job: "comp_day_expiry", enabled: false, stateVersion: 4, requestId: "r1", replayed: false } });
    expect(Object.keys(f.calls[0]!.args!).sort()).toEqual(["p_enable", "p_job", "p_readiness_fingerprint", "p_request_id", "p_review_hash", "p_state_version"]);
  });

  it("review_again and not_ready carry the fresh readiness, parsed with the same strictness", () => {
    expect(parseSetResult({ status: "review_again", readiness: readinessJson({ fingerprint: "fp-2" }) })).toMatchObject({ status: "review_again", readiness: { fingerprint: "fp-2" } });
    expect(parseSetResult({ status: "not_ready", reasons: ["2 left"], readiness: null })).toEqual({ status: "not_ready", reasons: ["2 left"], readiness: null });
  });

  it("readiness carries the outside-scope aggregate: distinct people, their lots and days, and how many are suspect", () => {
    const r = parseReadiness(readinessJson({ posting_outside_reviewed: { annual: 0, recovery: 2, recovery_lots: 3, recovery_days: 5.5, held_for_review: 1 } }))!;
    expect(r.postingOutsideReviewed).toEqual({ annual: 0, recovery: 2, recoveryLots: 3, recoveryDays: 5.5, heldForReview: 1 });
  });

  it("record_review is called on the service client with exactly the documented arguments, and only 'recorded' / 'review_again' answers are understood", async () => {
    const f = fakeClient({ leave_automation_record_review: ok({ status: "recorded", review_id: "r-1" }) });
    const res = await recordReview(f.client, { actorUserId: "u-1", job: "comp_day_expiry", stateVersion: 3, readinessFingerprint: "fp-1", effectHash: "h1" });
    expect(res).toEqual({ ok: true, value: { status: "recorded" } });
    expect(f.calls[0]).toEqual({ fn: "leave_automation_record_review", args: { p_actor: "u-1", p_job: "comp_day_expiry", p_state_version: 3, p_readiness_fingerprint: "fp-1", p_effect_hash: "h1" } });
    expect(parseRecordReview({ status: "review_again" })).toEqual({ status: "review_again" });
    expect(parseRecordReview({ status: "recorded" })).toBeNull(); // a recorded review always carries its id
    expect(parseRecordReview({ status: "yes" })).toBeNull();
    expect(await recordReview(fakeClient({ leave_automation_record_review: broken() }).client, { actorUserId: "u", job: "leave_accrual", stateVersion: 1, readinessFingerprint: "f", effectHash: "h" })).toMatchObject({ ok: false, kind: "failed" });
  });
});
