import { describe, expect, it, vi } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";

vi.mock("next/link", () => ({ default: ({ children, href }: { children: React.ReactNode; href: string }) => <a href={href}>{children}</a> }));

import { RecoveryCreditsWaitingOnHr, loadRecoveryCreditsWaitingOnHr, parseRecoveryCreditsWaiting } from "./recovery-credits-waiting";

// HR Batch 1 round 2: HR's list of Recovery Leave days that cannot be used or expire until HR has reviewed them. MOCKED: the database read
// (hr_recovery_credits_waiting is proven in packages/rls-tests/test/hr_recovery_credit_review.rls.test.ts). Fictional data only.
const row = { employee_id: "e7", employee_name: "Fictional Employee", company_id: "c1", on_hold_days: 2, undated_days: 1.5, oldest_hold_at: "2026-12-01T08:00:00Z", hold_reasons: "Fictional dispute" };
const client = (result: { data: unknown; error: { code?: string; message: string } | null }) => ({ rpc: async () => result }) as never;

describe("Recovery Leave credits waiting for HR review (Approvals)", () => {
  it("lists each person with what is waiting, why, and a link to their profile where HR reviews it", () => {
    const html = renderToStaticMarkup(<RecoveryCreditsWaitingOnHr load={{ state: "ok", rows: parseRecoveryCreditsWaiting([row])! }} />);
    expect(html).toContain("Recovery Leave credits waiting for HR review");
    expect(html).toContain("Fictional Employee");
    expect(html).toContain("2 days on hold and 1.5 days with no date recorded");
    expect(html).toContain("On hold since 1 Dec 2026. Reason: Fictional dispute");
    expect(html).toContain('href="/employees/e7?tab=leave"');
    expect(html).toContain("cannot be used for leave, and cannot expire, until an HR Admin has reviewed them");
  });

  it("nothing waiting draws nothing; a failed or unreadable answer is said and is never nothing waiting; not installed draws nothing", async () => {
    expect(renderToStaticMarkup(<RecoveryCreditsWaitingOnHr load={{ state: "ok", rows: [] }} />)).toBe("");
    expect(renderToStaticMarkup(<RecoveryCreditsWaitingOnHr load={{ state: "absent" }} />)).toBe("");
    expect(renderToStaticMarkup(<RecoveryCreditsWaitingOnHr load={{ state: "failed" }} />)).toContain("Could not load the Recovery Leave credits waiting for HR review");
    expect(await loadRecoveryCreditsWaitingOnHr(client({ data: null, error: { message: "boom" } }))).toEqual({ state: "failed" });
    expect(await loadRecoveryCreditsWaitingOnHr(client({ data: [{ employee_id: "e1" }], error: null }))).toEqual({ state: "failed" });
    expect(await loadRecoveryCreditsWaitingOnHr(client({ data: null, error: { code: "PGRST202", message: "not found" } }))).toEqual({ state: "absent" });
    expect(await loadRecoveryCreditsWaitingOnHr(client({ data: [row], error: null }))).toMatchObject({ state: "ok", rows: [{ employeeId: "e7", onHold: 2, undated: 1.5 }] });
  });
});
