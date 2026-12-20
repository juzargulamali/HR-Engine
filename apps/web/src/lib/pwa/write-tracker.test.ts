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
    markWritesReconciled(getWriteState().holdId);
    expect(getWriteState()).toMatchObject({ held: false, reconciled: true });
    off();
  });
  it("a save started while the browser is offline is refused on the device: fetch is never called, so 'nothing was sent' is a fact", async () => {
    const f = vi.fn().mockRejectedValue(new TypeError("Failed to fetch"));
    window.fetch = f;
    Object.defineProperty(navigator, "onLine", { value: false, configurable: true });
    installWriteTracker();
    await expect(window.fetch("/x", { method: "POST" })).rejects.toBeTruthy();
    expect(f).not.toHaveBeenCalled();
    await expect(window.fetch("/y")).rejects.toBeTruthy(); // a read still goes to the network layer
    expect(f).toHaveBeenCalledTimes(1);
    expect(getWriteState()).toMatchObject({ held: false, lastCertain: true });
    expect(interruptedSaveMessage("your decision")).toMatch(/nothing was sent/);
  });
  it("only the check for the current hold can release it; the message follows the state (held, then re-read)", async () => {
    window.fetch = vi.fn().mockRejectedValue(new TypeError("x"));
    installWriteTracker();
    await expect(window.fetch("/x", { method: "POST" })).rejects.toBeTruthy();
    const first = getWriteState().holdId;
    await expect(window.fetch("/x", { method: "POST" })).rejects.toBeTruthy();
    expect(getWriteState().holdId).toBe(first + 1);
    expect(markWritesReconciled(first)).toBe(false); // an older loss's check
    expect(getWriteState().held).toBe(true);
    expect(interruptedSaveMessage("your decision")).toMatch(/saving stays off until this page has been re-read/);
    expect(markWritesReconciled(first + 1)).toBe(true);
    expect(interruptedSaveMessage("your decision")).toMatch(/re-read from the server and now shows what is recorded/);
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
