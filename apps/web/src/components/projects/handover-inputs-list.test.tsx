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
    expect(select).toHaveBeenCalledWith("o", "h", "f1", true);
  });
  it("offers no choosing once the handover is submitted, and says why", () => {
    render(<HandoverInputsChooser opportunityId="o" handoverId="h" offerable={offer} chosen={[]} receivers="Pat" editable={false} />);
    expect(screen.queryByRole("button", { name: "Share with project" })).toBeNull();
    expect(screen.getByText(/draft or waiting for clarification/)).toBeTruthy();
  });
});

describe("PM list", () => {
  it("shows unavailable and not-received states and offers receipt only when the person may record it", () => {
    const inputs = [
      { id: "1", fileId: "f", label: "Brief", name: "brief.pdf", mimeType: "application/pdf", sizeBytes: 100, selectedAt: "2027-03-01T08:00:00Z", receivedAt: null, state: "available" as const },
      { id: "2", fileId: "g", label: "Old plan", name: "old.pdf", mimeType: "application/pdf", sizeBytes: 100, selectedAt: "2027-03-01T08:00:00Z", receivedAt: null, state: "unavailable" as const },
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
});
