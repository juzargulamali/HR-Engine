import { describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));

import { companyCounts, type PostedRow } from "@/lib/cron/automationJob";
import { parseOwnerState } from "./db";
import { rowView } from "./server";
import { rowText } from "./wording";
import { stateJob } from "./fixtures";

/**
 * What the owner sees for the LAST RUN is read from the counts the two routes really store: `{ by_company, total: {...}, skipped, ... }` (route-shaped fixtures are built with the routes' own
 * companyCounts / tally, never typed by hand). Owner state strips `by_company` and keeps the nested `total`. A genuine zero is told apart from a result that is missing or unreadable.
 */
const C1 = "aaaaaaaa-0000-0000-0000-00000000000a";
const C2 = "bbbbbbbb-0000-0000-0000-00000000000b";
const row = (company: string, outcome: PostedRow<{ c: string }>["outcome"], reasonCode: string | null = null): PostedRow<{ c: string }> => ({ row: { c: company }, outcome, reason: null, reasonCode });
const stored = (results: PostedRow<{ c: string }>[], extra: Parameters<typeof companyCounts>[2] = {}, more: Record<string, number> = {}) => ({ ...companyCounts(results, (r) => r.c, extra), ...more });
/** The owner state the database returns: by_company is stripped, the nested total stays. */
const ownerCounts = (s: { by_company: unknown; total: unknown }, more: Record<string, number> = {}) => ({ total: s.total, ...more });
const stateWith = (counts: unknown, status = "success", state = "last_ok") => parseOwnerState({ operator: true, jobs: [stateJob("leave_accrual", { enabled: true, state, last_run: { status, reason_code: null, at: "2026-12-19T02:30:00Z", counts } }), stateJob("comp_day_expiry")] })!;
const view = (counts: unknown, status?: string, state?: string) => rowView("leave_accrual", stateWith(counts, status, state).leave_accrual).status!.lastRun!;

describe("stored route counts { by_company, total } are read, not shown as zeros", () => {
  it("an Annual run that posted 3 and held 2 shows 3 posted and 2 held (nested total)", () => {
    const s = stored([row(C1, "posted"), row(C1, "posted"), row(C2, "posted")], { held: [{ companyId: C1 }, { companyId: C2 }] }, { skipped: 4, blocked: 0, policy_gaps: 0 });
    expect(view(ownerCounts(s, { skipped: 4 }))).toMatchObject({ posted: 3, held: 2 });
  });
  it("a Recovery run: confirmation_pending / not_in_scope refusals are holds already folded into total.held (counted once); the unconfirmed list is not added again", () => {
    const s = stored([row(C1, "posted"), row(C1, "refused", "confirmation_pending"), row(C2, "refused", "not_in_scope")], { held: [{ companyId: C1 }], unconfirmed: [{ companyId: C1 }, { companyId: C2 }] });
    expect(view(ownerCounts(s))).toMatchObject({ posted: 1, held: 3 });
  });
  it("a run with nothing to do (empty total) is a genuine zero, not 'not available'", () => {
    expect(view(ownerCounts(stored([]), { skipped: 7 }))).toMatchObject({ posted: 0, held: 0 });
  });
  it("historical flat counts still read (held plus confirmation_pending plus not_in_scope)", () => {
    expect(view({ posted: 12, held: 2 })).toMatchObject({ posted: 12, held: 2 });
    expect(view({ posted: 1, confirmation_pending: 2, not_in_scope: 1 })).toMatchObject({ posted: 1, held: 3 });
  });
  it("missing, empty or unreadable counts say 'Result not available', never 0", () => {
    for (const bad of [{}, null, "x", [], { total: "x" }, { total: { posted: "3" } }]) {
      const v = view(bad);
      expect(v.posted).toBeNull();
      expect(v.held).toBeNull();
    }
    const text = rowText({ job: "leave_accrual", status: { enabled: true, paused: false, state: "last_ok", stateVersion: 4, since: null, lastRun: view({}) } }, null).line;
    expect(text).toContain("Result not available");
    expect(text).not.toMatch(/posted 0/);
  });
  it("a partial run is shown as 'Partly done' with what was posted and held after a reload", () => {
    const s = stored([row(C1, "posted"), row(C1, "stale")], { held: [{ companyId: C2 }] });
    const lastRun = view(ownerCounts(s), "partial", "last_partial");
    const line = rowText({ job: "leave_accrual", status: { enabled: true, paused: false, state: "last_partial", stateVersion: 4, since: null, lastRun } }, null).line;
    expect(line).toContain("Partly done");
    expect(line).toContain("posted 1");
    expect(line).toContain("1 held");
  });
});
