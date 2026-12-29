// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

vi.mock("@/lib/actions/roundA", () => ({
  respondToCorrection: vi.fn(async () => { throw new TypeError("fetch failed"); }),
  actOnAttendanceChange: vi.fn(async () => ({ error: null, done: "Withdrawn." })),
  addCorrectionFacts: vi.fn(), answerAttendanceGap: vi.fn(), authorisePayTerms: vi.fn(), resolveCorrection: vi.fn(),
}));

import { actOnAttendanceChange } from "@/lib/actions/roundA";
import { CorrectionAnswerForm, WithdrawChangeForm } from "./round-a-controls";

afterEach(cleanup);
describe("round A forms", () => {
  it("a failed send says so on the form and keeps what was typed", async () => {
    render(<CorrectionAnswerForm noticeId="n1" revision={1} offline={false} />);
    const box = screen.getByLabelText("What is wrong (needed to raise a concern)") as HTMLTextAreaElement;
    fireEvent.change(box, { target: { value: "Fictional: the hours are mine" } });
    fireEvent.click(screen.getByRole("button", { name: "Raise a concern", hidden: true }));
    await waitFor(() => expect(screen.getByRole("alert").textContent).toMatch(/could not confirm|offline|connection/i));
    expect(box.value).toBe("Fictional: the hours are mine");
  });
  it("withdrawing asks first and sends the withdraw action once", async () => {
    const ask = vi.spyOn(window, "confirm").mockReturnValueOnce(false).mockReturnValueOnce(true);
    render(<WithdrawChangeForm changeId="c1" noticeId="n2" revision={2} />);
    fireEvent.click(screen.getByRole("button", { name: "Withdraw the change" }));
    expect(actOnAttendanceChange).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("button", { name: "Withdraw the change" }));
    await waitFor(() => expect(screen.getByRole("status").textContent).toBe("Withdrawn."));
    const form = vi.mocked(actOnAttendanceChange).mock.calls[0]![1];
    expect([form.get("changeId"), form.get("noticeId"), form.get("revision"), form.get("action")]).toEqual(["c1", "n2", "2", "withdraw"]);
    ask.mockRestore();
  });
});
