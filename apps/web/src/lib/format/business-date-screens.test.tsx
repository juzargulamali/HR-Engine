/**
 * @vitest-environment jsdom
 */
import { describe, expect, it, vi } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";

vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh: vi.fn(), push: vi.fn() }) }));
vi.mock("@/lib/actions/employmentChanges", () => ({ decidePayChange: vi.fn(), withdrawPayChange: vi.fn(), recordEmploymentChange: vi.fn() }));
vi.mock("@/lib/actions/expenses", () => ({ removeUnusedUploads: vi.fn() }));

import { resolveCountryTimeZone } from "@enginious-hr/domain";
import { PayChangeApprovalsCard } from "@/app/(app)/employees/[id]/pay-change-approvals";
import { UnusedUploads } from "@/app/(app)/reimbursements/unused-uploads";
import { RecoveryCreditsWaitingOnHr } from "@/app/(app)/approvals/recovery-credits-waiting";
import { loadRecordNotices, RecordNotices } from "@/app/(app)/approvals/record-notices";
import { leaveWaitingLines, parseLeaveWaitingState } from "@/lib/leave/waiting";

/** 20:30 UTC on 29 December: already the 30th in Dubai, still the 29th in Riyadh and Warsaw. */
const AT = "2026-12-29T20:30:00Z";
const change = { id: "a1", employee_id: "e1", employee_name: "Fictional Technician", company_name: "Fictional Alpha LLC", kind: "change" as const, new_job_title: null, currency: "AED", current_effective_from: "2024-01-01", current_base_salary: 5000, current_allowances: {}, proposed_effective_date: "2026-12-29", proposed_base_salary: 5600, proposed_allowances: {}, basic_difference: 600, allowance_difference: 0, reason: "Fictional", status: "waiting" as const, stale: false, prepared_by_name: "Fictional First HR", prepared_at: AT, decided_by_name: null, decision_note: null, approvers: [], resolvers: [], approved_payroll_runs: [], my_part: "view" as const, next_step: "Waiting." };

/** A notices table with one row, read by a person whose employee record is in `country`. */
const client = (country: string) => ({
  from: (table: string) => {
    const result = table === "employees" ? { data: { country_code: country }, error: null } : { data: [{ id: "n1", payload: { text: "Fictional notice" }, created_at: AT }], error: null };
    const q: Record<string, unknown> = {};
    for (const m of ["select", "eq", "in", "is", "order", "limit"]) q[m] = () => q;
    q.maybeSingle = async () => result;
    q.then = (ok: (v: unknown) => unknown) => Promise.resolve(result).then(ok);
    return q;
  },
});

describe.each([["AE", "30 Dec 2026"], ["SA", "29 Dec 2026"], ["PL", "29 Dec 2026"]])("screens date 20:30 UTC on 29 Dec in %s's own zone", (country, day) => {
  const timeZone = resolveCountryTimeZone(country);
  it("pay change waiting (the effective date, a date with no time, never moves)", () => {
    const html = renderToStaticMarkup(<PayChangeApprovalsCard load={{ state: "ok", approvals: [change] }} showEmployee retryHref="/approvals" timeZone={timeZone} />);
    expect(html).toContain(`on ${day}`);
    expect(html).toMatch(/29 Dec(ember)? 2026/); // proposed effective date
  });
  it("unused uploads and Recovery Leave on hold", () => {
    expect(renderToStaticMarkup(<UnusedUploads files={[{ path: "a/b/receipts/x.pdf", uploaded_at: AT }]} timeZone={timeZone} />)).toContain(day);
    expect(renderToStaticMarkup(<RecoveryCreditsWaitingOnHr load={{ state: "ok", rows: [{ employeeId: "e1", employeeName: "Fictional", onHold: 1, undated: 0, oldestHoldAt: AT, holdReasons: null }] }} timeZone={timeZone} />)).toContain(`since ${day}`);
  });
  it("record notices, read through the person's own employee record", async () => {
    const load = await loadRecordNotices(client(country) as never, "u1", "e1");
    expect(renderToStaticMarkup(<RecordNotices load={load} />)).toContain(day);
  });
  it("a waiting leave request says since which day the reviewer has had it", () => {
    const state = parseLeaveWaitingState({ request_id: "r1", status: "submitted", waiting: true, step: { approval_id: "a1", state: "with_reviewer", owner: "reviewer", role: "Manager", reviewer_name: "Fictional Manager", reason: null, since: AT }, advance: null, reviews: [], recovery_exception: null })!;
    expect(leaveWaitingLines(state, "requester", { timeZone })[0]!.text).toContain(`since ${day}.`);
  });
});
