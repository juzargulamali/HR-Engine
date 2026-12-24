/**
 * @vitest-environment jsdom
 */
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import type { RecoveryCreditLot } from "@/lib/actions/recoveryCredit";
import { MyRecoveryCredits } from "./my-recovery-credits";

// HR Batch 1 round 2 (owner answer Q17). The reminder is words on My Leave, worked out when the page is opened. Fictional data.
afterEach(cleanup);
const lot = (id: string, final: string | null, o: Partial<RecoveryCreditLot> = {}): RecoveryCreditLot => ({
  credit_id: id, earned_date: "2026-10-01", days_remaining: 1, expiry_date: null, final_usable_date: final, state: final ? "usable" : "no_date", source: null, hold_reason: null, extended_from: null, needs_review: false, ...o,
});

describe("My Leave: Recovery credits and their reminder (Q17)", () => {
  it("a credit inside 30, 15 and 7 days says how long is left; one further away, on hold or undated says nothing extra", () => {
    render(<MyRecoveryCredits today="2027-03-01" lots={[lot("a", "2027-03-25"), lot("b", "2027-03-12"), lot("c", "2027-03-04"), lot("d", "2027-06-01"), lot("e", "2027-03-03", { state: "on_hold" }), lot("f", null)]} />);
    const reminders = screen.getAllByTestId("recovery-credit-reminder");
    expect(reminders.map((r) => [r.getAttribute("data-stage"), r.textContent?.split(".")[0]])).toEqual([["30", "24 days left to use it"], ["15", "11 days left to use it"], ["7", "3 days left to use it"]]);
    expect(screen.getByText(/On hold while HR reviews it/)).toBeTruthy();
    expect(screen.getByTestId("my-recovery-credits-undated").textContent).not.toMatch(/left to use it/);
  });
  it("without a known day (an older caller) the list is exactly as before: no reminder is invented", () => {
    render(<MyRecoveryCredits lots={[lot("c", "2027-03-04")]} />);
    expect(screen.queryByTestId("recovery-credit-reminder")).toBeNull();
    expect(screen.getByText("4 Mar 2027")).toBeTruthy();
  });
  it("a failed read is still said as a failed read", () => {
    render(<MyRecoveryCredits today="2027-03-01" lots={null} />);
    expect(screen.queryByTestId("my-recovery-credits")).toBeNull();
  });
});
