"use client";

import { useSyncExternalStore } from "react";

/**
 * Notices a SAVE (any non-GET request from this page) that failed because the connection failed, so the app never claims a result it does not know.
 * - Offline when the request starts: the wrapper REFUSES it locally and never calls fetch, so "nothing was sent" is a fact, not a guess. Nothing is held.
 * - Online when it started but no answer came back: UNCERTAIN. The server may have committed it. Further saves on screens that use `useWritesHeld` stay off until the page has
 *   been re-read from the server and the fresh result applied (ConnectionStatus does that), so a retry can never be a blind second copy. Nothing is queued and nothing is re-sent here.
 * Each uncertain loss gets a hold number. Only the check that was started for the CURRENT hold may release it: a late result for an older hold is ignored, so it can never release a
 * newer one. A plain observer otherwise: it rethrows the original error unchanged.
 */
export interface WriteState { held: boolean; holdId: number; lastCertain: boolean | null; reconciled: boolean }
let state: WriteState = { held: false, holdId: 0, lastCertain: null, reconciled: false };
const listeners = new Set<() => void>();
const set = (next: WriteState) => { state = next; listeners.forEach((l) => l()); };
export const getWriteState = () => state;
export const subscribeWrites = (l: () => void) => { listeners.add(l); return () => { listeners.delete(l); }; };
export function markWriteFailed(certainNotSent: boolean) {
  if (certainNotSent) set({ ...state, lastCertain: true, reconciled: false });
  else set({ held: true, holdId: state.holdId + 1, lastCertain: false, reconciled: false });
}
/** Releases the hold the check was started for. Returns false (and changes nothing) if a newer loss has happened since. */
export function markWritesReconciled(forHoldId: number): boolean {
  if (!state.held || forHoldId !== state.holdId) return false;
  set({ ...state, held: false, reconciled: true });
  return true;
}
export function dismissWriteNotice() { set({ ...state, lastCertain: state.held ? state.lastCertain : null, reconciled: false }); }
export function resetWriteStateForTests() { set({ held: false, holdId: 0, lastCertain: null, reconciled: false }); }

const SAFE = new Set(["GET", "HEAD", "OPTIONS"]);
export function installWriteTracker(): () => void {
  const original = window.fetch;
  const wrapped: typeof window.fetch = async (input, init) => {
    const method = (init?.method ?? (typeof Request !== "undefined" && input instanceof Request ? input.method : "GET")).toUpperCase();
    const write = !SAFE.has(method);
    if (write && typeof navigator !== "undefined" && navigator.onLine === false) {
      // The browser says there is no connection: do not send it. This is the only case in which "nothing was sent" is claimed.
      markWriteFailed(true);
      throw new TypeError("You are offline: the request was not sent.");
    }
    try {
      return await original.call(window, input, init);
    } catch (e) {
      if (write && !(e instanceof DOMException && e.name === "AbortError")) markWriteFailed(false);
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

/** Words for a save that threw because the connection failed, worded from the CURRENT state: not sent (certain), unknown (held), or checked against the server. */
export function interruptedSaveMessage(what: string): string {
  const cap = `${what.charAt(0).toUpperCase()}${what.slice(1)}`;
  if (state.held) return `The connection dropped while saving. ${cap} may or may not have been recorded. Do not repeat it yet: saving stays off until this page has been re-read from the server.`;
  if (state.reconciled) return `This page has been re-read from the server and now shows what is recorded. Check it before trying again; ${what} may already be there.`;
  if (state.lastCertain) return `You are offline, so nothing was sent and ${what} was not saved. Reconnect, then try again.`;
  return "";
}

/** The inline message of a screen, kept in step with the banner: it changes with the state (held, then checked) instead of freezing at the first wording. */
export function useInterruptedText(what: string | null): string | null {
  const text = useSyncExternalStore(subscribeWrites, () => (what ? interruptedSaveMessage(what) : ""), () => "");
  return text || null;
}
