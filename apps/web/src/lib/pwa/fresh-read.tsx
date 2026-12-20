"use client";

import { READ_COOKIE } from "@/lib/pwa/read-cookie";
import { createContext, createElement, useContext, useEffect, type ReactNode } from "react";

/**
 * "Was this screen read from the server AFTER the check began?" answered exactly, for the two checks that depend on it (the resume cover in components/pwa/session-guard.tsx and
 * the lock on a save of uncertain outcome in components/pwa/connection-status.tsx).
 *
 * Why it exists: a changed layout value only says that SOME read was applied, not that it was the one asked for. A read asked for earlier (before a second absence, or before a newer
 * lost save) can arrive late and look like the answer to the current check. So every read the app asks for is numbered: the number is written into a short-lived cookie immediately
 * before router.refresh(), the cookie travels with that read (the browser sends it with the request), the signed-in layout echoes the value it received (`readMark`), and a check
 * accepts a result only when the echo is at least the number of its own read. A read sent before the check began carries a smaller number and can never satisfy it.
 * The cookie holds a random per-page id and a counter. It is not an identity, grants nothing, is never read for access, expires after five minutes and is not used anywhere else.
 * Numbers are shared by both checks, so one never overtakes the other. Another tab can overwrite the cookie: that can only make a result look older, which keeps things covered or locked.
 */
let page = "";
let counter = 0;
const pageId = () => (page ||= (typeof crypto !== "undefined" && "randomUUID" in crypto ? crypto.randomUUID() : String(Math.random())).replace(/-/g, "").slice(0, 12));

/** Numbers the read, writes the number where the request will carry it, then asks for the read. Returns the number to wait for. */
export function startFreshRead(refresh: () => void): number {
  counter += 1;
  const n = counter;
  const secure = typeof location !== "undefined" && location.protocol === "https:" ? "; Secure" : "";
  document.cookie = `${READ_COOKIE}=${pageId()}.${n}; Path=/; Max-Age=300; SameSite=Strict${secure}`;
  refresh();
  return n;
}

/** True when `echo` (what the layout received) belongs to a read sent after read number `n` was numbered, by this page. */
export function readCovers(echo: string | null | undefined, n: number): boolean {
  if (!echo) return false;
  const [id, num] = echo.split(".");
  return id === pageId() && Number(num) >= n;
}

const ReadMarkContext = createContext("");
export function ReadMarkProvider({ value, children }: { value: string; children: ReactNode }) {
  return createElement(ReadMarkContext.Provider, { value }, children);
}

// Screens that say "could not load" register while they are on display, under the read mark they were drawn with. A lock on a save is not released by a read whose data failed to load.
const failures = new Map<string, number>();
export const hasReadFailure = (echo: string) => (failures.get(echo) ?? 0) > 0;
export function resetReadFailuresForTests() { failures.clear(); }
/** Rendered by every "could not load" screen (LoadError and the page error screen); shows nothing. */
export function ReadFailureMarker() {
  const echo = useContext(ReadMarkContext);
  useEffect(() => {
    failures.set(echo, (failures.get(echo) ?? 0) + 1);
    return () => { const left = (failures.get(echo) ?? 1) - 1; if (left <= 0) failures.delete(echo); else failures.set(echo, left); };
  }, [echo]);
  return null;
}
