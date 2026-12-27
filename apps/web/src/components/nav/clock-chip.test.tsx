/**
 * @vitest-environment jsdom
 */
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

const refresh = vi.fn();
vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh, push: vi.fn() }) }));

import { ClockChip } from "./clock-chip";

afterEach(() => { cleanup(); refresh.mockClear(); });
const NOW = "2026-11-03T10:00:00Z";

describe("Header clock badge", () => {
  it("no open session reads 'Not clocked in'", () => {
    render(<ClockChip openSince={null} serverNowIso={NOW} />);
    expect(screen.getByText("Not clocked in")).toBeTruthy();
  });
  it("an open session reads 'Clocked in'", () => {
    render(<ClockChip openSince="2026-11-03T08:30:00Z" serverNowIso={NOW} />);
    expect(screen.getByText(/Clocked in · 1h 30m/)).toBeTruthy();
  });
  it("a failed read says the status is unknown, never 'Not clocked in', and offers a retry", () => {
    render(<ClockChip openSince={null} unknown serverNowIso={NOW} />);
    expect(screen.getByText("Clock status unknown")).toBeTruthy();
    expect(screen.queryByText("Not clocked in")).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: /try loading the clock status again/i }));
    expect(refresh).toHaveBeenCalledTimes(1);
  });
  it("narrow phones get the shorter visible label; the full description stays on the link and the refresh control is kept", () => {
    render(<ClockChip openSince={null} unknown serverNowIso={NOW} />);
    expect(screen.getByText("Status unknown").className).toMatch(/min-\[420px\]:hidden/);
    expect(screen.getByText("Clock status unknown").className).toMatch(/hidden/);
    expect(screen.getByRole("link", { name: "Attendance status could not be loaded. Open the attendance clock to check." })).toBeTruthy();
    expect(screen.getByRole("button", { name: /try loading the clock status again/i })).toBeTruthy();
  });
  it("below 360 px the visible label is short and the full words stay in the accessible name (header fits at 320 px)", () => {
    const { container, rerender } = render(<ClockChip openSince={null} serverNowIso={NOW} />);
    expect(screen.getByTestId("clock-chip-short").textContent).toBe("Not in");
    expect(screen.getByTestId("clock-chip-short").className).toMatch(/max-\[359px\]:inline/);
    expect(screen.getByText("Not clocked in").className).toMatch(/max-\[359px\]:hidden/);
    expect(container.querySelector("a")!.getAttribute("aria-label")).toBe("Attendance: not clocked in. Open the attendance clock.");
    rerender(<ClockChip openSince="2026-11-03T08:30:00Z" serverNowIso={NOW} />);
    expect(screen.getByTestId("clock-chip-short").textContent).toBe("In · 1h 30m");
    expect(container.querySelector("a")!.getAttribute("aria-label")).toMatch(/clocked in for 1 hour/i);
    expect(container.querySelector("a")!.className).toMatch(/pointer-coarse:min-h-\[40px\]/);          // the tap target is not shrunk
  });
});
