"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { announceSession, listenForSession } from "@/lib/pwa/session-channel";

type Status = "ok" | "checking" | "ended" | "changed" | "unavailable" | "offline";
export type SessionAnswer = { kind: "same" } | { kind: "other" } | { kind: "ended" } | { kind: "unavailable" };

/** One small authenticated request. A redirect to sign-in (signed out, expired, deactivated) is "ended"; a 5xx or no answer is "unavailable", never a refusal. */
export async function askSession(userId: string, doFetch: typeof fetch = fetch): Promise<SessionAnswer> {
  try {
    const res = await doFetch("/api/session", { cache: "no-store", credentials: "same-origin", redirect: "manual", headers: { accept: "application/json" } });
    if (res.type === "opaqueredirect" || res.status === 401 || res.status === 403) return { kind: "ended" };
    if (!res.ok) return { kind: "unavailable" };
    const body = (await res.json()) as { userId?: string };
    if (!body.userId) return { kind: "unavailable" };
    return body.userId === userId ? { kind: "same" } : { kind: "other" };
  } catch {
    return { kind: "unavailable" };
  }
}

/** Least time between two silent checks on ordinary returns. A comparison of timestamps, not a timer: quick tab and window switches ask nothing at all. */
export const QUIET_CHECK_GAP_MS = 60_000;

/**
 * Session check for the signed-in shell (owner decision of the post-release usability review: ordinary returns must be seamless).
 *
 * Ordinary return (tab or window switch, brief backgrounding of the app): NOTHING is shown, hidden, refreshed or reloaded. The page, typed text, scroll position, open dialogs and
 * selected tabs stay exactly as they were. At most one silent GET /api/session is made, and only if the last one was more than QUIET_CHECK_GAP_MS ago (one at a time; no timer, no polling).
 * If it says the session ended or a different account is now signed in, the person is taken to sign-in / the current account, as before. A temporary failure or no connection says nothing at all.
 * Information already on screen may therefore stay visible for a while after access is revoked (accepted by the owner); every server read and action still checks access on the server.
 *
 * Explicit sign-out or account change in ANOTHER tab (lib/pwa/session-channel.ts): the tab that opens the sign-in page tells the others (one fixed word, no data); they are covered at once and confirm
 * with the server, so an earlier account's screen and unfinished forms cannot be used under a replacement account within the quiet interval. A tab that loads a signed-in page tells the others, which make one silent check.
 * This happens only when a page is loaded in full or the sign-in page is shown, never on an ordinary return, so ordinary switching stays seamless.
 *
 * Page restored from the back/forward cache (Back after a sign-out or an account change, `pageshow` with `persisted`): the page is COVERED the moment it is put away and stays covered until the
 * server confirms this browser is still signed in as the person the page was drawn for, so a previous person's screen is never shown. That is the only case that covers the page.
 * One return is handled once; an answer that belongs to an older attempt is ignored. This does not decide what a person may see: every screen and action still checks access on the server.
 */
export function SessionGuard({ userId, onLeave = (url: string) => window.location.replace(url) }: { userId: string; onLeave?: (url: string) => void }) {
  const [status, setStatus] = useState<Status>("ok");
  const statusRef = useRef<Status>("ok");
  const run = useRef(0); // identifies the current attempt; older attempts are ignored
  const quiet = useRef({ at: 0, busy: false }); // the last silent check, and whether one is under way
  const signals = useRef(0); // "a signed-in page was loaded in another tab" signals heard so far; a check that finishes after a newer signal arrived is followed by ONE more check
  const leave = useRef(onLeave); // the latest onLeave, so the callbacks below (and the listeners) keep their identity across renders
  useEffect(() => { leave.current = onLeave; }, [onLeave]);
  const update = useCallback((s: Status) => { statusRef.current = s; setStatus(s); }, []);
  const cover = useCallback(() => { document.documentElement.dataset.sessionCover = "1"; }, []);
  const leaveFor = useCallback((answer: SessionAnswer) => {
    if (answer.kind === "ended") leave.current(`/login?next=${encodeURIComponent(window.location.pathname + window.location.search)}`);
    else if (answer.kind === "other") leave.current("/");
  }, []);

  // One silent check, one at a time. A "shell-loaded" signal that arrives while it is running is not lost: when the answer comes in (whatever it was) it is dropped and exactly one fresh check decides.
  const silentCheck = useCallback(async () => {
    const q = quiet.current;
    q.busy = true; q.at = Date.now();
    try {
      for (;;) {
        const seen = signals.current;
        const answer = await askSession(userId);
        if (signals.current !== seen) continue; // a newer signal arrived while this one was out: whatever it said (same, ended, another account, unavailable) it describes an earlier moment, so it is dropped and ONE fresh check decides
        leaveFor(answer);
        break; // an answer that is current is acted on once; an unavailable one is not retried (no loop on a network failure)
      }
    } finally { q.busy = false; }
  }, [userId, leaveFor]);

  // Ordinary return: silent, throttled, never visible.
  const quietCheck = useCallback(async () => {
    const q = quiet.current;
    if (q.busy || statusRef.current !== "ok" || Date.now() - q.at < QUIET_CHECK_GAP_MS) return;
    await silentCheck();
  }, [silentCheck]);

  // Another tab loaded a signed-in page (not throttled): the signal is always counted; if a check is already running or a covered confirmation is pending, THAT check follows up once (see
  // silentCheck and confirmRestored); otherwise one silent check starts now. Acts only on "ended" or "another account".
  const signalCheck = useCallback(async () => {
    signals.current += 1;
    if (quiet.current.busy || statusRef.current !== "ok") return;
    await silentCheck();
  }, [silentCheck]);

  // Page restored from the back/forward cache, or another tab opened the sign-in page: covered until confirmed. The cover stays until a confirmation that was ASKED AFTER the newest signal says "same".
  const confirmRestored = useCallback(async () => {
    const mine = ++run.current;
    cover();
    update("checking");
    if (typeof navigator !== "undefined" && navigator.onLine === false) { update("offline"); return; }
    let answer: SessionAnswer;
    for (;;) {
      const seen = signals.current;
      answer = await askSession(userId);
      if (mine !== run.current) return;
      if (signals.current === seen) break; // current: act on it, whatever it is
      // a newer account-change signal arrived while this one was out: this answer (same, ended, another account or unavailable) describes an earlier moment and is dropped; the cover stays and ONE fresh check decides
    }
    quiet.current.at = Date.now();
    if (answer.kind === "same") { update("ok"); return; }
    if (answer.kind === "ended") { update("ended"); leaveFor(answer); return; }
    if (answer.kind === "other") { update("changed"); leaveFor(answer); return; }
    update("unavailable");
  }, [userId, cover, update, leaveFor]);

  // Told to the other tabs ONCE per mount of the shell (never on a re-render or a status change).
  useEffect(() => { announceSession("shell-loaded"); }, []);

  useEffect(() => {
    const onShow = (e: Event) => { if ((e as PageTransitionEvent).persisted) void confirmRestored(); };
    const onHide = (e: Event) => { if ((e as PageTransitionEvent).persisted) { run.current += 1; cover(); update("checking"); } }; // going into the back/forward cache; a page that unloads needs no cover
    const onVisibility = () => { if (document.visibilityState === "visible") void quietCheck(); };
    const stopListening = listenForSession((signal) => { if (signal === "login-page") void confirmRestored(); else void signalCheck(); });
    const onOnline = () => { if (statusRef.current === "offline" || statusRef.current === "unavailable") void confirmRestored(); };
    window.addEventListener("pageshow", onShow);
    window.addEventListener("pagehide", onHide);
    document.addEventListener("visibilitychange", onVisibility);
    window.addEventListener("online", onOnline);
    return () => { window.removeEventListener("pageshow", onShow); window.removeEventListener("pagehide", onHide); document.removeEventListener("visibilitychange", onVisibility); window.removeEventListener("online", onOnline); stopListening(); };
  }, [confirmRestored, quietCheck, signalCheck, cover, update]);

  useEffect(() => {
    if (status !== "ok") document.documentElement.dataset.sessionCover = "1"; else delete document.documentElement.dataset.sessionCover;
    return () => { delete document.documentElement.dataset.sessionCover; };
  }, [status]);

  if (status === "ok") return null;
  const text: Record<Exclude<Status, "ok">, { title: string; body: string }> = {
    checking: { title: "Checking your session", body: "One moment." },
    ended: { title: "Your session has ended", body: "Taking you to sign in." },
    changed: { title: "A different account is signed in", body: "This page belonged to another account. Opening the current account." },
    unavailable: { title: "We could not confirm your session just now", body: "This is a temporary problem, not a sign-out. The page is hidden until it is confirmed; anything you were typing is kept." },
    offline: { title: "You are offline", body: "Your session cannot be confirmed until you reconnect. The page is hidden until then; anything you were typing is kept." },
  };
  const t = text[status];
  return createPortal(
    <div data-session-cover-ui role="alertdialog" aria-modal="true" aria-labelledby="session-cover-title" data-testid="session-cover" data-state={status} className="fixed inset-0 z-[200] flex items-center justify-center bg-background p-6 text-foreground">
      <div className="max-w-sm space-y-3 text-center">
        <h2 id="session-cover-title" className="text-lg font-semibold">{t.title}</h2>
        <p className="text-sm text-muted-foreground">{t.body}</p>
        {status === "unavailable" || status === "offline" ? (
          <button type="button" autoFocus className="min-h-11 rounded-md border border-border px-4 text-sm" onClick={() => void confirmRestored()}>Try again</button>
        ) : null}
        {status === "checking" ? (
          // Appears after a moment by CSS alone (no timer), for a slow connection: the person can start the check again.
          <button type="button" className="session-cover-late min-h-11 rounded-md border border-border px-4 text-sm" onClick={() => void confirmRestored()}>Try again</button>
        ) : null}
      </div>
    </div>,
    document.body,
  );
}
