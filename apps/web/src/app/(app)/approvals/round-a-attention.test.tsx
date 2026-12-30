// @vitest-environment jsdom
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

// The items themselves and who may see them are proven in packages/rls-tests/test/hr_record_reminders.rls.test.ts.
vi.mock("server-only", () => ({}));
vi.mock("@/lib/actions/roundA", () => ({}));
vi.mock("@/lib/actions/approvals", () => ({}));

import { RoundASections, type RoundALoad } from "./round-a-sections";
import type { AttentionItem } from "@/lib/roundA/data";

const none = { state: "ok" as const, rows: [] };
const load = (overdue: unknown) => ({ hrLeave: none, notices: none, pay: none, exits: none, gaps: none, overdue }) as unknown as RoundALoad;
const item = (kind: AttentionItem["kind"], problem: AttentionItem["problem"], over: Partial<AttentionItem> = {}): AttentionItem =>
  ({ kind, problem, ref_id: `${kind}-${problem}`, subject: "Fictional Person", since: "2027-01-04T08:00:00Z", working_days: null, country: "PL", waiting_for: null, date: null, ...over });

afterEach(cleanup);
describe("needs attention", () => {
  it("says why each item is listed and the permitted next step", () => {
    render(<RoundASections load={load({ state: "ok", rows: [item("record_change", "calendar_missing"), item("leave", "no_reviewer", { working_days: 1 }), item("payroll", "urgent", { working_days: 1, waiting_for: "Fictional Finance" })] })} />);
    expect(screen.getByRole("heading", { name: "Needs attention (3)" })).toBeTruthy();
    expect(screen.getByText(/confirms the working calendar/)).toBeTruthy();
    expect(screen.getByRole("link", { name: "Open Holidays" }).getAttribute("href")).toBe("/holidays");
    expect(screen.getByRole("link", { name: "Open people and access" }).getAttribute("href")).toBe("/people-access");
    expect(screen.getByRole("link", { name: "Open the run" }).getAttribute("href")).toBe("/payroll/payroll-urgent");
  });
  it("a failed lookup says it could not load, never that nothing is waiting", () => {
    render(<RoundASections load={load({ state: "failed" })} />);
    expect(screen.getByText(/does not mean there is nothing waiting/)).toBeTruthy();
  });
});
