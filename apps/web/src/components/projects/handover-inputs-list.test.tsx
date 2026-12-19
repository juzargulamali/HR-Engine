// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
afterEach(cleanup);

const select = vi.fn(async () => ({ error: null }));
vi.mock("@/lib/actions/handoverInputs", () => ({ selectHandoverInput: (...a: unknown[]) => select(...(a as [])), withdrawHandoverInput: vi.fn(), receiveHandoverInput: vi.fn(), getHandoverInputUrl: vi.fn() }));
import { HandoverInputsChooser, HandoverInputsList } from "./handover-inputs-list";

describe("Sales chooser", () => {
  const offer = [{ id: "f1", label: "Stand drawing", name: "d.pdf", sizeBytes: 2048, purpose: "other" }];
  it("starts with nothing chosen, and the button stays off until the audience is confirmed for that file", async () => {
    render(<HandoverInputsChooser opportunityId="o" handoverId="h" offerable={offer} chosen={[]} receivers="Pat (Project Manager)" editable />);
    expect(screen.getByText("No files chosen yet.")).toBeTruthy();
    const btn = screen.getByRole("button", { name: "Share with project" }) as HTMLButtonElement;
    expect(btn.disabled).toBe(true);
    fireEvent.click(screen.getByRole("checkbox"));
    expect(btn.disabled).toBe(false);
    fireEvent.click(btn);
    expect(select).toHaveBeenCalledWith("o", "h", "f1", true, "both", null);
  });
  it("offers only same-language replacements and drops an incompatible selection when the language changes", () => {
    const chosen = [{ id: "i-en", fileId: "x1", label: "English drawing", name: "e.pdf", mimeType: "application/pdf", sizeBytes: 1, language: "en", selectedAt: "2027-01-01", receivedAt: null, state: "available", reviewState: null, replaces: null, replacedBy: null }, { id: "i-ar", fileId: "x2", label: "Arabic drawing", name: "a.pdf", mimeType: "application/pdf", sizeBytes: 1, language: "ar", selectedAt: "2027-01-01", receivedAt: null, state: "available", reviewState: null, replaces: null, replacedBy: null }] as never;
    render(<HandoverInputsChooser opportunityId="o" handoverId="h" offerable={offer} chosen={chosen} receivers="Pat" editable />);
    expect(screen.queryByLabelText("Replaced by Stand drawing")).toBeNull();                                  // default language is both: nothing of that language to replace
    fireEvent.change(screen.getByLabelText("Language of Stand drawing"), { target: { value: "en" } });
    const rep = screen.getByLabelText("Replaced by Stand drawing") as HTMLSelectElement;
    expect([...rep.options].map((o) => o.textContent)).toEqual(["A new file (replaces nothing)", "English drawing"]);
    fireEvent.change(rep, { target: { value: "i-en" } });
    fireEvent.click(screen.getByRole("checkbox")); fireEvent.change(screen.getByLabelText("Language of Stand drawing"), { target: { value: "ar" } });
    expect((screen.getByLabelText("Replaced by Stand drawing") as HTMLSelectElement).value).toBe("");      // the English selection was cleared
    fireEvent.click(screen.getByRole("button", { name: "Share with project" }));
    expect(select).toHaveBeenLastCalledWith("o", "h", "f1", true, "ar", null);
  });
  it("offers no choosing once the handover is submitted, and says why", () => {
    render(<HandoverInputsChooser opportunityId="o" handoverId="h" offerable={offer} chosen={[]} receivers="Pat" editable={false} />);
    expect(screen.queryByRole("button", { name: "Share with project" })).toBeNull();
    expect(screen.getByText(/draft, waiting for clarification, or accepted/)).toBeTruthy();
  });
});

describe("PM list", () => {
  it("shows unavailable and not-received states and offers receipt only when the person may record it", () => {
    const inputs = [
      { id: "1", fileId: "f", label: "Brief", name: "brief.pdf", mimeType: "application/pdf", sizeBytes: 100, selectedAt: "2027-03-01T08:00:00Z", receivedAt: null, state: "available" as const, language: "en" as const, reviewState: "with_handover" as const, replaces: null, replacedBy: null },
      { id: "2", fileId: "g", label: "Old plan", name: "old.pdf", mimeType: "application/pdf", sizeBytes: 100, selectedAt: "2027-03-01T08:00:00Z", receivedAt: null, state: "unavailable" as const, language: "both" as const, reviewState: "with_handover" as const, replaces: null, replacedBy: null },
    ];
    const { rerender } = render(<HandoverInputsList inputs={inputs} canReceive />);
    expect(screen.getAllByRole("button", { name: "Mark received" })).toHaveLength(1);
    expect(screen.getByText("File no longer available")).toBeTruthy();
    rerender(<HandoverInputsList inputs={inputs} canReceive={false} />);
    expect(screen.queryByRole("button", { name: "Mark received" })).toBeNull();
  });
  it("says Sales has chosen nothing rather than showing a blank", () => {
    render(<HandoverInputsList inputs={[]} canReceive />);
    expect(screen.getByText(/has not chosen any files/)).toBeTruthy();
  });
  it("shows language, preserves a replaced file, and offers the review button only to the PM for a later change", () => {
    const base = { mimeType: "application/pdf", sizeBytes: 100, selectedAt: "2027-03-01T08:00:00Z", receivedAt: null, state: "available" as const, name: null };
    const inputs = [
      { ...base, id: "old", fileId: "f1", label: "Drawing v1", language: "en" as const, reviewState: "with_handover" as const, replaces: null, replacedBy: "new" },
      { ...base, id: "new", fileId: "f2", label: "Drawing v2", language: "ar" as const, reviewState: "awaiting_review" as const, replaces: "old", replacedBy: null },
    ];
    const { rerender } = render(<HandoverInputsList inputs={inputs} canReceive={false} canReview />);
    expect(screen.getAllByRole("button", { name: "Review this change" })).toHaveLength(1);
    expect(screen.getByTestId("input-replaced").textContent).toMatch(/kept for reference/);
    expect(screen.getByText("Arabic")).toBeTruthy();
    rerender(<HandoverInputsList inputs={inputs} canReceive={false} />);
    expect(screen.queryByRole("button", { name: "Review this change" })).toBeNull();
  });
});
