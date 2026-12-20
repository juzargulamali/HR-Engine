"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { useRouter } from "next/navigation";
import { readCovers, startFreshRead } from "@/lib/pwa/fresh-read";

type Status = "ok" | "checking" | "refreshing" | "ended" | "changed" | "unavailable" | "offline";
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

/**
 * Resume check for the signed-in shell. The moment the app is left (tab hidden, page put in the back/forward cache) the page is COVERED, and it stays covered through the return until
 * two things are confirmed by the server: (1) this browser is still signed in as the person the page was drawn for (GET /api/session, the ordinary server session), and (2) the
 * screen on display has been READ AGAIN and the result of THAT read applied (router.refresh; each read is numbered and the layout echoes the number it received, see lib/pwa/fresh-read.tsx,
 * so a read asked for before this return, or before a later absence, can never stand in for it). The second step is what catches a person who kept the same id but lost access to the screen meanwhile: the screen then shows its own refusal.
 * Every return is treated the same, however short; the cover is only a visibility rule, so a valid person's typed text and scroll position are untouched and nothing reloads.
 * Rules: one return is handled once (a pageshow and a visibility event together do not double-ask); an answer or a refresh that belongs to an older return, or to a return that was then
 * interrupted by another suspension, is ignored and can never lift the cover; a temporary failure or no connection keeps it covered with its own wording (never "no access") and recovers
 * by Try again or when the connection returns. No timer and no polling. This does not decide what a person may see: every screen and action still checks access on the server.
 */
export function SessionGuard({ userId, readMark = "", onLeave = (url: string) => window.location.replace(url) }: { userId: string; readMark?: string; onLeave?: (url: string) => void }) {
  const router = useRouter();
  const [status, setStatus] = useState<Status>("ok");
  const statusRef = useRef<Status>("ok");
  const suspensions = useRef(0); // counts times the app was left
  const handling = useRef<number | null>(null); // the suspension number whose return is being handled right now
  const run = useRef(0); // identifies the current attempt; older attempts are ignored
  const want = useRef<number | null>(null); // the number of the page read asked for by the CURRENT return; only a result sent after it counts
  const update = useCallback((s: Status) => { statusRef.current = s; setStatus(s); }, []);
  const cover = useCallback(() => { document.documentElement.dataset.sessionCover = "1"; }, []);

  const check = useCallback(async (force = false) => {
    if (!force && handling.current === suspensions.current && statusRef.current !== "ok") return; // this return is already being handled
    handling.current = suspensions.current;
    const mine = ++run.current;
    want.current = null;
    cover();
    update("checking");
    if (typeof navigator !== "undefined" && navigator.onLine === false) { update("offline"); return; }
    const answer = await askSession(userId);
    if (mine !== run.current) return; // a newer attempt, or a new suspension, took over
    if (answer.kind === "same") { update("refreshing"); want.current = startFreshRead(() => router.refresh()); return; }
    if (answer.kind === "ended") { update("ended"); onLeave(`/login?next=${encodeURIComponent(window.location.pathname + window.location.search)}`); return; }
    if (answer.kind === "other") { update("changed"); onLeave("/"); return; }
    update("unavailable");
  }, [userId, router, onLeave, cover, update]);

  // The page has been read again and the fresh result is on screen: only now is it shown.
  useEffect(() => {
    if (statusRef.current === "refreshing" && want.current !== null && readCovers(readMark, want.current)) { handling.current = null; want.current = null; update("ok"); }
  }, [readMark, update]);

  useEffect(() => {
    const leave = () => { suspensions.current += 1; run.current += 1; handling.current = null; want.current = null; cover(); if (statusRef.current === "ok") update("checking"); };
    const onShow = (e: Event) => { if ((e as PageTransitionEvent).persisted) void check(); };
    const onHide = (e: Event) => { if ((e as PageTransitionEvent).persisted) leave(); }; // a page that is going into the back/forward cache; a page that unloads needs no cover
    const onVisibility = () => { if (document.visibilityState === "hidden") leave(); else void check(); };
    const onOnline = () => { if (statusRef.current === "offline" || statusRef.current === "unavailable") void check(true); };
    window.addEventListener("pageshow", onShow);
    window.addEventListener("pagehide", onHide);
    document.addEventListener("visibilitychange", onVisibility);
    window.addEventListener("online", onOnline);
    return () => { window.removeEventListener("pageshow", onShow); window.removeEventListener("pagehide", onHide); document.removeEventListener("visibilitychange", onVisibility); window.removeEventListener("online", onOnline); };
  }, [check, cover, update]);

  useEffect(() => {
    const covered = status !== "ok";
    if (covered) document.documentElement.dataset.sessionCover = "1"; else delete document.documentElement.dataset.sessionCover;
    return () => { delete document.documentElement.dataset.sessionCover; };
  }, [status]);

  if (status === "ok") return null;
  const text: Record<Exclude<Status, "ok">, { title: string; body: string }> = {
    checking: { title: "Checking your session", body: "One moment." },
    refreshing: { title: "Updating this page", body: "Your session is confirmed. Reading this page again so it shows only what you may see." },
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
          <button type="button" autoFocus className="min-h-11 rounded-md border border-border px-4 text-sm" onClick={() => void check(true)}>Try again</button>
        ) : null}
        {status === "checking" || status === "refreshing" ? (
          // Appears after a moment by CSS alone (no timer), for a slow connection: the person can start the check again.
          <button type="button" className="session-cover-late min-h-11 rounded-md border border-border px-4 text-sm" onClick={() => void check(true)}>Try again</button>
        ) : null}
      </div>
    </div>,
    document.body,
  );
}
