// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from "vitest";
import { getWriteState, installWriteTracker, interruptedSaveMessage, markWritesReconciled, resetWriteStateForTests } from "./write-tracker";

const realFetch = window.fetch;
afterEach(() => { window.fetch = realFetch; resetWriteStateForTests(); Object.defineProperty(navigator, "onLine", { value: true, configurable: true }); });

describe("write tracker", () => {
  it("a save that loses its answer while online is uncertain and holds further saves until reconciled; the error is passed on unchanged", async () => {
    const boom = new TypeError("Failed to fetch");
    window.fetch = vi.fn().mockRejectedValue(boom);
    const off = installWriteTracker();
    await expect(window.fetch("/x", { method: "POST" })).rejects.toBe(boom);
    expect(getWriteState()).toMatchObject({ held: true, lastCertain: false });
    expect(interruptedSaveMessage("your clock-in")).toMatch(/may or may not have been recorded/);
    expect(interruptedSaveMessage("your clock-in")).not.toMatch(/has been saved|successfully|succeeded/i);
    markWritesReconciled();
    expect(getWriteState()).toMatchObject({ held: false, reconciled: true });
    off();
  });
  it("a save started offline never left the device: certain, nothing held", async () => {
    window.fetch = vi.fn().mockRejectedValue(new TypeError("Failed to fetch"));
    Object.defineProperty(navigator, "onLine", { value: false, configurable: true });
    installWriteTracker();
    await expect(window.fetch("/x", { method: "POST" })).rejects.toBeTruthy();
    expect(getWriteState()).toMatchObject({ held: false, lastCertain: true });
    expect(interruptedSaveMessage("your decision")).toMatch(/nothing was sent/);
  });
  it("reads and cancelled requests are ignored, and nothing is ever re-sent", async () => {
    const f = vi.fn().mockRejectedValueOnce(new TypeError("x")).mockRejectedValueOnce(new DOMException("a", "AbortError"));
    window.fetch = f;
    installWriteTracker();
    await expect(window.fetch("/x")).rejects.toBeTruthy();
    await expect(window.fetch("/x", { method: "POST" })).rejects.toBeTruthy();
    expect(getWriteState().held).toBe(false);
    expect(f).toHaveBeenCalledTimes(2);
  });
});
