"use client";

import { useCallback, useEffect, useRef, useState, useSyncExternalStore } from "react";
import { useRouter } from "next/navigation";
import { listenForInstallPrompt } from "@/lib/pwa/install-prompt";
import { hasReadFailure, readCovers, startFreshRead } from "@/lib/pwa/fresh-read";
import { askSession, type SessionAnswer } from "@/components/pwa/session-guard";
import { dismissWriteNotice, getWriteState, installWriteTracker, lossName, markWritesReconciled, setCheckFailed, subscribeWrites, unclaimedLoss } from "@/lib/pwa/write-tracker";

/** Not more often than this: the version is looked at when the person comes back to the app, never on a timer. */
export const VERSION_CHECK_MIN_GAP_MS = 30 * 60 * 1000;

/**
 * Quiet notices for the installed app (and the browser):
 *  1. Offline: says what is true. Reading what is on the page works; changes cannot be saved. If a save was in progress when the connection dropped, its result is UNCERTAIN: the
 *     server may or may not have recorded it. Nothing is queued and nothing is re-sent by the app.
 *  2. Reconnect after an interrupted save: screens that offer a save stay off until the person's session has been confirmed by the server AND the page has been re-read from the
 *     server with the fresh result applied (`renderToken` changes on every server render). The public build route is NOT used for this: it proves only that the server answers. A
 *     failed or unfinished read keeps saving off and offers Check again; a result that belongs to an older check, or to an older loss than the current one, releases nothing. The
 *     notice stays until the person dismisses it: "check what is recorded before trying again". Never a success message, never an automatic retry.
 *  3. A newer version: when the person returns to the app, ONE small request asks which build the server is running (/api/release-capability, public, no data, no credentials; it is
 *     NOT an access check, see session-guard.tsx). If it differs from the build this page was loaded with, "refresh when you are ready" appears. A page that fails to load a script
 *     from a build that is gone shows the same notice. It never reloads by itself, so nobody loses a form, a scan or a save.
 * No service worker and no app-managed storage are involved.
 */
export function ConnectionStatus({ build, userId = "", readMark = "", checkVersion = defaultCheck, now = () => Date.now(), ask }: { build: string | null; userId?: string; readMark?: string; checkVersion?: () => Promise<string | null>; now?: () => number; ask?: () => Promise<SessionAnswer> }) {
  const router = useRouter();
  const online = useSyncExternalStore(subscribeOnline, () => navigator.onLine, () => true);
  const writes = useSyncExternalStore(subscribeWrites, getWriteState, getWriteState);
  const [stale, setStale] = useState(false);
  const [failed, setFailed] = useState(false); // the last attempt to read the page again from the server did not complete
  const checking = writes.held && online && !failed;
  // A screen that is showing its own lost save is the one status for it; this notice speaks for the others, and whenever the check itself failed.
  const loss = unclaimedLoss(writes);
  const what = lossName(loss) ?? "your last action";
  useEffect(() => { setCheckFailed(writes.held && failed); }, [writes.held, failed]);
  const last = useRef<number>(0);
  const attempt = useRef(0); // identifies the current reconcile attempt; older ones are ignored
  const waiting = useRef<{ id: number; hold: number; read: number } | null>(null); // a page re-read that has been asked for and not yet applied: its number, and the loss it is for
  const deps = useRef({ ask, userId, router }); // read at call time, so the check below does not restart when a caller passes a new function object
  useEffect(() => { deps.current = { ask, userId, router }; });

  useEffect(() => installWriteTracker(), []);
  // The browser offers its install prompt once, early: listen from the moment the signed-in shell loads, not only after the account menu is first opened.
  useEffect(() => listenForInstallPrompt(), []);

  const reconcile = useCallback(async () => {
    const id = ++attempt.current;
    const hold = getWriteState().holdId;
    waiting.current = null;
    setFailed(false);
    const { ask: askNow, userId: who, router: nav } = deps.current;
    const answer = await (askNow ?? (() => askSession(who)))(); // an authenticated read of the person's own records, not the public build route
    if (id !== attempt.current) return; // a newer attempt, a newer loss or a lost connection took over
    if (answer.kind === "same") { waiting.current = { id, hold, read: startFreshRead(() => nav.refresh()) }; return; } // released only when the result of THAT read is applied and its data loaded (effect below)
    if (answer.kind === "ended") { window.location.replace(`/login?next=${encodeURIComponent(window.location.pathname + window.location.search)}`); return; }
    if (answer.kind === "other") { window.location.replace("/"); return; }
    setFailed(true); // could not be read: saving stays off, Check again is offered
  }, []);

  // Compare the page with the server once the connection is back after a save of unknown outcome; again if a newer loss happens meanwhile.
  useEffect(() => {
    if (!writes.held || !online) { attempt.current += 1; waiting.current = null; return undefined; }
    void Promise.resolve().then(reconcile); // started from a microtask: the check sets state as it begins
    return () => { attempt.current += 1; };
  }, [writes.held, writes.holdId, online, reconcile]);

  // The result of the read this check asked for is on screen: only now may saving be offered again, and only for the hold this check was started for. A read asked for earlier (before this
  // check, or for an older loss) carries a smaller number and releases nothing. The layout is drawn before the screen's own data is read, so the release also waits one microtask, until
  // the screens of this render have registered, and a screen that says "could not load" keeps the lock: the outcome is still unknown.
  useEffect(() => {
    const w = waiting.current;
    if (!w || w.id !== attempt.current || !readCovers(readMark, w.read)) return;
    waiting.current = null;
    void Promise.resolve().then(() => {
      if (w.id !== attempt.current) return;
      if (hasReadFailure(readMark)) { setFailed(true); return; }
      markWritesReconciled(w.hold);
    });
  }, [readMark]);

  useEffect(() => {
    if (!build) return undefined; // a build that does not report its revision cannot be compared
    async function onVisible() {
      if (document.visibilityState !== "visible" || !navigator.onLine) return;
      if (last.current && now() - last.current < VERSION_CHECK_MIN_GAP_MS) return;
      last.current = now();
      try {
        const current = await checkVersion();
        if (current && current !== build) setStale(true);
      } catch {
        /* a failed check says nothing: the page keeps working and the next return tries again */
      }
    }
    document.addEventListener("visibilitychange", onVisible);
    return () => document.removeEventListener("visibilitychange", onVisible);
  }, [build, checkVersion, now]);

  // A script from an older build that no longer exists: offer the same safe refresh instead of leaving a broken screen.
  useEffect(() => {
    const onError = (e: ErrorEvent | PromiseRejectionEvent) => {
      const msg = "reason" in e ? String((e.reason as { message?: string; name?: string } | undefined)?.message ?? e.reason ?? "") + String((e.reason as { name?: string } | undefined)?.name ?? "") : e.message;
      if (/ChunkLoadError|Loading chunk|Failed to load chunk|Failed to fetch dynamically imported module/i.test(msg)) setStale(true);
    };
    window.addEventListener("error", onError);
    window.addEventListener("unhandledrejection", onError);
    return () => { window.removeEventListener("error", onError); window.removeEventListener("unhandledrejection", onError); };
  }, []);

  return (
    <>
      {!online ? (
        <div role="status" data-testid="offline-notice" className="fixed inset-x-0 bottom-0 z-50 bg-destructive px-4 py-2 text-center text-sm text-destructive-foreground pb-[max(0.5rem,env(safe-area-inset-bottom))]">
          {writes.held
            ? `You’re offline, so we can’t yet tell whether ${what} was saved. Reconnect and we’ll check. Don’t repeat it yet.`
            : "You’re offline. You can read this page, but changes cannot be saved until you reconnect."}
        </div>
      ) : null}
      {online && writes.held && (failed || loss !== undefined) ? (
        <div role="status" data-testid="reconcile-notice" className="fixed inset-x-0 bottom-0 z-50 flex flex-wrap items-center justify-center gap-3 bg-destructive px-4 py-2 text-center text-sm text-destructive-foreground pb-[max(0.5rem,env(safe-area-inset-bottom))]">
          <span>{checking ? `We’re checking whether ${what} was saved. Please wait.` : `We couldn’t check whether ${what} was saved. Press Check again before repeating it.`}</span>
          <button type="button" className="min-h-9 rounded underline" onClick={() => void reconcile()}>Check again</button>
        </div>
      ) : null}
      {online && !writes.held && writes.reconciled && loss !== undefined ? (
        <div role="status" data-testid="reconciled-notice" className="fixed inset-x-0 bottom-0 z-50 flex flex-wrap items-center justify-center gap-3 bg-primary px-4 py-2 text-center text-sm text-primary-foreground pb-[max(0.5rem,env(safe-area-inset-bottom))]">
          <span>We couldn’t confirm {what}. This page now shows what is saved, so check it before trying again.</span>
          <button type="button" className="min-h-9 rounded underline" onClick={dismissWriteNotice}>Dismiss</button>
        </div>
      ) : null}
      {stale ? (
        <div role="status" data-testid="new-version-notice" className="fixed inset-x-0 top-0 z-50 flex items-center justify-center gap-3 bg-primary px-4 py-2 text-sm text-primary-foreground">
          <span>A new version of Enginious OS is ready.</span>
          <button type="button" className="min-h-9 rounded underline" onClick={() => window.location.reload()}>Refresh when you are ready</button>
        </div>
      ) : null}
      {/* Which build this page is running; the update check compares it with the server's. */}
      <span hidden data-testid="build-marker" data-build={build ?? ""} data-read-mark={readMark} />
    </>
  );
}

function subscribeOnline(notify: () => void) {
  window.addEventListener("online", notify);
  window.addEventListener("offline", notify);
  return () => { window.removeEventListener("online", notify); window.removeEventListener("offline", notify); };
}

async function defaultCheck(): Promise<string | null> {
  const res = await fetch("/api/release-capability", { cache: "no-store", credentials: "omit" });
  if (!res.ok) return null;
  const body = (await res.json()) as { commit?: string | null };
  return body.commit ?? null;
}
