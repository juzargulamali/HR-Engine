/**
 * @vitest-environment jsdom
 */
import { act, cleanup, fireEvent, render, screen, waitFor as rtlWaitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { mapSubmitLeaveError, parseLeaveRequestPreview } from "@/lib/leave/requestPreview";

// HR Batch 1 (Q01, Q12, Q28; LEAVE-07, LEAVE-12). MOCKED: the two server actions (their database side is proven in
// packages/rls-tests/test/hr_leave_requests_trusted_boundary.rls.test.ts). No database is involved. Fictional data only.
vi.setConfig({ testTimeout: 20000 });
const previewAction = vi.fn();
const submitAction = vi.fn();
vi.mock("@/lib/actions/leave", () => ({
  previewLeaveRequest: (...a: unknown[]) => previewAction(...a),
  submitLeaveRequest: (...a: unknown[]) => submitAction(...a),
}));
// HR Batch 1 (Recovery limit): the limit is asked alongside the preview. Unless a test says otherwise the request is within it.
const limitAction = vi.fn();
vi.mock("@/lib/actions/recoveryCredit", () => ({ previewRecoveryLimit: (...a: unknown[]) => limitAction(...a) }));
const withinLimit = { error: null, check: { break_start: "2027-03-01", break_end: "2027-03-05", joined_to_annual: false, usual_limit: 3, recovery_days: 0, this_request_recovery_days: 0, over_limit: false, exception_needed: false } };
vi.mock("next/link", () => ({ default: ({ children, href }: { children: React.ReactNode; href: string }) => <a href={href}>{children}</a> }));

import { LeaveRequestForm } from "./leave-request-form";

const waitFor = <R,>(fn: () => R | Promise<R>) => rtlWaitFor(fn, { timeout: 5000 });
const T = (id: string) => screen.getByTestId(id);
const Q = (id: string) => screen.queryByTestId(id);
const versions = [{ id: "pv-1", effectiveFrom: "2026-01-01", effectiveTo: null, versionNo: 1, status: "active" as const }];
const types = { "pv-1": [{ code: "annual", name: "Annual Leave" }, { code: "recovery", name: "Recovery Leave" }] };
const position = (o: Record<string, unknown> = {}) => ({
  kind: "annual", days: 5, available: 19, pending: 1, booked: 2, projected: 13, confirmed: true, confirmed_through: "2027-01-01", shortfall: 0,
  existing_advance: 0, advance_needed: 0, advance_after: 0, advance_limit: 10, over_limit: false, ...o,
});
const answer = (o: Record<string, unknown> = {}) => ({
  error: null,
  preview: parseLeaveRequestPreview({ leave_type_code: "annual", local_today: "2027-01-10", charge_days: 5, calendar_missing_year: null, recovery_workdays_only: false, return_date: "2027-03-08", returns_same_day: false, position: position(), next: { kind: "person", name: "Fictional Manager" }, ...o }),
});
const renderForm = () => render(<LeaveRequestForm versions={versions} leaveTypesByVersion={types} today="2027-01-10" />);
const pick = (start: string, end: string) => {
  fireEvent.change(screen.getByLabelText("Start date"), { target: { value: start } });
  fireEvent.change(screen.getByLabelText("End date"), { target: { value: end } });
};

beforeEach(() => {
  previewAction.mockReset(); submitAction.mockReset();
  limitAction.mockReset(); limitAction.mockResolvedValue(withinLimit);
  previewAction.mockResolvedValue(answer());
  submitAction.mockResolvedValue({ error: null });
});
afterEach(cleanup);

describe("before the request is sent", () => {
  it("nothing is asked for and nothing is shown as a figure until the dates are chosen", () => {
    renderForm();
    expect(T("leave-preview-idle").textContent).toMatch(/Choose the dates and the leave type/);
    expect(previewAction).not.toHaveBeenCalled();
  });

  it("shows the days charged, the day back at work, the balance now, waiting, booked and left, that HR confirmed it, and who decides", async () => {
    renderForm();
    pick("2027-03-01", "2027-03-05");
    await waitFor(() => expect(T("leave-preview-charge").textContent).toBe("5 days"));
    expect(previewAction).toHaveBeenLastCalledWith({ leaveTypeCode: "annual", startDate: "2027-03-01", endDate: "2027-03-05", halfDayStart: false, halfDayEnd: false });
    expect(T("leave-preview-return").textContent).toBe("Mon, 8 Mar 2027");
    expect(T("leave-preview-pos-available").textContent).toBe("19 days");
    expect(T("leave-preview-pos-pending").textContent).toBe("1 day");
    expect(T("leave-preview-pos-booked").textContent).toBe("2 days");
    expect(T("leave-preview-pos-projected").textContent).toBe("13 days");
    expect(T("leave-preview-confirmation").textContent).toMatch(/^HR has confirmed this Annual Leave balance through/);
    expect(T("leave-preview-next").textContent).toBe("Fictional Manager decides this request first.");
    expect((T("leave-submit") as HTMLButtonElement).disabled).toBe(false);
  });

  it("the owner's example: 45 days against a provisional 19 shows the 26-day shortfall and says the balance is not confirmed; the request can still be sent", async () => {
    previewAction.mockResolvedValue(answer({ charge_days: 45, position: position({ days: 45, pending: 0, booked: 0, projected: -26, shortfall: 26, confirmed: false, confirmed_through: null, existing_advance: null, advance_needed: null, advance_after: null, over_limit: null }) }));
    renderForm();
    pick("2027-03-01", "2027-04-14");
    await waitFor(() => expect(T("leave-preview-pos-projected").textContent).toBe("26 days short"));
    expect(T("leave-preview-confirmation").textContent).toMatch(/^Provisional: HR has not confirmed/);
    expect(T("leave-preview-shortfall").textContent).toMatch(/26 days/);
    expect(Q("leave-preview-advance")).toBeNull();
    expect((T("leave-submit") as HTMLButtonElement).disabled).toBe(false);
  });

  it("advance leave within the limit must be ticked before it can be sent; changing the dates clears the tick", async () => {
    previewAction.mockResolvedValue(answer({ position: position({ available: -6, projected: -9, shortfall: 9, existing_advance: 6, advance_needed: 3, advance_after: 9 }) }));
    renderForm();
    pick("2027-03-01", "2027-03-05");
    await waitFor(() => expect(T("leave-preview-advance").textContent).toMatch(/you already have 6 days of advance outstanding/));
    expect((T("leave-submit") as HTMLButtonElement).disabled).toBe(true);
    fireEvent.click(T("leave-confirm-advance"));
    expect((T("leave-submit") as HTMLButtonElement).disabled).toBe(false);
    pick("2027-03-01", "2027-03-04");
    await waitFor(() => expect(T("leave-preview-advance")).toBeTruthy());
    expect((T("leave-confirm-advance") as HTMLInputElement).checked).toBe(false);
  });

  it("six days outstanding and five more asked for: refused on the form with the figures, and cannot be sent", async () => {
    previewAction.mockResolvedValue(answer({ position: position({ available: -6, projected: -11, shortfall: 11, existing_advance: 6, advance_needed: 5, advance_after: 11, over_limit: true }) }));
    renderForm();
    pick("2027-03-01", "2027-03-05");
    await waitFor(() => expect(T("leave-preview-advance-over").textContent).toMatch(/at most 4 days more can be asked for/));
    expect((T("leave-submit") as HTMLButtonElement).disabled).toBe(true);
    expect(Q("leave-confirm-advance")).toBeNull();
  });

  it("a planning reminder is advice only: a late request can still be sent", async () => {
    previewAction.mockResolvedValue(answer({ charge_days: 4 }));
    renderForm();
    pick("2027-01-10", "2027-01-13");
    await waitFor(() => expect(T("leave-preview-notice").textContent).toMatch(/You can still send it/));
    expect((T("leave-submit") as HTMLButtonElement).disabled).toBe(false);
  });

  it("a year with no public holidays entered is said plainly, shows no day count as a figure, and cannot be sent", async () => {
    previewAction.mockResolvedValue(answer({ charge_days: null, calendar_missing_year: 2028, position: null }));
    renderForm();
    pick("2028-02-01", "2028-02-03");
    await waitFor(() => expect(T("leave-preview-calendar-missing").textContent).toMatch(/no public holidays have been entered for 2028/));
    expect(Q("leave-preview-charge")).toBeNull();
    expect((T("leave-submit") as HTMLButtonElement).disabled).toBe(true);
  });

  it("when the figures cannot be loaded it says so (never a zero), offers Try again, and the request can still be sent", async () => {
    previewAction.mockResolvedValueOnce({ error: "Could not load what this request would use. This is a problem loading the information, not a zero balance.", preview: null });
    renderForm();
    pick("2027-03-01", "2027-03-05");
    await waitFor(() => expect(T("leave-preview-failed").textContent).toMatch(/Could not load what this request would use/));
    expect(Q("leave-preview-charge")).toBeNull();
    expect((T("leave-submit") as HTMLButtonElement).disabled).toBe(false);
    fireEvent.click(screen.getByRole("button", { name: /try again/i }));
    await waitFor(() => expect(T("leave-preview-charge").textContent).toBe("5 days"));
  });

  it("a thrown preview call is reported as could not load", async () => {
    previewAction.mockRejectedValueOnce(new Error("network"));
    renderForm();
    pick("2027-03-01", "2027-03-05");
    await waitFor(() => expect(T("leave-preview-failed").textContent).toMatch(/the connection was lost/));
  });
});

describe("after a refused submit", () => {
  it("a refusal the preview already gave is not written out a second time", async () => {
    const why = "These days cannot be counted yet.";
    previewAction.mockResolvedValue({ error: why, preview: null });
    submitAction.mockResolvedValue({ error: `${why} Nothing was sent.` });
    const { container } = renderForm();
    pick("2027-03-01", "2027-03-05");
    await waitFor(() => expect(T("leave-preview-failed").textContent).toContain(why));
    await act(async () => { fireEvent.submit(container.querySelector("form")!); });
    await waitFor(() => expect(T("leave-submit-error").textContent).toBe("Nothing was sent, for the reason above. What you entered is still here."));
  });

  it("the refusal is shown and everything the person typed is still on the form", async () => {
    submitAction.mockResolvedValue({ error: "You already have a leave request that overlaps these dates." });
    const { container } = renderForm();
    pick("2027-03-01", "2027-03-05");
    fireEvent.change(screen.getByLabelText("Leave type"), { target: { value: "recovery" } });
    fireEvent.change(screen.getByLabelText(/Reason/), { target: { value: "Fictional family visit" } });
    await waitFor(() => expect(T("leave-preview-charge")).toBeTruthy());
    await act(async () => { fireEvent.submit(container.querySelector("form")!); });
    await waitFor(() => expect(T("leave-submit-error").textContent).toBe("You already have a leave request that overlaps these dates. What you entered is still here."));
    expect((screen.getByLabelText("Start date") as HTMLInputElement).value).toBe("2027-03-01");
    expect((screen.getByLabelText("End date") as HTMLInputElement).value).toBe("2027-03-05");
    expect((screen.getByLabelText("Leave type") as HTMLSelectElement).value).toBe("recovery");
    expect((screen.getByLabelText(/Reason/) as HTMLTextAreaElement).value).toBe("Fictional family visit");
    const sent = submitAction.mock.calls[0]![1] as FormData;
    expect(sent.get("startDate")).toBe("2027-03-01");
    expect(sent.get("leaveTypeCode")).toBe("recovery");
  });
});

// HR Batch 1 (Recovery limit): over the usual limit the form says so and takes the reason for an exception on the same request.
describe("a Recovery Leave request over the usual limit", () => {
  const over = { error: null, check: { ...withinLimit.check, recovery_days: 5, this_request_recovery_days: 5, over_limit: true, exception_needed: true } };
  const chooseRecovery = () => fireEvent.change(screen.getByLabelText("Leave type"), { target: { value: "recovery" } });

  it("shows the days in the break and the usual limit, will not send without a reason, and sends the reason with the same request", async () => {
    limitAction.mockResolvedValue(over);
    renderForm();
    pick("2027-03-01", "2027-03-05");
    chooseRecovery();
    await waitFor(() => expect(T("leave-limit-exception").textContent).toMatch(/This break would include 5 days of Recovery Leave on its own\. The usual limit is 3 days\./));
    expect(limitAction).toHaveBeenLastCalledWith({ leaveTypeCode: "recovery", startDate: "2027-03-01", endDate: "2027-03-05", halfDayStart: false, halfDayEnd: false });
    expect(T("leave-limit-exception").textContent).toMatch(/an HR Admin of your company decides the exception/);
    expect((T("leave-submit") as HTMLButtonElement).disabled).toBe(true);
    fireEvent.change(T("leave-exception-reason"), { target: { value: "Fictional project close" } });
    expect((T("leave-submit") as HTMLButtonElement).disabled).toBe(false);
    submitAction.mockResolvedValue({ error: "Could not submit the leave request. Nothing was sent." });
    await act(async () => { fireEvent.click(T("leave-submit")); });
    await waitFor(() => expect(submitAction).toHaveBeenCalledTimes(1));
    expect((submitAction.mock.calls[0]![1] as FormData).get("exceptionReason")).toBe("Fictional project close");
    // refused: the reason is still there
    await waitFor(() => expect(T("leave-submit-error").textContent).toMatch(/What you entered is still here/));
    expect((T("leave-exception-reason") as HTMLInputElement).value).toBe("Fictional project close");
  });

  it("within the limit nothing is asked for and no reason is sent", async () => {
    renderForm();
    pick("2027-03-01", "2027-03-05");
    chooseRecovery();
    await waitFor(() => expect(T("leave-preview-charge")).toBeTruthy());
    expect(Q("leave-limit-exception")).toBeNull();
    await act(async () => { fireEvent.click(T("leave-submit")); });
    await waitFor(() => expect(submitAction).toHaveBeenCalledTimes(1));
    expect((submitAction.mock.calls[0]![1] as FormData).get("exceptionReason")).toBeNull();
  });

  it("a limit that could not be checked is said for a Recovery Leave request, and is never read as within the limit", async () => {
    limitAction.mockResolvedValue({ error: "Could not check the Recovery Leave limit. Try again.", check: null });
    renderForm();
    pick("2027-03-01", "2027-03-05");
    chooseRecovery();
    await waitFor(() => expect(T("leave-limit-failed").textContent).toMatch(/Could not check the Recovery Leave limit/));
    expect(Q("leave-limit-exception")).toBeNull();
  });
});

// HR Batch 1 round 2 (owner answers Q11, Q12, Q15, Q28). "today" on the form is 2027-01-10 (the preview's local_today).
describe("dates that have already begun (Q12)", () => {
  it("up to seven days back: the reason becomes needed, the form says why, and it is sent with the reason once one is given", async () => {
    renderForm();
    pick("2027-01-05", "2027-01-05");
    await waitFor(() => expect(T("leave-preview-charge")).toBeTruthy());
    expect(T("leave-past-date-notice").textContent).toMatch(/began 5 days ago.*up to seven days back.*goes to your approver as usual/);
    expect(screen.getByLabelText(/Reason \(needed/)).toBeTruthy();
    expect((T("leave-submit") as HTMLButtonElement).disabled).toBe(true);
    fireEvent.change(screen.getByLabelText(/Reason \(needed/), { target: { value: "Was unwell and could not ask" } });
    expect((T("leave-submit") as HTMLButtonElement).disabled).toBe(false);
    await act(async () => { fireEvent.click(T("leave-submit")); });
    await waitFor(() => expect(submitAction).toHaveBeenCalledTimes(1));
    expect((submitAction.mock.calls[0]![1] as FormData).get("reason")).toBe("Was unwell and could not ask");
  });

  it("more than seven days back is not refused: the form says it goes on HR's work list, and it can be sent with a reason", async () => {
    renderForm();
    pick("2026-12-20", "2026-12-20");
    await waitFor(() => expect(T("leave-preview-charge")).toBeTruthy());
    expect(T("leave-past-date-notice").textContent).toMatch(/more than seven days back\. It is not refused.*HR's work list/);
    expect((T("leave-submit") as HTMLButtonElement).disabled).toBe(true);
    fireEvent.change(screen.getByLabelText(/Reason \(needed/), { target: { value: "Travel delay, agreed by phone" } });
    await act(async () => { fireEvent.click(T("leave-submit")); });
    await waitFor(() => expect(submitAction).toHaveBeenCalledTimes(1));
  });

  it("today and the future keep the reason optional: an urgent same-day request is sent with no reason", async () => {
    renderForm();
    pick("2027-01-10", "2027-01-10");
    await waitFor(() => expect(T("leave-preview-charge")).toBeTruthy());
    expect(Q("leave-past-date-notice")).toBeNull();
    expect(screen.getByLabelText("Reason (optional)")).toBeTruthy();
    await act(async () => { fireEvent.click(T("leave-submit")); });
    await waitFor(() => expect(submitAction).toHaveBeenCalledTimes(1));
  });
});

describe("what the form says where the app has no validated rule (Q11, Q15, Q28)", () => {
  it("a kind of leave that is not listed: not Annual Leave instead, and the route is the HR Admin in private; the form does not claim to take the request", () => {
    renderForm();
    const note = T("leave-type-missing-note").textContent ?? "";
    expect(note).toMatch(/Do not use Annual Leave instead/);
    expect(note).toMatch(/This form cannot take other kinds yet.*Speak to an HR Admin of your company in private/);
    expect(note).toMatch(/it is not refused, and nothing is taken from your Annual Leave/);
  });
  it("the reason is not a private note: the form says who reads it and to keep medical details out", () => {
    renderForm();
    expect(T("leave-reason-privacy").textContent).toBe("Your approver and HR read this. No medical or private details: tell HR in private.");
  });
  it("the part-day note is shown only where the page passes one (Poland), and the half-day choices stay available", () => {
    renderForm();
    expect(Q("leave-part-day-note")).toBeNull();
    cleanup();
    render(<LeaveRequestForm versions={versions} leaveTypesByVersion={types} today="2027-01-10" partDayNote="In Poland leave is counted by scheduled hours." />);
    expect(T("leave-part-day-note").textContent).toMatch(/scheduled hours/);
    expect(screen.getByLabelText("Half-day (start)")).toBeTruthy();
  });
});

// HR Batch 1 round 2 (Q07, Q17): Recovery Leave days waiting for HR (on hold, or with no date) cannot be used. The form says what can be used now and does not
// send a Recovery Leave request for more. The database refuses it with the same reason (packages/rls-tests/test/hr_recovery_credit_review.rls.test.ts).
describe("Recovery Leave waiting for HR", () => {
  const usable = { usable: 1, usableForNewRequest: 1, onHold: 2, undated: 1.5, waitingForHr: 3.5 };
  const renderWith = (recoveryUsable: typeof usable | null | undefined) => render(<LeaveRequestForm versions={versions} leaveTypesByVersion={types} today="2027-01-10" recoveryUsable={recoveryUsable} />);
  const chooseRecoveryType = () => fireEvent.change(screen.getByLabelText("Leave type"), { target: { value: "recovery" } });

  it("a request for more than can be used now is not sent, and the sentence names HR", async () => {
    renderWith(usable);
    pick("2027-03-01", "2027-03-05");
    chooseRecoveryType();
    await waitFor(() => expect(T("leave-recovery-usable").textContent).toMatch(/You can use 1 day of Recovery Leave for a new request now\. 2 days on hold and 1\.5 days with no date recorded are waiting for HR to review/));
    expect(T("leave-recovery-usable").textContent).toMatch(/This request needs 5 days, so it cannot be sent yet\. Shorten it to 1 day or fewer, or ask HR to review your credits\./);
    expect((T("leave-submit") as HTMLButtonElement).disabled).toBe(true);
    expect(submitAction).not.toHaveBeenCalled();
  });

  it("a request within what can be used is told what waits and can be sent; an Annual Leave request is told nothing", async () => {
    previewAction.mockResolvedValue({ ...answer(), preview: { ...answer().preview!, chargeDays: 1 } });
    renderWith(usable);
    pick("2027-03-01", "2027-03-01");
    await waitFor(() => expect(T("leave-preview-charge")).toBeTruthy());
    expect(Q("leave-recovery-usable")).toBeNull(); // Annual Leave
    chooseRecoveryType();
    await waitFor(() => expect(T("leave-recovery-usable").textContent).toMatch(/They are not lost and will not expire while they wait\.$/));
    expect((T("leave-submit") as HTMLButtonElement).disabled).toBe(false);
  });

  it("nothing waiting says nothing; a figure that could not be read is said and is never read as all usable", async () => {
    const { unmount } = renderWith({ usable: 3, usableForNewRequest: 3, onHold: 0, undated: 0, waitingForHr: 0 });
    pick("2027-03-01", "2027-03-05");
    chooseRecoveryType();
    await waitFor(() => expect(T("leave-preview-charge")).toBeTruthy());
    expect(Q("leave-recovery-usable")).toBeNull();
    unmount();
    renderWith(null);
    pick("2027-03-01", "2027-03-05");
    chooseRecoveryType();
    await waitFor(() => expect(T("leave-recovery-usable-failed").textContent).toMatch(/Could not check whether any of your Recovery Leave is waiting for HR/));
    expect((T("leave-submit") as HTMLButtonElement).disabled).toBe(false);
  });
});

// HR Batch 1 remaining corrections (Q15): the safe HR contact for a kind of leave the form does not list. Names only, from leave_my_hr_contacts.
describe("a kind of leave that is not listed: who to speak to (Q15)", () => {
  const withContacts = (hrContacts: string[] | null | undefined) => render(<LeaveRequestForm versions={versions} leaveTypesByVersion={types} today="2027-01-10" hrContacts={hrContacts} />);
  it("names the HR Admins of the person's company, and says the manager need not be told the reason", () => {
    withContacts(["Fictional Hana", "Fictional Omar"]);
    expect(T("leave-hr-contacts").textContent).toBe("Your HR Admins are Fictional Hana, Fictional Omar. You do not need to tell your manager the reason.");
    expect(T("leave-type-missing-note").textContent).toMatch(/Do not use Annual Leave instead/);
  });
  it("leave QA: it is a short disclosure, closed until asked for, so an ordinary request has nothing extra to read or click", () => {
    withContacts(["Fictional Hana"]);
    const d = T("leave-type-missing-note") as HTMLDetailsElement;
    expect(d.tagName).toBe("DETAILS");
    expect(d.open).toBe(false);
    expect(d.querySelector("summary")!.textContent).toBe("Leave type missing?");
    expect(screen.getAllByTestId("leave-reason-privacy")).toHaveLength(1); // one privacy reminder, by Reason
  });
  it("one name reads naturally", () => {
    withContacts(["Fictional Hana"]);
    expect(T("leave-hr-contacts").textContent).toMatch(/Your HR Admin is Fictional Hana\./);
  });
  it("a failed read says the names could not be loaded, never that there is nobody", () => {
    withContacts(null);
    expect(T("leave-hr-contacts").textContent).toMatch(/could not be loaded just now/);
    expect(T("leave-hr-contacts").textContent).not.toMatch(/No other HR Admin/);
  });
  it("nobody recorded is said as such, with a safe next step", () => {
    withContacts([]);
    expect(T("leave-hr-contacts").textContent).toMatch(/No other HR Admin is recorded for your company\. Ask a director of your company who handles HR; you do not need to say why\./);
  });
  it("where the read is not installed the general sentence stands alone", () => {
    withContacts(undefined);
    expect(screen.queryByTestId("leave-hr-contacts")).toBeNull();
  });
});

describe("P2: Annual Leave on hold after a rehire", () => {
  const HOLD = "HR and Finance need to review your previous leave balance before you can request Annual Leave. Please contact HR.";
  const form = (annualHold?: boolean | null) => render(<LeaveRequestForm versions={versions} leaveTypesByVersion={types} today="2027-01-10" annualHold={annualHold} />);

  it("says the hold, keeps the values, offers no advance or retry and cannot be sent", async () => {
    previewAction.mockResolvedValue(answer({ position: position({ available: 0, projected: -5, shortfall: 5, advance_needed: 5, advance_after: 5 }) }));
    form(true);
    pick("2027-03-01", "2027-03-05");
    expect(T("leave-annual-hold").textContent).toBe(HOLD);
    await waitFor(() => expect(previewAction).toHaveBeenCalled());
    expect(Q("leave-preview")).toBeNull();
    expect(Q("leave-confirm-advance")).toBeNull();
    expect(screen.queryByText("Try again")).toBeNull();
    expect((T("leave-submit") as HTMLButtonElement).disabled).toBe(true);
    expect((screen.getByLabelText("Start date") as HTMLInputElement).value).toBe("2027-03-01");
    // another kind of leave is not held
    fireEvent.change(screen.getByLabelText("Leave type"), { target: { value: "recovery" } });
    expect(Q("leave-annual-hold")).toBeNull();
    expect(Q("leave-preview")).not.toBeNull();
  });

  it("maps a refused send to the same words once, not to a retry line", async () => {
    submitAction.mockResolvedValue({ error: HOLD });
    form(false);
    pick("2027-03-01", "2027-03-05");
    await waitFor(() => expect(Q("leave-preview-charge")).not.toBeNull());
    fireEvent.click(T("leave-submit"));
    await waitFor(() => expect(Q("leave-annual-hold")).not.toBeNull());
    expect(Q("leave-submit-error")).toBeNull();
    expect((screen.getByLabelText("End date") as HTMLInputElement).value).toBe("2027-03-05");
  });

  it("a failed read of the hold is said as a read failure; after reconciliation nothing is said", () => {
    form(null);
    expect(T("leave-hold-check-failed").textContent).toContain("Could not check");
    expect(Q("leave-annual-hold")).toBeNull();
    cleanup();
    form(false);
    expect(Q("leave-hold-check-failed")).toBeNull();
    expect(Q("leave-annual-hold")).toBeNull();
  });

  it("the database's refusal is mapped to the safe words", () => {
    expect(mapSubmitLeaveError({ code: "P0001", message: "Annual Leave from this person's earlier employment period has not been reconciled (payment not tracked). HR and Finance reconcile it on the employee profile before Annual Leave can be booked or approved." })).toBe(HOLD);
  });
});
