// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from "vitest";
import { claimLoss, dismissWriteNotice, getWriteState, installWriteTracker, lostPhase, lostSave, lostText, markWritesReconciled, resetWriteStateForTests, unclaimedLoss } from "./write-tracker";

const realFetch = window.fetch;
afterEach(() => { window.fetch = realFetch; resetWriteStateForTests(); Object.defineProperty(navigator, "onLine", { value: true, configurable: true }); });

describe("write tracker", () => {
  it("a save that loses its answer while online is uncertain and holds further saves until reconciled; the error is passed on unchanged", async () => {
    const boom = new TypeError("Failed to fetch");
    window.fetch = vi.fn().mockRejectedValue(boom);
    const off = installWriteTracker();
    await expect(window.fetch("/x", { method: "POST" })).rejects.toBe(boom);
    expect(getWriteState()).toMatchObject({ held: true, lastCertain: false });
    const save = lostSave("your clock-in", 0);
    expect(lostText("your clock-in", lostPhase(save, getWriteState(), true), true)).toBe("We’re checking whether your clock-in was saved. Please wait.");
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
    const save = lostSave("your decision", getWriteState().holdId);
    expect(save).toMatchObject({ sent: false, hold: null });
    expect(lostText("your decision", lostPhase(save, getWriteState(), false), false)).toMatch(/wasn’t sent. Reconnect/);
    expect(lostText("your decision", lostPhase(save, getWriteState(), true), true)).toBe("Your decision wasn’t sent because you were offline. Try again.");
  });
  it("only the check for the current hold can release it; the message follows the state (checking, then checked)", async () => {
    window.fetch = vi.fn().mockRejectedValue(new TypeError("x"));
    installWriteTracker();
    await expect(window.fetch("/x", { method: "POST" })).rejects.toBeTruthy();
    const first = getWriteState().holdId;
    await expect(window.fetch("/x", { method: "POST" })).rejects.toBeTruthy();
    expect(getWriteState().holdId).toBe(first + 1);
    expect(markWritesReconciled(first)).toBe(false); // an older loss's check
    expect(getWriteState().held).toBe(true);
    const save = lostSave("your decision", first);
    expect(lostPhase(save, getWriteState(), true)).toBe("checking");
    expect(markWritesReconciled(first + 1)).toBe(true);
    expect(lostPhase(save, getWriteState(), true)).toBe("checked");
    expect(lostText("your decision", "checked", true)).toMatch(/couldn’t confirm your decision.*now shows what is saved/);
  });
  it("an unrelated loss or success never dismisses a warning a screen is still showing", async () => {
    window.fetch = vi.fn().mockRejectedValueOnce(new TypeError("x")).mockResolvedValueOnce(new Response("ok")).mockRejectedValueOnce(new TypeError("x")).mockResolvedValue(new Response("ok"));
    installWriteTracker();
    await expect(window.fetch("/clock", { method: "POST" })).rejects.toBeTruthy();
    const first = getWriteState().holdId;
    const release = claimLoss(first);
    markWritesReconciled(first);
    await window.fetch("/other", { method: "POST" }); // an unrelated success
    expect(getWriteState().open).toEqual([first]);
    await expect(window.fetch("/other", { method: "POST" })).rejects.toBeTruthy(); // an unrelated loss
    expect(unclaimedLoss(getWriteState())).toBe(first + 1);
    markWritesReconciled(first + 1);
    dismissWriteNotice(); // dismisses the unrelated one only
    expect(getWriteState().open).toEqual([first]);
    release();
    expect(getWriteState().open).toEqual([]);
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
