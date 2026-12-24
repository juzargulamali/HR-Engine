/**
 * @vitest-environment jsdom
 */
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

const requestPersonalCorrection = vi.fn();
const withdrawPersonalCorrection = vi.fn();
vi.mock("@/lib/actions/personalCorrections", () => ({
  requestPersonalCorrection: (...a: unknown[]) => requestPersonalCorrection(...a),
  withdrawPersonalCorrection: (...a: unknown[]) => withdrawPersonalCorrection(...a),
}));

import { MyPersonalCorrections, PersonalCorrectionRequestForm } from "./personal-correction-request";
import type { PersonalCorrection } from "@/lib/hr/personal-corrections";

// HR Batch 1: an HR or Finance person asks for a correction to their own record from their own Employment tab. Fictional data.
afterEach(() => { cleanup(); requestPersonalCorrection.mockReset(); withdrawPersonalCorrection.mockReset(); });
const fill = () => {
  fireEvent.click(screen.getByRole("button", { name: "Ask for a correction" }));
  fireEvent.change(screen.getByLabelText("What is it about?"), { target: { value: "pay_input" } });
  fireEvent.change(screen.getByLabelText("Which record?"), { target: { value: "Transport allowance, April" } });
  fireEvent.change(screen.getByLabelText("Recorded now"), { target: { value: "AED 300" } });
  fireEvent.change(screen.getByLabelText("Should be"), { target: { value: "AED 450" } });
  fireEvent.change(screen.getByLabelText("Difference (optional)"), { target: { value: "+AED 150" } });
  fireEvent.change(screen.getByLabelText("Reason"), { target: { value: "Agreed in the March review." } });
};

describe("PersonalCorrectionRequestForm", () => {
  it("says who decides and that the person cannot post it, and shows the effect before sending: recorded now, should be, difference and date", () => {
    render(<PersonalCorrectionRequestForm today="2026-04-02" />);
    fill();
    expect(screen.getByTestId("personal-correction-form").textContent).toMatch(/Your current reporting manager decides this request/);
    expect(screen.getByTestId("personal-correction-form").textContent).toMatch(/You cannot post it yourself/);
    const effect = screen.getByTestId("personal-correction-effect").textContent ?? "";
    for (const t of ["AED 300", "AED 450", "+AED 150", "2 Apr 2026", "Nothing changes until it is approved and corrected by someone else"]) expect(effect).toContain(t);
  });

  it("a failed send shows the reason, keeps everything that was typed, and a second send carries the SAME request key", async () => {
    requestPersonalCorrection.mockResolvedValue({ error: "Couldn’t send the request. Nothing was saved. Try again." });
    const { container } = render(<PersonalCorrectionRequestForm today="2026-04-02" />);
    fill();
    await act(async () => { fireEvent.submit(container.querySelector("form")!); });
    expect(await screen.findByText(/Nothing was saved/)).toBeTruthy();
    expect((screen.getByLabelText("What is it about?") as HTMLSelectElement).value).toBe("pay_input");
    expect((screen.getByLabelText("Which record?") as HTMLInputElement).value).toBe("Transport allowance, April");
    expect((screen.getByLabelText("Should be") as HTMLInputElement).value).toBe("AED 450");
    expect((screen.getByLabelText("Reason") as HTMLTextAreaElement).value).toBe("Agreed in the March review.");
    await act(async () => { fireEvent.submit(container.querySelector("form")!); });
    const keys = requestPersonalCorrection.mock.calls.map((c) => (c[1] as FormData).get("requestKey"));
    expect(keys).toHaveLength(2);
    expect(keys[0]).toBe(keys[1]);
    expect(String(keys[0]).length).toBeGreaterThanOrEqual(8);
  });

  it("after a saved request the answer is shown, the form closes and the next request gets a new key", async () => {
    requestPersonalCorrection.mockResolvedValue({ error: null, saved: "Sent. Waiting for Fictional Manager to decide." });
    const { container } = render(<PersonalCorrectionRequestForm today="2026-04-02" />);
    fill();
    await act(async () => { fireEvent.submit(container.querySelector("form")!); });
    expect((await screen.findByTestId("personal-correction-saved")).textContent).toBe("Sent. Waiting for Fictional Manager to decide.");
    const first = (requestPersonalCorrection.mock.calls[0]![1] as FormData).get("requestKey");
    fill();
    await act(async () => { fireEvent.submit(container.querySelector("form")!); });
    expect((requestPersonalCorrection.mock.calls[1]![1] as FormData).get("requestKey")).not.toBe(first);
  });
});

describe("MyPersonalCorrections", () => {
  const c: PersonalCorrection = {
    id: "c1", company_id: "co1", company_name: "Fictional Alpha LLC", employee_id: "e1", requester_name: "Fictional Requester", category: "leave_balance", subject: "Annual leave balance",
    current_value: "12 days", proposed_value: "14 days", difference: "+2 days", effective_date: "2026-04-01", reason: "Two days were charged twice.", status: "waiting", created_at: "2026-04-02T08:00:00Z",
    route_state: "needs_reviewer", handler_name: null, responsible: "HR Admin (Fictional Other HR)", next_step: "Kept, and needs a reviewer: no reporting manager is set for the requester. An HR Admin for Fictional Alpha LLC other than the requester can name a reviewer.",
    decision_note: null, applied_reference: null, my_part: "requester",
  };
  it("each request shows recorded, asked for, difference, date, status, who is responsible and the next step; a waiting one can be withdrawn, a decided one cannot", () => {
    render(<MyPersonalCorrections requests={[c, { ...c, id: "c2", status: "approved", route_state: null, responsible: "HR Admin (not the requester)", next_step: "Approved by Fictional Manager." }]} />);
    const text = screen.getByTestId("my-personal-corrections").textContent ?? "";
    for (const t of ["Annual leave balance", "12 days", "14 days", "+2 days", "1 Apr 2026", "Waiting: needs a reviewer", "Responsible: HR Admin (Fictional Other HR)", "can name a reviewer", "Approved, not yet corrected"]) expect(text).toContain(t);
    expect(screen.getAllByRole("button", { name: "Withdraw request" })).toHaveLength(1);
  });
  it("with no requests it says so in words", () => {
    render(<MyPersonalCorrections requests={[]} />);
    expect(screen.getByText("You have not asked for a correction to your own record.")).toBeTruthy();
  });
});

// HR Batch 1 round 2 (owner answer Q19): on My Attendance Clock the same form is for attendance only. Fictional data.
describe("PersonalCorrectionRequestForm for one kind (an employee's attendance correction)", () => {
  it("offers no choice of kind, sends 'attendance', asks for the date of the attendance, and keeps what was typed after a refusal", async () => {
    requestPersonalCorrection.mockResolvedValue({ error: "Enter the reason (5 to 1000 characters)." });
    const { container } = render(<PersonalCorrectionRequestForm today="2026-04-02" only="attendance" />);
    fireEvent.click(screen.getByRole("button", { name: "Ask for a correction" }));
    expect(screen.queryByLabelText("What is it about?")).toBeNull();
    expect(screen.getByLabelText("Date of the attendance")).toBeTruthy();
    fireEvent.change(screen.getByLabelText("Which record?"), { target: { value: "Attendance on 1 April" } });
    fireEvent.change(screen.getByLabelText("Recorded now"), { target: { value: "Clock-out 14:00" } });
    fireEvent.change(screen.getByLabelText("Should be"), { target: { value: "Clock-out 18:00" } });
    fireEvent.change(screen.getByLabelText("Reason"), { target: { value: "Forgot to clock out; left at 18:00." } });
    expect(screen.getByTestId("personal-correction-form").textContent).toMatch(/Your current reporting manager decides this request.*You cannot post it yourself/);
    await act(async () => { fireEvent.submit(container.querySelector("form")!); });
    const sent = requestPersonalCorrection.mock.calls[0]![1] as FormData;
    expect([sent.get("category"), sent.get("subject"), sent.get("proposedValue"), sent.get("reason")]).toEqual(["attendance", "Attendance on 1 April", "Clock-out 18:00", "Forgot to clock out; left at 18:00."]);
    expect(await screen.findByText(/Enter the reason/)).toBeTruthy();
    expect((screen.getByLabelText("Should be") as HTMLInputElement).value).toBe("Clock-out 18:00");
  });
});
