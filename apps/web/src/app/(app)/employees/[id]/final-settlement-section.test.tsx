/**
 * @vitest-environment jsdom
 */
import { cloneElement, isValidElement, type ReactElement, type ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { failing, fakeSupabase, row, rows, type FakeResult } from "@/test/fake-supabase";

/** Round 2 Finance: the saved statutory leave-encashment rate is shown with who saved it and when, and can be changed; no formula is touched. */
vi.mock("server-only", () => ({}));
vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));
vi.mock("@/lib/actions/employees");
vi.mock("@/lib/actions/polandTermination");

const down = failing();
let tables: Record<string, FakeResult | (() => FakeResult)> = {};
vi.mock("@/lib/supabase/server", () => ({
  createClient: async () => {
    const base = fakeSupabase(tables, { resolve_policy: row(null) });
    return { ...base, from: (t: string) => (tables[t] === undefined ? base.from("__down__") : base.from(t)) };
  },
}));

beforeEach(() => { tables = { __down__: down }; });

async function settle(node: unknown): Promise<unknown> {
  if (Array.isArray(node)) return Promise.all(node.map(settle));
  if (!isValidElement(node)) return node;
  const el = node as ReactElement<{ children?: unknown }>;
  if (typeof el.type === "function" && el.type.constructor.name === "AsyncFunction") return settle(await (el.type as (p: unknown) => Promise<unknown>)(el.props));
  if (el.props.children === undefined) return el;
  return cloneElement(el, undefined, ...([await settle(el.props.children)].flat() as ReactNode[]));
}
const rendered = async (node: Promise<unknown> | unknown) => renderToStaticMarkup((await settle(await node)) as never);
const base = { compensation_details: row({ base_salary: "6000", currency: "SAR" }), leave_balances: row({ balance_days: 10 }), reimbursement_claims: rows([]), employee_loans: rows([]) };
const props = { employeeId: "e9", countryCode: "SA", hireDate: "2020-01-01", terminationDate: "2026-10-01" };

describe("Final settlement: the saved statutory rate", () => {
  it("shows the saved rate with who saved it and when, and offers to change it", async () => {
    tables = { ...base, termination_settlement_inputs: row({ leave_encashment_daily_rate: "200", entered_by: "u7", entered_at: "2026-09-30T08:15:00Z" }), profiles: row({ full_name: "Hana Hr", email: "hana@example.com" }) };
    const { FinalSettlementSection } = await import("./final-settlement-section");
    const html = await rendered(FinalSettlementSection(props));
    expect(html).toContain("SAR 200.00");
    expect(html).toContain("Saved by Hana Hr on 2026-09-30 08:15 UTC");
    expect(html).toContain("Save new rate");
    expect(html).toContain("Total settlement");
  });

  it("a name that cannot be read is said so; the figures stay", async () => {
    tables = { ...base, termination_settlement_inputs: row({ leave_encashment_daily_rate: "200", entered_by: "u7", entered_at: "2026-09-30T08:15:00Z" }), profiles: failing() };
    const { FinalSettlementSection } = await import("./final-settlement-section");
    const html = await rendered(FinalSettlementSection(props));
    expect(html).toContain("name could not be loaded");
    expect(html).toContain("Total settlement");
  });

  it("with no saved rate it is still blocked and asks for one; an unreadable rate shows no figure", async () => {
    const { FinalSettlementSection } = await import("./final-settlement-section");
    tables = { ...base, termination_settlement_inputs: row(null) };
    const blocked = await rendered(FinalSettlementSection(props));
    expect(blocked).toContain("Settlement preparation is blocked");
    expect(blocked).toContain("Save rate");
    expect(blocked).not.toContain("Total settlement");
    tables = { ...base, termination_settlement_inputs: failing() };
    const failed = await rendered(FinalSettlementSection(props));
    expect(failed).toContain("Could not load the final settlement inputs");
    expect(failed).not.toContain("Total settlement");
  });

  it("a UAE settlement shows no statutory rate box", async () => {
    tables = { ...base };
    const { FinalSettlementSection } = await import("./final-settlement-section");
    const html = await rendered(FinalSettlementSection({ ...props, countryCode: "AE" }));
    expect(html).not.toContain("settlement-rate-saved");
    expect(html).toContain("Total settlement");
  });
});

describe("Final settlement: reimbursement claims in different currencies", () => {
  const WARN = "A combined total is not available because these claims are in different currencies.";
  const run = async (claims: { total_amount: string; currency: string }[]) => {
    tables = { ...base, reimbursement_claims: rows(claims) };
    const { FinalSettlementSection } = await import("./final-settlement-section");
    return rendered(FinalSettlementSection({ ...props, countryCode: "AE" }));
  };
  const text = (html: string) => html.replace(/<[^>]+>/g, " ").replace(/\s+/g, " ");

  it("single currency (the salary currency): the figures are exactly what they were, with no warning", async () => {
    const t = text(await run([{ total_amount: "100", currency: "SAR" }, { total_amount: "50.5", currency: "SAR" }]));
    expect(t).toContain("Pending approved reimbursements SAR 150.5");
    expect(t).toContain("Total settlement SAR ");
    expect(t).not.toContain("combined total is not available");
    const none = text(await run([]));
    expect(none).toContain("Pending approved reimbursements SAR 0");
  });

  it("two currencies: each is shown separately, a warning explains, and no combined total is presented as final", async () => {
    const t = text(await run([{ total_amount: "100", currency: "SAR" }, { total_amount: "40", currency: "USD" }, { total_amount: "10", currency: "USD" }]));
    expect(t).toContain("SAR 100 + USD 50");
    expect(t).toContain(WARN);
    expect(t).not.toContain("Total settlement SAR");
    expect(t).toContain("Total not available");
  });

  it("a single claim currency that is not the salary currency is not labelled as salary currency", async () => {
    const t = text(await run([{ total_amount: "75", currency: "USD" }]));
    expect(t).toContain("USD 75");
    expect(t).not.toContain("Pending approved reimbursements SAR 75");
    expect(t).toContain(WARN);
  });
});

describe("Final settlement: loans and cash advances in different currencies", () => {
  const WARN_LOAN = "A combined total is not available because a loan or cash advance is in a currency other than the salary currency (SAR).";
  const text = (html: string) => html.replace(/<[^>]+>/g, " ").replace(/\s+/g, " ");
  type Loan = { loan_type: string; amount: string; currency: string };
  const run = async (loans: Loan[] | FakeResult, claims: { total_amount: string; currency: string }[] = []) => {
    tables = { ...base, reimbursement_claims: rows(claims), employee_loans: Array.isArray(loans) ? rows(loans) : loans };
    const { FinalSettlementSection } = await import("./final-settlement-section");
    return text(await rendered(FinalSettlementSection({ ...props, countryCode: "AE" })));
  };

  it("salary-currency loans only: figures and total are byte-identical to the old computation (all loans summed)", async () => {
    const { computeFinalSettlement } = await import("@enginious-hr/domain");
    const old = computeFinalSettlement({ hireDate: props.hireDate, terminationDate: props.terminationDate, dailyRate: 6000 / 30, unusedLeaveDays: 10, pendingApprovedReimbursements: 0, outstandingLoans: 300.25 + 99.75, eosbPolicy: null });
    const t = await run([{ loan_type: "loan", amount: "300.25", currency: "SAR" }, { loan_type: "cash_advance", amount: "99.75", currency: "SAR" }]);
    expect(t).toContain(`Outstanding loans / cash advances −SAR ${old.loanDeductionsAmount}`);
    expect(t).toContain(`Total settlement SAR ${old.totalAmount}`);
    expect(t).not.toContain("combined total is not available");
    expect(t).not.toContain("Total not available");
  });

  it("a loan in another currency alone: shown with its currency and the sign, not deducted, total withheld, reconciliation listed", async () => {
    const none = await run([]);
    const t = await run([{ loan_type: "loan", amount: "500", currency: "USD" }]);
    expect(t).toContain("Outstanding loans / cash advances −SAR 0 −USD 500 (Loan)");
    expect(t).toContain(WARN_LOAN);
    expect(t).toContain("Total not available");
    expect(t).not.toContain("Total settlement");
    expect(t).toContain("Deduct loan USD 500");
    const subtotal = /comes to SAR ([\d.]+)\./.exec(t)?.[1];
    expect(none).toContain(`Total settlement SAR ${subtotal}`); // the salary-currency subtotal equals what the total is with no loans
  });

  it("a cash advance in another currency next to a salary-currency loan: only the salary-currency one is deducted", async () => {
    const t = await run([{ loan_type: "loan", amount: "100", currency: "SAR" }, { loan_type: "cash_advance", amount: "40", currency: "USD" }, { loan_type: "cash_advance", amount: "10", currency: "USD" }]);
    expect(t).toContain("−SAR 100 −USD 40 (Cash advance) −USD 10 (Cash advance)");
    expect(t).toContain("Deduct cash advance USD 40");
    expect(t).toContain("Deduct cash advance USD 10");
    expect(t).not.toContain("Total settlement");
  });

  it("a foreign claim and a foreign loan together: both listed with their currency, nothing netted, no total", async () => {
    const t = await run([{ loan_type: "loan", amount: "500", currency: "USD" }], [{ total_amount: "100", currency: "SAR" }, { total_amount: "75", currency: "USD" }]);
    expect(t).toContain("Pending approved reimbursements SAR 100 + USD 75");
    expect(t).toContain("−USD 500 (Loan)");
    expect(t).toContain("Add reimbursement claim USD 75");
    expect(t).toContain("Deduct loan USD 500");
    expect(t).toContain("these claims are in different currencies");
    expect(t).toContain(WARN_LOAN);
    expect(t).not.toContain("Total settlement");
  });

  it("failed reads: an unreadable loans list, and an unreadable claims list, say could not load and show no total", async () => {
    const lo = await run(failing());
    expect(lo).toContain("Could not load the final settlement inputs");
    expect(lo).not.toContain("Total settlement");
    expect(lo).not.toContain("Outstanding loans");
    tables = { ...base, reimbursement_claims: failing() };
    const { FinalSettlementSection } = await import("./final-settlement-section");
    const cl = text(await rendered(FinalSettlementSection({ ...props, countryCode: "AE" })));
    expect(cl).toContain("Could not load the final settlement inputs");
    expect(cl).not.toContain("Total settlement");
  });
});
