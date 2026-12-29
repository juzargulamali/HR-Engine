// @vitest-environment jsdom
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

let answer: { data: unknown; error: { code: string; message: string } | null };
vi.mock("@/lib/supabase/server", () => ({ createClient: async () => ({ rpc: async () => answer }) }));
vi.mock("@/lib/actions/roundA", () => ({ checkFirstSalary: vi.fn(), confirmPaidBefore: vi.fn() }));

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
});
