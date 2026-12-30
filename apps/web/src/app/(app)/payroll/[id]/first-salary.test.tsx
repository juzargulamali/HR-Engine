// @vitest-environment jsdom
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

let answer: { data: unknown; error: { code: string; message: string } | null };
vi.mock("@/lib/supabase/server", () => ({ createClient: async () => ({ rpc: async () => answer }) }));
vi.mock("@/lib/actions/roundA", () => ({ checkFirstSalary: vi.fn(), confirmPaidBefore: vi.fn(), recordSalarySplit: vi.fn() }));

import { FirstSalarySection } from "./first-salary";

const row = {
  employee_id: "e1", employee_name: "Fictional Joiner", terms_key: "k", entered_by: "Fictional HR", checked_by: null, checked_at: null, evidence_ref: null, proration_reason: null, stale: false, can_check: true, period_start: "2030-02-10", history_unclear: false,
  terms: { period: "2030-02", base_salary: 3000, currency: "AED", allowances: {}, effective_from: "2030-02-10", contract_version: 1, contract_start: "2030-02-10", contract_type: "fixed_term", basic_line: 2036, allowance_line: 0 },
};

describe("first salary check", () => {
  afterEach(cleanup);
  it("asks Finance for the figures without pre-filling them, and for the part-month reason", async () => {
    answer = { data: [row], error: null };
    render(await FirstSalarySection({ runId: "r1" }));
    expect((screen.getByLabelText("Monthly salary in the terms") as HTMLInputElement).value).toBe("");
    expect(screen.getByLabelText("Why the amount on this run is not a full month")).toBeTruthy();
  });
  it("offers paid-before evidence only where the history cannot tell", async () => {
    answer = { data: [row], error: null };
    render(await FirstSalarySection({ runId: "r1" }));
    expect(screen.queryByRole("button", { name: "Record that they were paid before" })).toBeNull();
    cleanup();
    answer = { data: [{ ...row, history_unclear: true }], error: null };
    render(await FirstSalarySection({ runId: "r1" }));
    expect(screen.getByRole("button", { name: "Record that they were paid before", hidden: true })).toBeTruthy();
    expect(screen.getByLabelText("What shows it (for example an earlier payslip or bank record)")).toBeTruthy();
  });
  it("offers no form to someone who may not check", async () => {
    answer = { data: [{ ...row, can_check: false }], error: null };
    render(await FirstSalarySection({ runId: "r1" }));
    expect(screen.queryByRole("button", { name: "Record the check" })).toBeNull();
    expect(screen.getByText(/Waiting for a Finance person/)).toBeTruthy();
  });
  it("says it could not load on a failed read", async () => {
    answer = { data: null, error: { code: "XX000", message: "down" } };
    render(await FirstSalarySection({ runId: "r1" }));
    expect(screen.getByText(/could not load|couldn.t load/i)).toBeTruthy();
  });

  const split = { key: "s1", basic_total: 1367.74, allowance_total: 0, currency: "AED", earlier_from: "2024-01-01", earlier_to: "2026-12-15", new_from: "2026-12-28",
    recorded: false, earlier_basic: null, earlier_allowance: null, note: null, recorded_by: null, outdated: false, can_record: true };
  const part = (name: string, base: number, line: number, over = {}) => ({ ...row, terms_key: `k-${name}`, terms: { ...row.terms, part: name, base_salary: base, basic_line: line }, ...over });
  it("asks for the split of a shared month and offers no salary check until it is recorded", async () => {
    answer = { data: [{ ...part("unsplit", 3100, 1367.74), can_check: false, split }], error: null };
    render(await FirstSalarySection({ runId: "r1" }));
    expect((screen.getByLabelText("Salary for the earlier employment, out of AED 1367.74 (0 if none)") as HTMLInputElement).value).toBe("");
    expect(screen.getByRole("button", { name: "Record the split" })).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Record the check" })).toBeNull();
    expect(screen.queryByLabelText(/Allowances for the earlier employment/)).toBeNull();
  });
  it("shows each part with its own terms, and the split once", async () => {
    const done = { ...split, recorded: true, earlier_basic: 967.74, earlier_allowance: 0, recorded_by: "Fictional Finance", note: "attendance" };
    answer = { data: [part("earlier", 2000, 967.74, { split: done }), part("current", 3100, 400, { split: done })], error: null };
    render(await FirstSalarySection({ runId: "r1" }));
    expect(screen.getByText("First salary check (2 of 2 waiting)")).toBeTruthy();
    expect(screen.getByText(/Part for the earlier employment/)).toBeTruthy();
    expect(screen.getByText(/Part for the current employment/)).toBeTruthy();
    expect(screen.getAllByTestId("salary-split")).toHaveLength(1);
    expect(screen.getAllByRole("button", { name: "Record the check" })).toHaveLength(2);
  });
  it("names the employment each part belongs to once the later one has ended too (a second rehire)", async () => {
    const done = { ...split, earlier_to: "2026-10-15", new_from: "2026-10-28", new_to: "2026-11-15", new_is_current: false, recorded: true, earlier_basic: 967.74, earlier_allowance: 0, recorded_by: "Fictional Finance", note: "attendance" };
    answer = { data: [part("earlier", 2000, 967.74, { split: done }), part("current", 3100, 400, { split: done })], error: null };
    render(await FirstSalarySection({ runId: "r1" }));
    expect(screen.getByText(/Part for the employment from 2024-01-01 to 2026-10-15/)).toBeTruthy();
    expect(screen.getByText(/Part for the employment from 2026-10-28 to 2026-11-15/)).toBeTruthy();
    expect(screen.queryByText(/current employment/)).toBeNull();
    expect(screen.getByTestId("salary-split").textContent).toContain("the next from 2026-10-28 to 2026-11-15");
  });
  it("keeps a split that leaves nothing to check visible, and offers no form on a sent run", async () => {
    const done = { ...split, recorded: true, earlier_basic: 1367.74, earlier_allowance: 0, recorded_by: "Fictional Finance", note: "attendance" };
    answer = { data: [{ ...row, terms_key: null, terms: null, period_start: null, can_check: false, run_sent: true, split: done }], error: null };
    render(await FirstSalarySection({ runId: "r1" }));
    expect(screen.getByText("First salary check (0 of 0 waiting)")).toBeTruthy();
    expect(screen.getByText(/This run has been sent/)).toBeTruthy();
    expect(screen.queryByRole("button", { name: /Record/ })).toBeNull();
  });
});
