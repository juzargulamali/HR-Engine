"use client";

import { useEffect, useSyncExternalStore } from "react";

/**
 * Notices a SAVE (any non-GET request from this page) that failed because the connection failed, so the app never claims a result it does not know.
 * - Offline when the request starts: the wrapper REFUSES it locally and never calls fetch, so "nothing was sent" is a fact, not a guess. Nothing is held.
 * - Online when it started but no answer came back: UNCERTAIN. The server may have committed it. Further saves on screens that use `useWritesHeld` stay off until the page has
 *   been re-read from the server and the fresh result applied (ConnectionStatus does that), so a retry can never be a blind second copy. Nothing is queued and nothing is re-sent here.
 * Each uncertain loss gets a hold number. Only the check that was started for the CURRENT hold may release it: a late result for an older hold is ignored, so it can never release a
 * newer one. A plain observer otherwise: it rethrows the original error unchanged.
 */
export interface WriteState {
  held: boolean; holdId: number; lastCertain: boolean | null; reconciled: boolean;
  /** Every loss up to this number has been compared with the server. */
  checkedThrough: number;
  /** Losses the person has not finished with, and those a screen is showing itself (with the action it names). */
  open: number[]; claimed: number[];
  /** The last comparison did not complete: the page-wide notice (with Check again) is then the one status. */
  checkFailed: boolean;
}
const EMPTY: WriteState = { held: false, holdId: 0, lastCertain: null, reconciled: false, checkedThrough: 0, open: [], claimed: [], checkFailed: false };
let state: WriteState = EMPTY;
const names = new Map<number, string>();
const listeners = new Set<() => void>();
const set = (next: WriteState) => { state = next; listeners.forEach((l) => l()); };
export const getWriteState = () => state;
export const subscribeWrites = (l: () => void) => { listeners.add(l); return () => { listeners.delete(l); }; };
export function markWriteFailed(certainNotSent: boolean) {
  if (certainNotSent) set({ ...state, lastCertain: true, reconciled: false });
  else set({ ...state, held: true, holdId: state.holdId + 1, open: [...state.open, state.holdId + 1], lastCertain: false, reconciled: false, checkFailed: false });
}
/** Releases the hold the check was started for. Returns false (and changes nothing) if a newer loss has happened since. */
export function markWritesReconciled(forHoldId: number): boolean {
  if (!state.held || forHoldId !== state.holdId) return false;
  set({ ...state, held: false, reconciled: true, checkedThrough: forHoldId, checkFailed: false });
  return true;
}
export function setCheckFailed(failed: boolean) { if (state.checkFailed !== failed) set({ ...state, checkFailed: failed }); }
/** Dismisses the page-wide notice only: a loss a screen is still showing stays with that screen. */
export function dismissWriteNotice() {
  const open = state.open.filter((h) => state.claimed.includes(h) || h > state.checkedThrough);
  set({ ...state, open, lastCertain: state.held ? state.lastCertain : null, reconciled: false });
}
export function resetWriteStateForTests() { names.clear(); set(EMPTY); }

/** The loss the page-wide notice speaks for: the newest one no screen is showing. Undefined when screens have them all. */
export const unclaimedLoss = (s: WriteState) => [...s.open].reverse().find((h) => !s.claimed.includes(h));
export const lossName = (hold: number | undefined) => (hold === undefined ? undefined : names.get(hold));

/** A screen takes over the status of its own loss. Leaving the screen gives it back, unless it has already been checked. */
export function claimLoss(hold: number): () => void {
  set({ ...state, claimed: [...state.claimed, hold] });
  return () => set({ ...state, claimed: state.claimed.filter((h) => h !== hold), open: hold <= state.checkedThrough ? state.open.filter((h) => h !== hold) : state.open });
}

/** One save of this screen that threw. `before` is getWriteState().holdId from just before it was sent. */
export interface LostSave { what: string; hold: number | null; sent: boolean }
export function lostSave(what: string, before: number): LostSave {
  const hold = state.holdId > before ? state.holdId : null;
  if (hold !== null) names.set(hold, what);
  return { what, hold, sent: !(hold === null && state.lastCertain) };
}

/** "checking" until the page has been compared; "elsewhere" while the page-wide notice is the status (offline, or the check failed). */
export type LostPhase = "checking" | "checked" | "elsewhere" | "not-sent" | "unknown";
export function lostPhase(save: LostSave, s: WriteState, online: boolean): LostPhase {
  if (!save.sent) return "not-sent";
  if (save.hold === null) return "unknown";
  if (save.hold <= s.checkedThrough) return "checked";
  return !online || s.checkFailed ? "elsewhere" : "checking";
}

const capital = (t: string) => t.charAt(0).toUpperCase() + t.slice(1);
/** The default words for a lost save. Screens that can tell what happened from the re-read page say that instead. */
export function lostText(what: string, phase: LostPhase, online: boolean): string | null {
  if (phase === "checking") return `We’re checking whether ${what} was saved. Please wait.`;
  if (phase === "checked") return `We couldn’t confirm ${what}. This page now shows what is saved, so check it before trying again.`;
  if (phase === "unknown") return `We couldn’t confirm ${what}. Reload and check before trying again.`;
  if (phase === "not-sent") return online ? `${capital(what)} wasn’t sent because you were offline. Try again.` : `You’re offline, so ${what} wasn’t sent. Reconnect, then try again.`;
  return null;
}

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

const subscribeOnline = (notify: () => void) => {
  window.addEventListener("online", notify);
  window.addEventListener("offline", notify);
  return () => { window.removeEventListener("online", notify); window.removeEventListener("offline", notify); };
};

/**
 * The status of this screen's own lost save, kept in step with the check. While `claim` is true the screen is where it is said, so the page-wide
 * notice stays quiet about it.
 */
export function useLostSave(save: LostSave | null, claim: boolean | ((phase: LostPhase) => boolean) = true): { phase: LostPhase; text: string | null } | null {
  const s = useSyncExternalStore(subscribeWrites, getWriteState, getWriteState);
  const online = useSyncExternalStore(subscribeOnline, () => navigator.onLine, () => true);
  const phase = save ? lostPhase(save, s, online) : null;
  const claiming = !!phase && (typeof claim === "function" ? claim(phase) : claim);
  const hold = save?.hold ?? null;
  useEffect(() => (hold !== null && claiming ? claimLoss(hold) : undefined), [hold, claiming]);
  return save && phase ? { phase, text: lostText(save.what, phase, online) } : null;
}
