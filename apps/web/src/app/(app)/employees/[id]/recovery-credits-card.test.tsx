/**
 * @vitest-environment jsdom
 */
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { RecoveryCreditLot } from "@/lib/actions/recoveryCredit";

// HR Batch 1: Recovery credits on the employee profile's Leave tab, with HR's hold, release and extension. MOCKED: the server actions (their database side is
// proven in packages/rls-tests/test/hr_recovery_integrity.rls.test.ts). Fictional data only.
const hold = vi.fn();
const release = vi.fn();
const extend = vi.fn();
const refresh = vi.fn();
vi.mock("@/lib/actions/recoveryCredit", () => ({
  holdRecoveryCredit: (...a: unknown[]) => hold(...a),
  releaseRecoveryCreditHoldForCredit: (...a: unknown[]) => release(...a),
  extendRecoveryCredit: (...a: unknown[]) => extend(...a),
}));
vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh, push: vi.fn() }) }));
vi.mock("next/link", () => ({ default: ({ children, href }: { children: React.ReactNode; href: string }) => <a href={href}>{children}</a> }));

import { RecoveryCreditsCard } from "./recovery-credits-card";

const lot = (o: Partial<RecoveryCreditLot> = {}): RecoveryCreditLot => ({ credit_id: "c1", earned_date: "2026-09-05", days_remaining: 1, expiry_date: "2026-12-05", final_usable_date: "2026-12-04", state: "usable", source: null, hold_reason: null, extended_from: null, needs_review: false, ...o });
const rowOf = (id: string) => within(screen.getByTestId(`recovery-credit-${id}`));
beforeEach(() => { hold.mockReset(); release.mockReset(); extend.mockReset(); refresh.mockReset(); });
afterEach(cleanup);

describe("Recovery Leave credits on the employee profile", () => {
  it("shows each credit's last usable date, lists credits with no date apart, and a failed read is said rather than shown as no credits", () => {
    const { unmount } = render(<RecoveryCreditsCard lots={[lot(), lot({ credit_id: "c2", expiry_date: null, final_usable_date: null, state: "no_date", days_remaining: 0.5 })]} canManage={false} retryHref="/employees/e1?tab=leave" />);
    expect(within(screen.getByTestId("recovery-credits-dated")).getByText("4 Dec 2026")).toBeTruthy();
    expect(within(screen.getByTestId("recovery-credits-undated")).getByText("no last usable date recorded")).toBeTruthy();
    expect(screen.queryByRole("button")).toBeNull(); // someone who is not HR Admin of the company gets no controls
    unmount();
    render(<RecoveryCreditsCard lots={null} canManage retryHref="/employees/e1?tab=leave" />);
    expect(screen.getByText(/Could not load the Recovery Leave credits/)).toBeTruthy();
  });

  it("HR puts a credit on hold with a reason; a refusal keeps what was typed and says so", async () => {
    hold.mockResolvedValue({ error: "You cannot change your own Recovery credit. Ask another HR Admin." });
    render(<RecoveryCreditsCard lots={[lot()]} canManage retryHref="/x" />);
    fireEvent.click(rowOf("c1").getByRole("button", { name: "Put on hold" }));
    const save = rowOf("c1").getByRole("button", { name: "Put on hold" });
    expect((save as HTMLButtonElement).disabled).toBe(true); // a reason is needed first
    fireEvent.change(rowOf("c1").getByLabelText("Why this credit is being put on hold"), { target: { value: "Disputed dates" } });
    fireEvent.click(rowOf("c1").getByRole("button", { name: "Put on hold" }));
    await waitFor(() => expect(rowOf("c1").getByText(/You cannot change your own Recovery credit/)).toBeTruthy());
    expect(hold).toHaveBeenCalledWith({ creditId: "c1", reason: "Disputed dates" });
    expect((rowOf("c1").getByLabelText("Why this credit is being put on hold") as HTMLInputElement).value).toBe("Disputed dates");
    expect(refresh).not.toHaveBeenCalled();
  });

  it("a credit on hold shows why and offers the release, which says how the review ended", async () => {
    release.mockResolvedValue({ error: null });
    render(<RecoveryCreditsCard lots={[lot({ state: "on_hold", hold_reason: "Disputed dates" })]} canManage retryHref="/x" />);
    expect(rowOf("c1").getByText(/On hold for review: Disputed dates/)).toBeTruthy();
    // Round 2 (Q07, Q17): the hold keeps the days out of use AND out of expiry, and the card says so (it used to say the hold does not stop the credit being used)
    expect(screen.getByTestId("recovery-credit-hold-c1").textContent).toMatch(/a leave request cannot use them and they cannot expire until an HR Admin releases the hold and says how the review ended/);
    expect(screen.getByTestId("recovery-credit-hold-c1").textContent).not.toMatch(/does not stop it being used/);
    expect(screen.getByTestId("recovery-credits-waiting").textContent).toMatch(/Waiting for HR review: 1 day on hold\. These days are not used by a leave request and do not expire until HR has reviewed them\./);
    expect(rowOf("c1").queryByRole("button", { name: "Put on hold" })).toBeNull();
    fireEvent.click(rowOf("c1").getByRole("button", { name: "Release the hold" }));
    fireEvent.change(rowOf("c1").getByLabelText("How the review ended"), { target: { value: "Dates confirmed" } });
    fireEvent.click(rowOf("c1").getByRole("button", { name: "Release the hold" }));
    await waitFor(() => expect(rowOf("c1").getByText("The hold was released. The days are back in the balance with their original dates.")).toBeTruthy());
    expect(release).toHaveBeenCalledWith({ creditId: "c1", resolution: "Dates confirmed" });
    expect(refresh).toHaveBeenCalledTimes(1);
  });

  it("a credit with no date cannot be put on hold (it is already kept out of use), and a held credit whose date has passed says how to make it usable", () => {
    render(<RecoveryCreditsCard lots={[lot({ credit_id: "c2", expiry_date: null, final_usable_date: null, state: "no_date", days_remaining: 0.5 }), lot({ credit_id: "c3", state: "on_hold", expiry_date: "2020-01-02", final_usable_date: "2020-01-01", hold_reason: "Disputed" })]} canManage retryHref="/x" />);
    expect(rowOf("c2").queryByRole("button", { name: "Put on hold" })).toBeNull();
    expect(rowOf("c2").getByText(/a leave request cannot use these days and they do not expire\. They wait for HR to record the verified dates/)).toBeTruthy();
    expect(screen.getByTestId("recovery-credit-hold-c3").textContent).toMatch(/Its last usable date has passed: releasing the hold returns the days with that date, so they still cannot be used\. To make them usable, use Extend/);
    expect(rowOf("c3").getByRole("button", { name: "Extend" })).toBeTruthy();
    expect(screen.getByTestId("recovery-credits-waiting").textContent).toMatch(/1 day on hold and 0\.5 days with no date recorded/);
  });

  it("an extension needs a new date and a reason, and pressing save again after a failure sends the same reference so one extension is recorded", async () => {
    extend.mockResolvedValue({ error: "Could not extend the credit. Nothing was changed that you can rely on; reload and check before trying again." });
    render(<RecoveryCreditsCard lots={[lot()]} canManage retryHref="/x" />);
    fireEvent.click(rowOf("c1").getByRole("button", { name: "Extend" }));
    const save = () => rowOf("c1").getByRole("button", { name: "Record the extension" }) as HTMLButtonElement;
    expect(save().disabled).toBe(true);
    fireEvent.change(rowOf("c1").getByLabelText(/^New expiry date/), { target: { value: "2027-01-31" } });
    fireEvent.change(rowOf("c1").getByLabelText(/^Reason for the extension/), { target: { value: "Fictional approval memo" } });
    fireEvent.click(save());
    await waitFor(() => expect(extend).toHaveBeenCalledTimes(1));
    await waitFor(() => expect(save().disabled).toBe(false));
    fireEvent.click(save());
    await waitFor(() => expect(extend).toHaveBeenCalledTimes(2));
    const [first, second] = extend.mock.calls.map((c) => c[0] as { requestKey: string; newExpiryDate: string; reason: string });
    expect(first).toMatchObject({ creditId: "c1", newExpiryDate: "2027-01-31", reason: "Fictional approval memo" });
    expect(second!.requestKey).toBe(first!.requestKey);
  });

  it("a credit with no date, or one whose history needs review, offers no extension", () => {
    render(<RecoveryCreditsCard lots={[lot({ credit_id: "c2", expiry_date: null, final_usable_date: null, state: "no_date" }), lot({ credit_id: "c3", needs_review: true })]} canManage retryHref="/x" />);
    expect(rowOf("c2").queryByRole("button", { name: "Extend" })).toBeNull();
    expect(rowOf("c3").queryByRole("button", { name: "Extend" })).toBeNull();
    // Round 2: a credit with no date is already kept out of use until HR records its dates, so there is nothing to put on hold (the database refuses it too)
    expect(rowOf("c2").queryByRole("button", { name: "Put on hold" })).toBeNull();
    expect(rowOf("c3").getByRole("button", { name: "Put on hold" })).toBeTruthy();
  });
});
