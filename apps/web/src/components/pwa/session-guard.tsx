"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { useRouter } from "next/navigation";

/** A page left in the background for at least this long is covered until the server has confirmed the session again. Shorter absences check quietly. */
export const LONG_ABSENCE_MS = 60_000;
/** After this long away, a confirmed session also re-reads the page, so a screen the person lost access to meanwhile shows its own refusal. */
export const REFRESH_AFTER_MS = 5 * 60_000;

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

/**
 * Resume check for the signed-in shell. When a page comes back (restored from the back/forward cache, or the tab or app returns after a while) the server is asked once whether this
 * browser is still signed in as the person the page was drawn for. Until it answers, a restored or long-suspended page is COVERED (the content stays in place, only hidden), so a
 * previous person's data is never shown after a sign-out, expiry, deactivation or account switch. A different or ended session leaves the page for sign-in or the current account.
 * A temporary problem or no connection keeps it covered with an honest message (not "no access") and the check repeats when the connection returns or the person presses Try again.
 * No timer, no polling: only these events. A confirmed valid session is never reloaded; a long absence or restore re-reads the page's data (router.refresh keeps typed text).
 * This does not decide what a person may see: every screen and every action still checks access on the server.
 */
export function SessionGuard({ userId, onLeave = (url: string) => window.location.replace(url) }: { userId: string; onLeave?: (url: string) => void }) {
  const router = useRouter();
  const [status, setStatus] = useState<Status>("ok");
  const hiddenAt = useRef<number | null>(null);
  const seq = useRef(0);
  const pending = useRef<{ cover: boolean; refresh: boolean } | null>(null);

  const check = useCallback(async (cover: boolean, refresh: boolean) => {
    const mine = ++seq.current;
    pending.current = { cover, refresh };
    if (cover) setStatus((s) => (s === "ok" ? "checking" : s));
    if (typeof navigator !== "undefined" && navigator.onLine === false) { if (cover) setStatus("offline"); return; }
    const answer = await askSession(userId);
    if (mine !== seq.current) return; // a newer check took over
    if (answer.kind === "same") { pending.current = null; setStatus("ok"); if (refresh) router.refresh(); return; }
    if (answer.kind === "ended") { setStatus("ended"); onLeave(`/login?next=${encodeURIComponent(window.location.pathname + window.location.search)}`); return; }
    if (answer.kind === "other") { setStatus("changed"); onLeave("/"); return; }
    if (cover) setStatus("unavailable");
  }, [userId, router, onLeave]);

  useEffect(() => {
    const onShow = (e: Event) => { if ((e as PageTransitionEvent).persisted) void check(true, true); };
    const onVisibility = () => {
      if (document.visibilityState === "hidden") { hiddenAt.current = Date.now(); return; }
      const away = hiddenAt.current === null ? Infinity : Date.now() - hiddenAt.current; // no recorded absence: treat as long
      hiddenAt.current = null;
      void check(away >= LONG_ABSENCE_MS, away >= REFRESH_AFTER_MS);
    };
    const onOnline = () => { if (pending.current) void check(pending.current.cover, pending.current.refresh); };
    window.addEventListener("pageshow", onShow);
    document.addEventListener("visibilitychange", onVisibility);
    window.addEventListener("online", onOnline);
    return () => { window.removeEventListener("pageshow", onShow); document.removeEventListener("visibilitychange", onVisibility); window.removeEventListener("online", onOnline); };
  }, [check]);

  useEffect(() => {
    const covered = status !== "ok";
    if (covered) document.documentElement.dataset.sessionCover = "1"; else delete document.documentElement.dataset.sessionCover;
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
          <button type="button" autoFocus className="min-h-11 rounded-md border border-border px-4 text-sm" onClick={() => void check(true, pending.current?.refresh ?? false)}>Try again</button>
        ) : null}
      </div>
    </div>,
    document.body,
  );
}
