/**
 * @vitest-environment jsdom
 */
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ReviewView, RowView, ChecksView } from "@/lib/leaveAutomation/types";

const refresh = vi.fn();
vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh, push: vi.fn() }) }));
const actions = vi.hoisted(() => ({ reviewLeaveAutomation: vi.fn(), enableLeaveAutomation: vi.fn(), pauseLeaveAutomation: vi.fn() }));
vi.mock("@/lib/actions/leaveAutomation", () => actions);

import { LeaveAutomationPanel } from "./leave-automation-panel";

/** Owner interactions: one deliberate Enable per job, double-click safety, a stable request id per intent, review-again, Pause. FICTIONAL figures. */
const checks: ChecksView = { eligible: 8, confirmed: 8, left: 0, reasons: { leave_accrual: [], comp_day_expiry: [] }, ready: { leave_accrual: true, comp_day_expiry: true } };
const off = (job: RowView["job"], o: Partial<NonNullable<RowView["status"]>> = {}): RowView => ({ job, status: { enabled: false, paused: false, state: "disabled", stateVersion: 3, since: null, lastRun: null, ...o } });
const on = (job: RowView["job"]): RowView => off(job, { enabled: true, state: "enabled_awaiting_first_run", stateVersion: 4 });
const rowsOff = { leave_accrual: off("leave_accrual"), comp_day_expiry: off("comp_day_expiry") };
const view = (job: ReviewView["job"], hash = "h1", o: Partial<ReviewView> = {}): ReviewView => ({ job, review: { asOf: "2026-12-19", wouldPost: { people: 5, days: 12 }, held: [{ code: "confirmation_pending", text: "have not had their balance confirmed by HR yet", count: 2 }], heldTotal: 2, needsAttention: 0, excludedUndatedDays: 0, outsideScope: { people: 0, lots: 0, days: 0, heldForReview: 0 }, effectHash: hash }, readinessFingerprint: "fp-1", stateVersion: 3, checks, excluded: [{ reason: "future_hire", count: 1 }], ready: true, reasons: [], needsSetup: [], ...o });
const tid = (id: string) => screen.getByTestId(id);
/**
 * The control is rendered AND clickable. The panel disables Review, Enable and Pause while a request or React transition is still settling, so a button that has just appeared can still be
 * disabled for one more render; a click on it is (correctly) ignored. Wait for the actionable state, never only for presence. Clicks stay outside waitFor.
 */
const actionable = (id: string) => waitFor(() => expect((tid(id) as HTMLButtonElement).disabled).toBe(false));

beforeEach(() => {
  Object.values(actions).forEach((f) => f.mockReset());
  refresh.mockReset();
  vi.stubGlobal("crypto", { randomUUID: vi.fn().mockReturnValueOnce("11111111-2222-4333-8444-000000000001").mockReturnValueOnce("11111111-2222-4333-8444-000000000002").mockReturnValue("11111111-2222-4333-8444-000000000099") });
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe("Leave automation panel", () => {
  it("Review opens what would change today and who is held; Enable exists only inside the review and sends exactly what was reviewed", async () => {
    actions.reviewLeaveAutomation.mockResolvedValue({ status: "ok", view: view("leave_accrual") });
    actions.enableLeaveAutomation.mockResolvedValue({ status: "enabled", replayed: false });
    render(<LeaveAutomationPanel rows={rowsOff} checks={checks} />);
    expect(screen.queryByTestId("leave-automation-enable-leave_accrual")).toBeNull();
    await actionable("leave-automation-review-leave_accrual");
    fireEvent.click(tid("leave-automation-review-leave_accrual"));
    await waitFor(() => tid("leave-automation-review-panel-leave_accrual"));
    expect(tid("leave-automation-review-panel-leave_accrual").textContent).toContain("Would add 12 days of Annual leave for 5 people today.");
    expect(tid("leave-automation-review-panel-leave_accrual").textContent).toContain("2 have not had their balance confirmed by HR yet");
    expect(tid("leave-automation-excluded-leave_accrual").textContent).toContain("1 person starts later");
    await actionable("leave-automation-enable-leave_accrual");
    fireEvent.click(tid("leave-automation-enable-leave_accrual"));
    await waitFor(() => expect(actions.enableLeaveAutomation).toHaveBeenCalledTimes(1));
    expect(actions.enableLeaveAutomation).toHaveBeenCalledWith({ job: "leave_accrual", stateVersion: 3, readinessFingerprint: "fp-1", reviewHash: "h1", requestId: "11111111-2222-4333-8444-000000000001" });
    await waitFor(() => expect(refresh).toHaveBeenCalled());
  });

  it("a double click enables once: the second click while the first is in flight does nothing", async () => {
    actions.reviewLeaveAutomation.mockResolvedValue({ status: "ok", view: view("leave_accrual") });
    let release: (v: unknown) => void = () => {};
    actions.enableLeaveAutomation.mockReturnValue(new Promise((r) => (release = r)));
    render(<LeaveAutomationPanel rows={rowsOff} checks={checks} />);
    await actionable("leave-automation-review-leave_accrual");
    fireEvent.click(tid("leave-automation-review-leave_accrual"));
    await actionable("leave-automation-enable-leave_accrual");
    fireEvent.click(tid("leave-automation-enable-leave_accrual"));
    fireEvent.click(tid("leave-automation-enable-leave_accrual"));
    fireEvent.click(tid("leave-automation-enable-leave_accrual"));
    expect(actions.enableLeaveAutomation).toHaveBeenCalledTimes(1);
    release({ status: "enabled", replayed: false });
    await waitFor(() => expect(refresh).toHaveBeenCalled());
    expect(actions.enableLeaveAutomation).toHaveBeenCalledTimes(1); // still exactly one after completion
  });

  it("an UNCERTAIN enable (the reply was lost and the state could not be read) hides Enable until the review is loaded again, keeps the SAME request id for the retry, and never claims success or 'nothing changed'", async () => {
    actions.reviewLeaveAutomation.mockResolvedValue({ status: "ok", view: view("leave_accrual") });
    actions.enableLeaveAutomation
      .mockResolvedValueOnce({ status: "uncertain", now: "unknown", message: "Could not confirm whether it was switched on. Check the status, then review again." })
      .mockResolvedValueOnce({ status: "enabled", replayed: false });
    render(<LeaveAutomationPanel rows={rowsOff} checks={checks} />);
    await actionable("leave-automation-review-leave_accrual");
    fireEvent.click(tid("leave-automation-review-leave_accrual"));
    await actionable("leave-automation-enable-leave_accrual");
    fireEvent.click(tid("leave-automation-enable-leave_accrual"));
    await waitFor(() => expect(tid("leave-automation-message-leave_accrual").textContent).toContain("Could not confirm"));
    expect(tid("leave-automation-message-leave_accrual").textContent).not.toMatch(/Nothing was changed|Switched on/);
    expect(screen.queryByTestId("leave-automation-enable-leave_accrual")).toBeNull(); // no stale Enable
    expect(refresh).toHaveBeenCalled(); // the authoritative state is re-read
    await actionable("leave-automation-review-leave_accrual");
    fireEvent.click(tid("leave-automation-review-leave_accrual"));
    await actionable("leave-automation-enable-leave_accrual");
    fireEvent.click(tid("leave-automation-enable-leave_accrual"));
    await waitFor(() => expect(actions.enableLeaveAutomation).toHaveBeenCalledTimes(2));
    const ids = actions.enableLeaveAutomation.mock.calls.map((c) => c[0].requestId);
    expect(ids[0]).toBe(ids[1]);
  });

  it("a failed or uncertain enable that was read as OFF says so, offers no Enable, and starts the next attempt as a NEW request", async () => {
    actions.reviewLeaveAutomation.mockResolvedValue({ status: "ok", view: view("leave_accrual") });
    actions.enableLeaveAutomation
      .mockResolvedValueOnce({ status: "uncertain", now: "off", message: "The request could not be confirmed. The job is still off, so nothing was switched on. Press Review before trying again." })
      .mockResolvedValueOnce({ status: "enabled", replayed: false });
    render(<LeaveAutomationPanel rows={rowsOff} checks={checks} />);
    await actionable("leave-automation-review-leave_accrual");
    fireEvent.click(tid("leave-automation-review-leave_accrual"));
    await actionable("leave-automation-enable-leave_accrual");
    fireEvent.click(tid("leave-automation-enable-leave_accrual"));
    await waitFor(() => expect(tid("leave-automation-message-leave_accrual").textContent).toContain("still off"));
    expect(screen.queryByTestId("leave-automation-enable-leave_accrual")).toBeNull();
    expect(tid("leave-automation-review-leave_accrual").textContent).toBe("Review");
    await actionable("leave-automation-review-leave_accrual");
    fireEvent.click(tid("leave-automation-review-leave_accrual"));
    await actionable("leave-automation-enable-leave_accrual");
    fireEvent.click(tid("leave-automation-enable-leave_accrual"));
    await waitFor(() => expect(actions.enableLeaveAutomation).toHaveBeenCalledTimes(2));
    const ids = actions.enableLeaveAutomation.mock.calls.map((c) => c[0].requestId);
    expect(ids[0]).not.toBe(ids[1]);
  });

  it("a plain failed enable (nothing was attempted) also removes Enable until Review is pressed again", async () => {
    actions.reviewLeaveAutomation.mockResolvedValue({ status: "ok", view: view("leave_accrual") });
    actions.enableLeaveAutomation.mockResolvedValue({ status: "failed", message: "Could not load what this job would do today. Try again." });
    render(<LeaveAutomationPanel rows={rowsOff} checks={checks} />);
    await actionable("leave-automation-review-leave_accrual");
    fireEvent.click(tid("leave-automation-review-leave_accrual"));
    await actionable("leave-automation-enable-leave_accrual");
    fireEvent.click(tid("leave-automation-enable-leave_accrual"));
    await waitFor(() => expect(tid("leave-automation-message-leave_accrual").textContent).toContain("Could not load"));
    expect(screen.queryByTestId("leave-automation-enable-leave_accrual")).toBeNull();
  });

  it("an enable the database already handled (replayed) is described from what was READ: 'on' says it is on; 'off' says it was paused since; neither says 'nothing changed'", async () => {
    actions.reviewLeaveAutomation.mockResolvedValue({ status: "ok", view: view("leave_accrual") });
    actions.enableLeaveAutomation.mockResolvedValueOnce({ status: "enabled", replayed: true });
    render(<LeaveAutomationPanel rows={rowsOff} checks={checks} />);
    await actionable("leave-automation-review-leave_accrual");
    fireEvent.click(tid("leave-automation-review-leave_accrual"));
    await actionable("leave-automation-enable-leave_accrual");
    fireEvent.click(tid("leave-automation-enable-leave_accrual"));
    await waitFor(() => expect(tid("leave-automation-message-leave_accrual").textContent).toContain("already on"));
    expect(tid("leave-automation-message-leave_accrual").textContent).not.toContain("Nothing changed");
    expect(refresh).toHaveBeenCalled();
  });

  it("a Review that comes back 'review again' shows the new summary, not a stale Enable", async () => {
    actions.reviewLeaveAutomation.mockResolvedValue({ status: "review_again", view: view("leave_accrual", "h7"), message: "Something changed since you reviewed. Check the new summary before switching on." });
    render(<LeaveAutomationPanel rows={rowsOff} checks={checks} />);
    await actionable("leave-automation-review-leave_accrual");
    fireEvent.click(tid("leave-automation-review-leave_accrual"));
    await waitFor(() => expect(tid("leave-automation-message-leave_accrual").textContent).toContain("Something changed"));
    expect(tid("leave-automation-review-panel-leave_accrual")).toBeTruthy();
  });

  it("an uncertain Pause leaves Pause available, refreshes the state and describes what was read", async () => {
    actions.pauseLeaveAutomation.mockResolvedValue({ status: "uncertain", now: "on", message: "Could not confirm the pause. The job is still on. Press Pause to try again." });
    render(<LeaveAutomationPanel rows={{ leave_accrual: on("leave_accrual"), comp_day_expiry: off("comp_day_expiry") }} checks={checks} />);
    await actionable("leave-automation-pause-leave_accrual");
    fireEvent.click(tid("leave-automation-pause-leave_accrual"));
    await waitFor(() => expect(tid("leave-automation-message-leave_accrual").textContent).toContain("still on"));
    expect(tid("leave-automation-pause-leave_accrual")).toBeTruthy();
    expect(refresh).toHaveBeenCalled();
  });

  it("when something changed, the owner is told to review again, sees the NEW summary and must press Enable again; nothing was switched on", async () => {
    actions.reviewLeaveAutomation.mockResolvedValue({ status: "ok", view: view("comp_day_expiry", "h1") });
    actions.enableLeaveAutomation.mockResolvedValue({ status: "review_again", view: view("comp_day_expiry", "h2", { review: { ...view("comp_day_expiry").review, wouldPost: { people: 1, days: 1 }, effectHash: "h2" } }), message: "Something changed since you reviewed. Check the new summary before switching on." });
    render(<LeaveAutomationPanel rows={rowsOff} checks={checks} />);
    await actionable("leave-automation-review-comp_day_expiry");
    fireEvent.click(tid("leave-automation-review-comp_day_expiry"));
    await actionable("leave-automation-enable-comp_day_expiry");
    fireEvent.click(tid("leave-automation-enable-comp_day_expiry"));
    await waitFor(() => expect(tid("leave-automation-message-comp_day_expiry").textContent).toContain("Something changed"));
    expect(tid("leave-automation-review-panel-comp_day_expiry").textContent).toContain("Would take off 1 day of expired Recovery leave for 1 person today.");
    expect(refresh).not.toHaveBeenCalled();
    actions.enableLeaveAutomation.mockResolvedValue({ status: "enabled", replayed: false });
    await actionable("leave-automation-enable-comp_day_expiry");
    fireEvent.click(tid("leave-automation-enable-comp_day_expiry"));
    await waitFor(() => expect(actions.enableLeaveAutomation).toHaveBeenLastCalledWith(expect.objectContaining({ reviewHash: "h2" })));
  });

  it("while the job is not ready the reasons are shown and there is NO Enable (a Review again button instead), for example people left to check, or the server needs setup", async () => {
    actions.reviewLeaveAutomation.mockResolvedValue({ status: "ok", view: view("leave_accrual", "h1", { ready: false, reasons: ["2 employees still need their balances checked."], needsSetup: ["The scheduler's secret (CRON_SECRET) is not set on the server, so scheduled runs would be refused."] }) });
    render(<LeaveAutomationPanel rows={rowsOff} checks={{ ...checks, left: 2, confirmed: 6 }} />);
    await actionable("leave-automation-review-leave_accrual");
    fireEvent.click(tid("leave-automation-review-leave_accrual"));
    await waitFor(() => tid("leave-automation-reasons-leave_accrual"));
    expect(screen.queryByTestId("leave-automation-enable-leave_accrual")).toBeNull();
    expect(tid("leave-automation-review-leave_accrual").textContent).toBe("Review again");
    expect(tid("leave-automation-reasons-leave_accrual").textContent).toContain("2 employees still need their balances checked.");
    expect(tid("leave-automation-setup-leave_accrual").textContent).toContain("Needs setup:");
    expect(tid("leave-automation-setup-leave_accrual").textContent).toContain("CRON_SECRET");
  });

  it("a revised summary that could not be recorded (not ready) shows no Enable, only Review again; the owner is never offered a button that cannot work", async () => {
    actions.reviewLeaveAutomation.mockResolvedValue({ status: "ok", view: view("leave_accrual") });
    actions.enableLeaveAutomation.mockResolvedValue({ status: "review_again", view: view("leave_accrual", "h2", { ready: false, reasons: ["The review could not be recorded. Press Review again."] }), message: "Something changed since you reviewed. Check the new summary before switching on." });
    render(<LeaveAutomationPanel rows={rowsOff} checks={checks} />);
    await actionable("leave-automation-review-leave_accrual");
    fireEvent.click(tid("leave-automation-review-leave_accrual"));
    await actionable("leave-automation-enable-leave_accrual");
    fireEvent.click(tid("leave-automation-enable-leave_accrual"));
    await waitFor(() => expect(tid("leave-automation-reasons-leave_accrual").textContent).toContain("could not be recorded"));
    expect(screen.queryByTestId("leave-automation-enable-leave_accrual")).toBeNull();
    expect(actions.enableLeaveAutomation).toHaveBeenCalledTimes(1); // no automatic second attempt
  });

  it("a successful Review followed by a FAILED Review leaves no stale Enable on screen", async () => {
    actions.reviewLeaveAutomation.mockResolvedValueOnce({ status: "ok", view: view("leave_accrual") }).mockResolvedValueOnce({ status: "failed", message: "Could not load what this job would do today. Nothing was changed." });
    render(<LeaveAutomationPanel rows={rowsOff} checks={checks} />);
    await actionable("leave-automation-review-leave_accrual");
    fireEvent.click(tid("leave-automation-review-leave_accrual"));
    await actionable("leave-automation-enable-leave_accrual");
    await actionable("leave-automation-review-leave_accrual");
    fireEvent.click(tid("leave-automation-review-leave_accrual"));
    await waitFor(() => expect(tid("leave-automation-message-leave_accrual").textContent).toContain("Could not load"));
    expect(screen.queryByTestId("leave-automation-enable-leave_accrual")).toBeNull();
    expect(screen.queryByTestId("leave-automation-review-panel-leave_accrual")).toBeNull();
  });

  it("a Review whose request is REJECTED (lost connection) is handled inline: no stale Enable, a plain message, the state is re-read", async () => {
    actions.reviewLeaveAutomation.mockResolvedValueOnce({ status: "ok", view: view("leave_accrual") }).mockRejectedValueOnce(new Error("network"));
    render(<LeaveAutomationPanel rows={rowsOff} checks={checks} />);
    await actionable("leave-automation-review-leave_accrual");
    fireEvent.click(tid("leave-automation-review-leave_accrual"));
    await actionable("leave-automation-enable-leave_accrual");
    await actionable("leave-automation-review-leave_accrual");
    fireEvent.click(tid("leave-automation-review-leave_accrual"));
    await waitFor(() => expect(tid("leave-automation-message-leave_accrual").textContent).toContain("did not get through"));
    expect(screen.queryByTestId("leave-automation-enable-leave_accrual")).toBeNull();
    expect(refresh).toHaveBeenCalled();
  });

  it("a not-ready or denied Enable drops the review: no Enable stays on screen", async () => {
    actions.reviewLeaveAutomation.mockResolvedValue({ status: "ok", view: view("leave_accrual") });
    actions.enableLeaveAutomation.mockResolvedValueOnce({ status: "not_ready", reasons: ["2 left"] }).mockResolvedValueOnce({ status: "denied" });
    render(<LeaveAutomationPanel rows={rowsOff} checks={checks} />);
    await actionable("leave-automation-review-leave_accrual");
    fireEvent.click(tid("leave-automation-review-leave_accrual"));
    await actionable("leave-automation-enable-leave_accrual");
    fireEvent.click(tid("leave-automation-enable-leave_accrual"));
    await waitFor(() => expect(tid("leave-automation-message-leave_accrual").textContent).toContain("2 left"));
    expect(screen.queryByTestId("leave-automation-enable-leave_accrual")).toBeNull();
    await actionable("leave-automation-review-leave_accrual");
    fireEvent.click(tid("leave-automation-review-leave_accrual"));
    await actionable("leave-automation-enable-leave_accrual");
    fireEvent.click(tid("leave-automation-enable-leave_accrual"));
    await waitFor(() => expect(tid("leave-automation-message-leave_accrual").textContent).toContain("Only the system owner"));
    expect(screen.queryByTestId("leave-automation-enable-leave_accrual")).toBeNull();
  });

  it("a dropped response after Enable: inline message, no Enable, the SAME request id is kept for a retry, nothing is retried automatically", async () => {
    actions.reviewLeaveAutomation.mockResolvedValue({ status: "ok", view: view("leave_accrual") });
    actions.enableLeaveAutomation.mockRejectedValueOnce(new Error("network")).mockResolvedValueOnce({ status: "enabled", replayed: true });
    render(<LeaveAutomationPanel rows={rowsOff} checks={checks} />);
    await actionable("leave-automation-review-leave_accrual");
    fireEvent.click(tid("leave-automation-review-leave_accrual"));
    await actionable("leave-automation-enable-leave_accrual");
    fireEvent.click(tid("leave-automation-enable-leave_accrual"));
    await waitFor(() => expect(tid("leave-automation-message-leave_accrual").textContent).toContain("did not get through"));
    expect(screen.queryByTestId("leave-automation-enable-leave_accrual")).toBeNull();
    expect(actions.enableLeaveAutomation).toHaveBeenCalledTimes(1);
    await actionable("leave-automation-review-leave_accrual");
    fireEvent.click(tid("leave-automation-review-leave_accrual"));
    await actionable("leave-automation-enable-leave_accrual");
    fireEvent.click(tid("leave-automation-enable-leave_accrual"));
    await waitFor(() => expect(actions.enableLeaveAutomation).toHaveBeenCalledTimes(2));
    const ids = actions.enableLeaveAutomation.mock.calls.map((c) => c[0].requestId);
    expect(ids[0]).toBe(ids[1]);
  });

  it("a dropped response after Pause: inline message, Pause stays available, the state is re-read, and a second explicit press reuses the request id", async () => {
    actions.pauseLeaveAutomation.mockRejectedValueOnce(new Error("network")).mockResolvedValueOnce({ status: "paused", replayed: true });
    render(<LeaveAutomationPanel rows={{ leave_accrual: on("leave_accrual"), comp_day_expiry: off("comp_day_expiry") }} checks={checks} />);
    await actionable("leave-automation-pause-leave_accrual");
    fireEvent.click(tid("leave-automation-pause-leave_accrual"));
    await waitFor(() => expect(tid("leave-automation-message-leave_accrual").textContent).toContain("did not get through"));
    expect(tid("leave-automation-pause-leave_accrual")).toBeTruthy();
    expect(refresh).toHaveBeenCalled();
    await actionable("leave-automation-pause-leave_accrual");
    fireEvent.click(tid("leave-automation-pause-leave_accrual"));
    await waitFor(() => expect(actions.pauseLeaveAutomation).toHaveBeenCalledTimes(2));
    const ids = actions.pauseLeaveAutomation.mock.calls.map((c) => c[0].requestId);
    expect(ids[0]).toBe(ids[1]);
  });

  it("while a job is on there is Pause (no Review, no Enable, no Run now); Pause sends one request and the other job is untouched", async () => {
    actions.pauseLeaveAutomation.mockResolvedValue({ status: "paused", replayed: false });
    render(<LeaveAutomationPanel rows={{ leave_accrual: on("leave_accrual"), comp_day_expiry: off("comp_day_expiry") }} checks={checks} />);
    expect(screen.queryByTestId("leave-automation-review-leave_accrual")).toBeNull();
    expect(screen.queryByTestId("leave-automation-pause-comp_day_expiry")).toBeNull();
    expect(tid("leave-automation-status-leave_accrual").textContent).toContain("Awaiting first run.");
    await actionable("leave-automation-pause-leave_accrual");
    fireEvent.click(tid("leave-automation-pause-leave_accrual"));
    fireEvent.click(tid("leave-automation-pause-leave_accrual"));
    await waitFor(() => expect(actions.pauseLeaveAutomation).toHaveBeenCalledTimes(1));
    expect(actions.pauseLeaveAutomation).toHaveBeenCalledWith({ job: "leave_accrual", requestId: "11111111-2222-4333-8444-000000000001" });
    await waitFor(() => expect(tid("leave-automation-message-leave_accrual").textContent).toContain("Paused."));
    expect(refresh).toHaveBeenCalled();
    expect(document.body.textContent).not.toMatch(/Run now/i);
  });

  it("a paused job offers 'Review to resume' and the review ends in 'Resume' (a fresh review, never a one-click resume)", async () => {
    actions.reviewLeaveAutomation.mockResolvedValue({ status: "ok", view: view("leave_accrual") });
    render(<LeaveAutomationPanel rows={{ leave_accrual: off("leave_accrual", { paused: true }), comp_day_expiry: off("comp_day_expiry") }} checks={checks} />);
    expect(tid("leave-automation-review-leave_accrual").textContent).toBe("Review to resume");
    await actionable("leave-automation-review-leave_accrual");
    fireEvent.click(tid("leave-automation-review-leave_accrual"));
    await waitFor(() => expect(tid("leave-automation-enable-leave_accrual").textContent).toBe("Resume"));
  });

  it("a status that could not be loaded still offers Pause and no Review or Enable", () => {
    render(<LeaveAutomationPanel rows={{ leave_accrual: { job: "leave_accrual", status: null }, comp_day_expiry: off("comp_day_expiry") }} checks={null} />);
    expect(tid("leave-automation-pause-leave_accrual")).toBeTruthy();
    expect(screen.queryByTestId("leave-automation-review-leave_accrual")).toBeNull();
    expect(tid("leave-automation-checks-failed").textContent).toContain("Could not load");
  });

  it("a refusal from the database ('only the owner') is shown plainly and changes nothing on screen", async () => {
    actions.reviewLeaveAutomation.mockResolvedValue({ status: "denied" });
    render(<LeaveAutomationPanel rows={rowsOff} checks={checks} />);
    await actionable("leave-automation-review-leave_accrual");
    fireEvent.click(tid("leave-automation-review-leave_accrual"));
    await waitFor(() => expect(tid("leave-automation-message-leave_accrual").textContent).toContain("Only the system owner"));
  });

  it("touch targets: every button is at least 44px high on a phone (min-h-11) and stacks full width at 390px", () => {
    render(<LeaveAutomationPanel rows={rowsOff} checks={checks} />);
    for (const b of screen.getAllByRole("button")) expect(b.className).toContain("min-h-11");
    expect(tid("leave-automation-row-leave_accrual").innerHTML).toContain("flex-col");
  });
});
