/**
 * @vitest-environment jsdom
 */
// One step form (fictional data): a field that only matters for one answer is shown only then, and what was typed survives a refusal.
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { LifecycleForm } from "./lifecycle-form";
import { ContractTermFields } from "./contract-term-fields";

vi.mock("@/lib/actions/lifecycle", () => ({
  lifecycleStep: async (_p: unknown, form: FormData) => ({ error: "Give a reason.", values: Object.fromEntries(form) as Record<string, string> }),
}));
afterEach(cleanup);

const answer = { name: "response", label: "Answer", type: "select" as const, options: [{ value: "", label: "Choose…" }, { value: "accept", label: "Accept" }, { value: "propose", label: "Propose" }] };

describe("LifecycleForm", () => {
  it("shows a conditional field only for the answer it belongs to, and keeps everything typed after a refusal", async () => {
    render(<LifecycleForm step="respond" submit="Record" fields={[answer, { name: "lastDay", label: "Other day", type: "date", when: { field: "response", in: ["propose"] } }, { name: "note", label: "Note", type: "textarea" }, { name: "half", label: "Half day", type: "checkbox" }]} />);
    expect(screen.queryByLabelText("Other day")).toBeNull();
    fireEvent.change(screen.getByLabelText("Answer"), { target: { value: "propose" } });
    fireEvent.change(screen.getByLabelText("Other day"), { target: { value: "2027-04-30" } });
    fireEvent.change(screen.getByLabelText("Note"), { target: { value: "A long explanation that must not be lost" } });
    fireEvent.click(screen.getByLabelText("Half day"));
    fireEvent.click(screen.getByRole("button", { name: "Record" }));
    await waitFor(() => expect(screen.getByRole("alert").textContent).toContain("Give a reason."));
    expect((screen.getByLabelText("Answer") as HTMLSelectElement).value).toBe("propose");
    expect((screen.getByLabelText("Other day") as HTMLInputElement).value).toBe("2027-04-30");
    expect((screen.getByLabelText("Note") as HTMLTextAreaElement).value).toBe("A long explanation that must not be lost");
    expect((screen.getByLabelText("Half day") as HTMLInputElement).checked).toBe(true);
  });
});

describe("contract terms", () => {
  it("asks for a probation end date only for another end date, and says a renewal keeps probation", () => {
    render(<ContractTermFields renewal />);
    expect(screen.queryByLabelText("Probation end date")).toBeNull();
    fireEvent.change(screen.getByLabelText("Probation"), { target: { value: "custom" } });
    expect(screen.getByLabelText("Probation end date")).toBeTruthy();
    expect(document.body.textContent).toContain("A renewal does not restart it.");
  });
});
