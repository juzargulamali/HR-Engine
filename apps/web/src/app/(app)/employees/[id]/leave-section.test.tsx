/**
 * @vitest-environment jsdom
 */
import { renderToStaticMarkup } from "react-dom/server";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { makeFacts } from "@/lib/hr/leaveBalanceFixtures";

// MOCKED: the Supabase client (balances, spendable, requests and the two leave RPCs) and the client form (tested on its own in confirm-leave-balances-form.test.tsx).
vi.mock("server-only", () => ({}));
vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh: vi.fn() }) }));
vi.mock("./overnight-recovery-form", () => ({ OvernightRecoveryForm: () => null }));
vi.mock("./confirm-leave-balances-form", () => ({ ConfirmLeaveBalancesCard: ({ facts, automationLines }: { facts: { annual: { status: string } }; automationLines?: string[] | null }) => <div data-testid="form-stub" data-annual={facts.annual.status}>{(automationLines ?? []).join("|")}</div> }));
const s: { facts: { data: unknown; error: unknown }; automation: { data: unknown; error: unknown }; spendable: { data: unknown; error: unknown } } = { facts: { data: null, error: null }, automation: { data: null, error: null }, spendable: { data: 25, error: null } };
vi.mock("@/lib/supabase/server", () => ({
  createClient: async () => ({
    rpc: async (name: string) => (name === "hr_leave_balance_facts" ? s.facts : name === "hr_leave_automation_status" ? s.automation : s.spendable),
    from(table: string) {
      const rows = table === "leave_balances" ? [{ leave_type_code: "annual", balance_days: 16 }] : [];
      const q: Record<string, unknown> = { eq: () => q, order: () => q, limit: () => q, then: (ok: (v: unknown) => unknown) => ok({ data: rows, error: null }) };
      return { select: () => q };
    },
  }),
}));

import { LeaveSection } from "./leave-section";

const render = async (props: Parameters<typeof LeaveSection>[0]) => renderToStaticMarkup(await LeaveSection(props));
const hr = { employeeId: "e1", canDecide: true, confirmBalances: { employeeName: "Test Person", companyName: "Test Co", open: false } };

beforeEach(() => {
  s.facts = { data: makeFacts({ annual: { status: "confirmed" }, recovery: { status: "pending" } }), error: null };
  s.automation = { data: [{ job_key: "leave_accrual", enabled: false }], error: null };
  s.spendable = { data: 25, error: null };
});

describe("Leave tab: Confirm leave balances (HR Admin)", () => {
  it("shows the card with the facts, the automation line and the confirmed state beside the unchanged shared figures", async () => {
    const html = await render(hr);
    expect(html).toContain('data-testid="form-stub"');
    expect(html).toContain('data-annual="confirmed"');
    expect(html).toContain("Annual Leave accrual: off.");
    expect(html).toContain("16 days");           // the ledger figure, unchanged
    expect(html).toContain("25 days");           // the shared spendable Recovery figure, unchanged
    expect(html).toMatch(/data-testid="annual-card-status"[^>]*data-status="confirmed"/);
    expect(html).toMatch(/data-testid="recovery-card-status"[^>]*data-status="pending"/);
  });
  it("the card sits under the balance summary and above the requests and histories", async () => {
    const html = await render(hr);
    const card = html.indexOf('data-testid="form-stub"');
    expect(card).toBeGreaterThan(html.indexOf('data-testid="recovery-card-status"'));
    expect(card).toBeLessThan(html.indexOf("Recovery Leave earning (Reporting Manager"));
    expect(card).toBeLessThan(html.indexOf("<table"));
  });
  it("a failed facts read says it could not load and withholds the form (never zero)", async () => {
    s.facts = { data: null, error: { message: "boom" } };
    const html = await render(hr);
    expect(html).toContain("Could not load the leave balances to confirm");
    expect(html).toContain("not zero days");
    expect(html).not.toContain('data-testid="form-stub"');
    expect(html).toContain("16 days");   // the rest of the tab still loads
  });
  it("a failed automation read does not hide the form", async () => {
    s.automation = { data: null, error: { message: "boom" } };
    expect(await render(hr)).toContain('data-testid="form-stub"');
  });
  it("someone who cannot confirm (employee, manager) sees the balances but no card and no status call", async () => {
    const html = await render({ employeeId: "e1" });
    expect(html).not.toContain("form-stub");
    expect(html).not.toContain("annual-card-status");
    expect(html).toContain("16 days");
  });
});
