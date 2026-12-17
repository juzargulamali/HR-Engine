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
