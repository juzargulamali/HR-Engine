"use client";

import { useCallback, useSyncExternalStore } from "react";

/**
 * Unsaved form input that must outlive a filter drawing the form again. Held in this tab's memory only: nothing is written to browser storage, and a reload or a
 * closed tab discards it, which is why the browser is asked to warn while any draft is kept. Every key names the signed-in user and the record it belongs to,
 * so a draft is never shown for another account, company, date, person or request. Written only from browser events, never while the server renders.
 */
const drafts = new Map<string, unknown>();
const saving = new Set<string>();
const listeners = new Set<() => void>();
let version = 0;

function warn(e: BeforeUnloadEvent) {
  e.preventDefault();
  e.returnValue = "";
}

function changed() {
  version += 1;
  if (typeof window !== "undefined") {
    if (drafts.size > 0) window.addEventListener("beforeunload", warn);
    else window.removeEventListener("beforeunload", warn);
  }
  listeners.forEach((l) => l());
}

export function readDraft<T>(key: string): T | undefined {
  return drafts.get(key) as T | undefined;
}

/** `undefined` removes the draft. */
export function writeDraft(key: string, value: unknown): void {
  if (value === undefined) drafts.delete(key);
  else drafts.set(key, value);
  changed();
}

/** A save under this key is on its way: a form drawn again for it must not send a second one. */
export function setSaving(key: string, on: boolean): void {
  if (on) saving.add(key);
  else saving.delete(key);
  changed();
}

export const isSaving = (key: string): boolean => saving.has(key);

export function countDrafts(prefix: string, where: (key: string) => boolean): number {
  return [...drafts.keys()].filter((k) => k.startsWith(prefix) && where(k)).length;
}

export function clearDrafts(): void {
  drafts.clear();
  saving.clear();
  changed();
}

/** Draws the caller again whenever any draft or save changes. */
export function useDraftStore(): void {
  const subscribe = useCallback((l: () => void) => {
    listeners.add(l);
    return () => void listeners.delete(l);
  }, []);
  useSyncExternalStore(subscribe, () => version, () => 0);
}
