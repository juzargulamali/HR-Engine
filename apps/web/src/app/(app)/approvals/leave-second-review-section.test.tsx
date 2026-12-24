/**
 * @vitest-environment jsdom
 */
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { failing, fakeSupabase, row } from "@/test/fake-supabase";

// HR Batch 1 remaining corrections (Q11, Q12): the Approvals section where HR Admin and Finance decide the second review of a leave
// request. MOCKED: the server action (its own test is leaveHr.second-review.test.ts; the database side is
// packages/rls-tests/test/hr_leave_second_review.rls.test.ts). Fictional data only.
const action = vi.fn();
const refresh = vi.fn();
vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh, push: vi.fn() }) }));
// CHANGED (payroll and late leave, Q12): each review carries the key of exactly what it asks; the form sends it back.
const K1 = "0123456789abcdef0123456789abcdef";
const K2 = "fedcba9876543210fedcba9876543210";
vi.mock("@/lib/actions/leaveHr", () => ({
  nameLeaveReviewer: vi.fn(), decideLeaveAdvance: vi.fn(), decideLeaveRecoveryException: vi.fn(),
  decideLeaveSecondReview: (...a: unknown[]) => action(...a),
}));

import { LeaveSecondReviews, loadLeaveSecondReviews } from "./leave-second-review-section";

const item = (over: Record<string, unknown> = {}) => ({ request_id: "r1", kind: "probation", label: "the leave starts inside the probation period", reviewer_role: "hr_admin", basis: { probation_end_date: "2027-02-01", key: K1 }, can_agree: true,
  employee_name: "Fictional Person", leave_type_code: "sick", start_date: "2026-12-10", end_date: "2026-12-10", total_days: 1, requested_at: "2026-12-01T08:00:00Z", ...over });
const load = async (rpc: unknown) => loadLeaveSecondReviews(fakeSupabase({}, { leave_request_reviews_to_decide: rpc as never }) as never);
const sent = () => Object.fromEntries((action.mock.calls[0]![1] as FormData).entries());
beforeEach(() => { action.mockReset(); refresh.mockReset(); });
afterEach(cleanup);

describe("Leave requests that also need your agreement", () => {
  it("a failed read says it could not load, never 'nothing waiting'; nothing to decide draws nothing; not installed draws nothing", async () => {
    render(<LeaveSecondReviews load={await load(failing())} />);
    expect(screen.getByText(/could not/i)).toBeTruthy();
    cleanup();
    const empty = render(<LeaveSecondReviews load={await load(row([]))} />);
    expect(empty.container.innerHTML).toBe("");
    cleanup();
    const absent = render(<LeaveSecondReviews load={await load({ data: null, error: { message: "no function", code: "PGRST202" } })} />);
    expect(absent.container.innerHTML).toBe("");
    expect((await load(row({ not: "a list" }))).state).toBe("failed");
  });

  it("shows who, which dates and why it needs HR, says it is not an approval, and sends Agree for that request and kind", async () => {
    action.mockResolvedValue({ error: null, saved: "You agreed. The request still needs its reviewer's decision." });
    render(<LeaveSecondReviews load={await load(row([item()]))} />);
    expect(screen.getByText("Fictional Person")).toBeTruthy();
    expect(screen.getByText(/You do not approve or reject these requests here/)).toBeTruthy();
    expect(screen.getByText(/The leave starts inside the probation period\. Probation ends on 2027-02-01\./)).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Agree" }));
    await waitFor(() => expect(action).toHaveBeenCalledTimes(1));
    expect(sent()).toEqual({ requestId: "r1", kind: "probation", basisKey: K1, note: "", decision: "agreed" });
    await waitFor(() => expect(screen.getByText("You agreed. The request still needs its reviewer's decision.")).toBeTruthy());
  });

  it("a refused decline keeps what was typed and shows the reason", async () => {
    action.mockResolvedValue({ error: "Give a reason for declining. Then tell the employee the reason yourself, in private." });
    render(<LeaveSecondReviews load={await load(row([item({ kind: "closed_period", reviewer_role: "finance", label: "the leave falls in a month whose payroll has already been submitted", basis: { months: ["2026-11"], states: { "2026-11": "with_approvers" }, key: K1 } })]))} />);
    expect(screen.getByText(/Why it needs Finance:/)).toBeTruthy();
    expect(screen.getByText(/Month to review: 2026-11 \(payroll submitted, not yet approved\)\./)).toBeTruthy();
    fireEvent.change(screen.getByLabelText("Note (needed to decline)"), { target: { value: "Fictional note" } });
    fireEvent.click(screen.getByRole("button", { name: "Decline" }));
    await waitFor(() => expect(screen.getByText("Give a reason for declining. Then tell the employee the reason yourself, in private.")).toBeTruthy());
    expect(sent()).toMatchObject({ kind: "closed_period", decision: "declined", note: "Fictional note" });
    expect((screen.getByLabelText(/Note \(needed to decline/) as HTMLInputElement).value).toBe("Fictional note");
    // Leave QA: the label no longer promises the employee sees the note; the help line says what to do with the reason, once.
    expect(screen.getByTestId("second-review-note-help").textContent).toBe("Kept with the review. The manager's view does not show it, so tell the employee the reason yourself, in private. No medical or private details.");
    expect(document.body.textContent).not.toMatch(/the employee sees it/i);
  });

  it("a half-day in Poland offers no Agree button and says why nothing is charged", async () => {
    render(<LeaveSecondReviews load={await load(row([item({ kind: "pl_part_day", label: "a half-day in Poland, where leave is counted by scheduled hours", basis: { validated_hours: false, key: K1 }, can_agree: false, total_days: 0.5 })]))} />);
    expect(screen.queryByRole("button", { name: "Agree" })).toBeNull();
    expect(screen.getByRole("button", { name: "Decline" })).toBeTruthy();
    expect(screen.getByText(/cannot be agreed yet: leave in Poland is counted by scheduled hours.*Nothing is taken from the balance/)).toBeTruthy();
  });

  // Payroll and late leave (Q12): the decision is bound to the months shown.
  describe("bound to the months and payroll facts shown", () => {
    const finance = (months: Record<string, string>, key: string, extra: Record<string, unknown> = {}) => item({ kind: "closed_period", reviewer_role: "finance", label: "the leave falls in a month whose payroll has already been submitted",
      basis: { months: Object.keys(months), states: months, key, ...extra } });
    const STALE = "Payroll changed. Review the updated months before deciding. Nothing was saved.";

    it("March only is shown, April closes before the click: one message, the old note is cleared, a working refresh, and nothing can be decided until the new months are on screen", async () => {
      action.mockResolvedValue({ error: STALE, stale: true });
      const view = render(<LeaveSecondReviews load={await load(row([finance({ "2031-03": "with_approvers" }, K1)]))} />);
      fireEvent.change(screen.getByLabelText("Note (needed to decline)"), { target: { value: "Fictional note about March only" } });
      fireEvent.click(screen.getByRole("button", { name: "Decline" }));
      await waitFor(() => expect(screen.getByText(STALE)).toBeTruthy());
      expect(sent()).toMatchObject({ basisKey: K1, decision: "declined" });
      expect(screen.getAllByText(STALE)).toHaveLength(1);                                   // said once
      expect(screen.queryByRole("button", { name: "Agree" })).toBeNull();                   // no decision on the old months
      expect(screen.queryByRole("button", { name: "Decline" })).toBeNull();
      expect(screen.queryByLabelText("Note (needed to decline)")).toBeNull();
      expect(screen.getByText(/Next step: refresh, read what is listed now, then decide\. Your earlier note was cleared\./)).toBeTruthy();
      // Found in the browser walk: the page can re-render with the new months by itself. The refusal stays until the reviewer refreshes.
      view.rerender(<LeaveSecondReviews load={await load(row([finance({ "2031-03": "with_approvers", "2031-04": "with_approvers" }, K2)]))} />);
      expect(screen.getAllByText(STALE)).toHaveLength(1);
      expect(screen.queryByRole("button", { name: "Agree" })).toBeNull();
      fireEvent.click(screen.getByRole("button", { name: "Refresh the months" }));
      expect(refresh).toHaveBeenCalledTimes(1);
      expect(screen.queryByText(STALE)).toBeNull();
      // The refreshed page: both months, a new key, an empty note, and the normal one-click buttons again.
      action.mockReset();
      action.mockResolvedValue({ error: null, saved: "ok" });
      view.rerender(<LeaveSecondReviews load={await load(row([finance({ "2031-03": "with_approvers", "2031-04": "with_approvers" }, K2)]))} />);
      expect(screen.getByText(/Months to review: 2031-03 \(payroll submitted, not yet approved\), 2031-04 \(payroll submitted, not yet approved\)\./)).toBeTruthy();
      expect((screen.getByLabelText("Note (needed to decline)") as HTMLInputElement).value).toBe("");
      // Late leave payroll corrections: an Agree says, for each month that was not sent, what the leave means for that run.
      const [march, april] = screen.getAllByLabelText("What this leave means for that run (needed to agree)");
      fireEvent.change(march!, { target: { value: "unchanged" } });
      fireEvent.change(april!, { target: { value: "unchanged" } });
      fireEvent.click(screen.getByRole("button", { name: "Agree" }));
      await waitFor(() => expect(action).toHaveBeenCalledTimes(1));
      expect(sent()).toEqual({ requestId: "r1", kind: "closed_period", basisKey: K2, note: "", decision: "agreed", "rec.2031-03.finding": "unchanged", "rec.2031-04.finding": "unchanged" });
    });

    it("a month not yet sent: Finance says unchanged, a known difference or cannot tell; a difference asks what differs and says the run is held and how it is released", async () => {
      action.mockResolvedValue({ error: null, saved: "ok" });
      render(<LeaveSecondReviews load={await load(row([finance({ "2031-03": "approved_unsent", "2031-04": "with_approvers" }, K1)]))} />);
      expect(screen.getByTestId("unsent-month-2031-03").textContent).toMatch(/Payroll for 2031-03 is approved and not sent yet/);
      expect(screen.getByTestId("unsent-month-2031-04").textContent).toMatch(/Payroll for 2031-04 is with Finance or the executive/);
      const [march, april] = screen.getAllByLabelText("What this leave means for that run (needed to agree)") as HTMLSelectElement[];
      expect(march!.value).toBe(""); // nothing is chosen for the reviewer
      expect([...march!.options].map((o) => o.textContent)).toEqual(["Select…", "The run's figures are unchanged by this leave", "The run's figures differ because of this leave", "I cannot tell yet"]);
      expect(screen.queryByTestId("unsent-month-hold-2031-03")).toBeNull();
      fireEvent.change(march!, { target: { value: "difference" } });
      expect(screen.getByTestId("unsent-month-hold-2031-03").textContent).toMatch(/The leave request can go on\. The payroll run for 2031-03 is held: it cannot be forwarded, approved, downloaded or marked as sent until you settle this with HR, or the CEO or CTO approves an exception to send it as approved \(you request it under "Leave pay differences" on this page\)\. The approved run itself is not changed\./);
      fireEvent.change(screen.getByLabelText("What differs"), { target: { value: "Fictional: one unpaid day is missing" } });
      fireEvent.change(april!, { target: { value: "unresolved" } });
      expect(screen.getByTestId("unsent-month-hold-2031-04").textContent).toMatch(/until it is returned and prepared again, or you settle this/);
      fireEvent.change(screen.getByLabelText("What you still have to find out"), { target: { value: "Fictional: attendance record" } });
      fireEvent.click(screen.getByRole("button", { name: "Agree" }));
      await waitFor(() => expect(action).toHaveBeenCalledTimes(1));
      expect(sent()).toEqual({ requestId: "r1", kind: "closed_period", basisKey: K1, note: "", decision: "agreed", "rec.2031-03.finding": "difference", "rec.2031-03.reason": "Fictional: one unpaid day is missing",
        "rec.2031-04.finding": "unresolved", "rec.2031-04.reason": "Fictional: attendance record" });
    });

    it("March was agreed earlier, April became relevant: only April is asked, and the page says March is not asked again", async () => {
      render(<LeaveSecondReviews load={await load(row([finance({ "2031-04": "approved_unsent" }, K2, { agreed_months: ["2031-03"] })]))} />);
      expect(screen.getByText(/Month to review: 2031-04 \(payroll approved, not yet sent\)\./)).toBeTruthy();
      expect(screen.getByTestId("already-agreed-months").textContent).toBe("Already agreed on unchanged payroll facts, not asked again: 2031-03.");
      expect(screen.getByText(/Your decision covers exactly the months listed above, as their payroll stands now\./)).toBeTruthy();
    });

    it("a review whose key cannot be read offers no button and says it could not be read (never a blind decision)", async () => {
      render(<LeaveSecondReviews load={await load(row([item({ basis: { probation_end_date: "2027-02-01" } })]))} />);
      expect(screen.getByText(/What this review covers could not be read, so it cannot be decided from here\./)).toBeTruthy();
      expect(screen.queryByRole("button", { name: "Agree" })).toBeNull();
      expect(screen.queryByRole("button", { name: "Decline" })).toBeNull();
    });

    it("a month already sent asks Finance what it found; a carried figure needs the amount, currency, reason and the payment confirmation, and says HR confirms the leave first; a month not sent asks only what the leave means for it", async () => {
      action.mockResolvedValue({ error: null, saved: "ok" });
      render(<LeaveSecondReviews load={await load(row([finance({ "2031-03": "sent", "2031-04": "with_approvers" }, K1)]))} />);
      expect(screen.getByText(/2031-03 \(payroll already sent\), 2031-04 \(payroll submitted, not yet approved\)/)).toBeTruthy();
      expect(screen.getByTestId("sent-month-2031-03")).toBeTruthy();
      expect(screen.queryByTestId("sent-month-2031-04")).toBeNull();
      expect(screen.getByText(/Sent is not paid: the app holds no payment confirmation\. Nothing is resent or deducted automatically\./)).toBeTruthy();
      expect(screen.queryByLabelText("Amount (your own figure)")).toBeNull();
      fireEvent.change(screen.getByLabelText("What you found (needed to agree)"), { target: { value: "recover" } });
      fireEvent.change(screen.getByLabelText("Amount (your own figure)"), { target: { value: "120.50" } });
      fireEvent.change(screen.getByLabelText("Currency paid on that run"), { target: { value: "AED" } });
      fireEvent.change(screen.getByLabelText("Reason for the pay difference"), { target: { value: "Fictional: one day paid twice" } });
      fireEvent.change(screen.getByLabelText("Who authorised the recovery"), { target: { value: "Fictional signed consent" } });
      expect(screen.getByText(/Once HR has confirmed how this leave is recorded, the figure is carried once, as its own locked line, to the next payroll run/)).toBeTruthy();
      fireEvent.click(screen.getByRole("checkbox"));
      fireEvent.change(screen.getByLabelText("What this leave means for that run (needed to agree)"), { target: { value: "unchanged" } });
      fireEvent.click(screen.getByRole("button", { name: "Agree" }));
      await waitFor(() => expect(action).toHaveBeenCalledTimes(1));
      expect(sent()).toEqual({ requestId: "r1", kind: "closed_period", basisKey: K1, note: "", decision: "agreed", "rec.2031-04.finding": "unchanged", "rec.2031-03.finding": "recover", "rec.2031-03.amount": "120.50", "rec.2031-03.currency": "AED",
        "rec.2031-03.reason": "Fictional: one day paid twice", "rec.2031-03.authorisation": "Fictional signed consent", "rec.2031-03.payment_confirmed": "true" });
    });
  });
});
