"use client";

import { useSyncExternalStore } from "react";

/**
 * Notices a SAVE (any non-GET request from this page) that failed because the connection failed, so the app never claims a result it does not know.
 * - Offline when the request started: it never left the device. Certain: nothing was saved. Nothing is held.
 * - Online when it started but no answer came back: UNCERTAIN. The server may have committed it. Further saves on screens that use `useWritesHeld` stay off until the page has
 *   been compared with the server (ConnectionStatus does that on reconnect), so a retry can never be a blind second copy. Nothing is queued and nothing is ever re-sent here.
 * A plain observer: it rethrows the original error unchanged.
 */
export interface WriteState { held: boolean; lastCertain: boolean | null; reconciled: boolean }
let state: WriteState = { held: false, lastCertain: null, reconciled: false };
const listeners = new Set<() => void>();
const set = (next: WriteState) => { state = next; listeners.forEach((l) => l()); };
export const getWriteState = () => state;
export const subscribeWrites = (l: () => void) => { listeners.add(l); return () => { listeners.delete(l); }; };
export function markWriteFailed(certainNotSent: boolean) { set({ held: certainNotSent ? state.held : true, lastCertain: certainNotSent, reconciled: false }); }
export function markWritesReconciled() { set({ held: false, lastCertain: state.lastCertain, reconciled: true }); }
export function dismissWriteNotice() { set({ held: false, lastCertain: null, reconciled: false }); }
export function resetWriteStateForTests() { set({ held: false, lastCertain: null, reconciled: false }); }

const SAFE = new Set(["GET", "HEAD", "OPTIONS"]);
export function installWriteTracker(): () => void {
  const original = window.fetch;
  const wrapped: typeof window.fetch = async (input, init) => {
    const method = (init?.method ?? (typeof Request !== "undefined" && input instanceof Request ? input.method : "GET")).toUpperCase();
    const write = !SAFE.has(method);
    const offlineAtStart = write && typeof navigator !== "undefined" && navigator.onLine === false;
    try {
      return await original.call(window, input, init);
    } catch (e) {
      if (write && !(e instanceof DOMException && e.name === "AbortError")) markWriteFailed(offlineAtStart);
      throw e;
    }
  };
  window.fetch = wrapped;
  return () => { if (window.fetch === wrapped) window.fetch = original; };
}

/** True while a save's outcome is unknown and the page has not yet been compared with the server. Screens turn their save buttons off with it. */
export function useWritesHeld(): boolean {
  return useSyncExternalStore(subscribeWrites, () => state.held, () => false);
}

/** Words for a save that threw because the connection failed: what is certain, what is not, and what to do next. */
export function interruptedSaveMessage(what: string): string {
  return state.lastCertain
    ? `You are offline, so nothing was sent and ${what} was not saved. Reconnect, then try again.`
    : `The connection dropped while saving. ${what.charAt(0).toUpperCase()}${what.slice(1)} may or may not have been recorded. Do not repeat it yet: this page will show what was saved once you are back online.`;
}
