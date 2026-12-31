/**
 * @vitest-environment jsdom
 */
import { renderToStaticMarkup } from "react-dom/server";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { failing, fakeSupabase, row, rows, type FakeResult } from "@/test/fake-supabase";

vi.mock("server-only", () => ({}));
vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));
vi.mock("next/navigation", () => ({ useRouter: () => ({ push: vi.fn(), refresh: vi.fn() }), usePathname: () => "/approvals", redirect: vi.fn() }));
vi.mock("@/lib/log", () => ({ logServerError: vi.fn() }));
vi.mock("./decision-buttons", () => ({ DecisionButtons: () => <button type="button">Decide</button> }));
vi.mock("./recovery-credit-decision-form", () => ({ RecoveryCreditDecisionForm: () => null }));
vi.mock("./round-a-controls", () => ({ ApplyChangeForm: () => null, WithdrawChangeForm: () => null, AuthorisePayForm: () => <button type="button">Authorise</button>, FactsForm: () => null, CorrectionAnswerForm: () => <button type="button">Answer</button>, CorrectionReviewForm: () => null, GapAnswerForm: () => null }));
vi.mock("../employees/[id]/pay-change-approval-controls", () => ({ DecidePayChange: () => <button type="button">Approve pay change</button>, WithdrawPayChange: () => null }));

let tables: Record<string, FakeResult | (() => FakeResult)> = {};
let rpcs: Record<string, FakeResult | (() => FakeResult)> = {};
let grants: { role: string; companyId: string | null }[] = [];
const NO_LEAVE_CHANGES = row({ to_decide: [], for_hr: [] });
vi.mock("@/lib/supabase/server", () => ({ createClient: async () => fakeSupabase(tables, { leave_changes_to_act_on: NO_LEAVE_CHANGES, ...rpcs }) }));
vi.mock("@/lib/auth/session", () => ({ getCurrentSession: async () => ({ userId: "u1", employeeId: "e1", email: null, fullName: "Person", grants }) }));
const payChanges = vi.hoisted(() => ({ rows: [] as Record<string, unknown>[] }));
vi.mock("@/lib/hr/pay-change-approvals", async (actual) => ({ ...(await actual<object>()), parsePayChangeApprovals: () => payChanges.rows }));

import ApprovalsPage from "./page";

const payChange = (o: Record<string, unknown>) => ({ id: "p1", employee_id: "e2", employee_name: "Fictional Person", company_name: "Fictional Co", kind: "change", status: "waiting", my_part: "approve", stale: false, approvers: ["x"], currency: "AED", current_base_salary: 1, current_allowances: {}, proposed_base_salary: 2, proposed_allowances: {}, basic_difference: 1, allowance_difference: 0, proposed_effective_date: "2026-12-01", prepared_at: "2026-11-01", prepared_by_name: "Fictional Preparer", reason: "Review", next_step: "A second person approves.", approved_payroll_runs: [], ...o });
const notice = (o: Record<string, unknown>) => ({ id: "n1", kind: "attendance", mine: true, employee_name: "Fictional Person", effective: false, adverse: true, status: "open", revision: 1, effect: "Your hours for 12 May would change.", changed_by: "Fictional HR", changed_at: "2026-05-13T08:00:00Z", time_zone: "Asia/Dubai", reason: "Fictional reason", can_respond: true, facts: [], ...o });

async function page() {
  const html = renderToStaticMarkup(await ApprovalsPage());
  const doc = new DOMParser().parseFromString(html, "text/html");
  return { html, summary: doc.querySelector('[data-testid="approvals-summary"]')!.textContent, actionable: doc.querySelectorAll("[data-actionable]"), next: [...doc.querySelectorAll("button")].some((b) => b.textContent === "Review next") };
}

beforeEach(() => {
  tables = { approvals: rows([]), leave_requests: rows([]), employees: rows([]), recovery_credit_requests: rows([]), notifications: rows([]), profiles: row({ is_active: true, account_status: "active" }) };
  rpcs = { comp_day_spendable_many: rows([]) };
  grants = [];
  payChanges.rows = [];
});

describe("Approvals: the count, the empty state, Review next and the sections agree", () => {
  it("a pay change alone is counted, is where Review next goes, and is never beside an all-clear", async () => {
    grants = [{ role: "finance", companyId: "c1" }];
    rpcs = { ...rpcs, list_pay_change_approvals: rows([]), payroll_runs_to_decide: rows([]), payroll_release_exception_list: rows([]) };
    payChanges.rows = [payChange({}), payChange({ id: "p2", my_part: "prepared" })];
    const p = await page();
    expect(p.summary).toBe("1 item needs your action.");
    expect(p.next).toBe(true);
    expect(p.actionable).toHaveLength(1);
    expect(p.actionable[0]!.textContent).toContain("You can approve or decline this");
    expect(p.html).not.toContain("Nothing waiting on you");
  });

  it("a held correction alone is counted and reachable", async () => {
    rpcs = { ...rpcs, hr_correction_notices_list: rows([notice({})]) };
    const p = await page();
    expect(p.summary).toBe("1 item needs your action.");
    expect(p.actionable).toHaveLength(1);
    expect(p.actionable[0]!.textContent).toContain("Your hours for 12 May would change.");
    expect(p.next).toBe(true);
  });

  it("mixed decisions and read-only notices: only what can be acted on is counted, once", async () => {
    rpcs = { ...rpcs, hr_correction_notices_list: rows([notice({}), notice({ id: "n2", can_respond: false })]) };
    tables = { ...tables, notifications: rows([{ id: "x", payload: { text: "Fictional notice." }, created_at: "2026-11-01T08:00:00Z" }]) };
    const p = await page();
    expect(p.summary).toBe("1 item needs your action.");
    expect(p.actionable).toHaveLength(1);
    expect(p.html).toContain("Fictional notice.");
  });

  it("a failed section: no total, no all-clear", async () => {
    rpcs = { ...rpcs, hr_correction_notices_list: failing() };
    const p = await page();
    expect(p.summary).toBe("Some approvals could not load, so there may be more than shown.");
    expect(p.html).not.toContain("Nothing waiting on you");
    expect(p.summary).not.toMatch(/\d/);
    expect(p.next).toBe(false);
  });

  it("genuinely empty", async () => {
    const p = await page();
    expect(p.summary).toBe("Nothing needs your action.");
    expect(p.html).toContain("Nothing waiting on you right now.");
    expect(p.actionable).toHaveLength(0);
    expect(p.next).toBe(false);
  });
});
