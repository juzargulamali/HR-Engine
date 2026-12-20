"use client";

import { useEffect, useRef, useState, useSyncExternalStore } from "react";

/** Not more often than this: the version is looked at when the person comes back to the app, never on a timer. */
export const VERSION_CHECK_MIN_GAP_MS = 30 * 60 * 1000;

/**
 * Two quiet notices for the installed app (and the browser):
 *  1. offline: "You are offline" while the network is down. Nothing is queued or sent later: a save, clock-in, approval or upload needs a connection, and the page says so.
 *  2. a newer version: when the person returns to the app, ONE small request asks which build the server is now running (/api/release-capability, public, no data). If it differs
 *     from the build this page was loaded with, a "new version, refresh when ready" notice appears. It never reloads by itself, so nobody loses a form, a scan or a save.
 * No service worker and no app-managed storage are involved.
 */
export function ConnectionStatus({ build, checkVersion = defaultCheck, now = () => Date.now() }: { build: string | null; checkVersion?: () => Promise<string | null>; now?: () => number }) {
  const online = useSyncExternalStore(subscribeOnline, () => navigator.onLine, () => true);
  const [stale, setStale] = useState(false);
  const last = useRef<number>(0);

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

  return (
    <>
      {!online ? (
        <div role="status" data-testid="offline-notice" className="fixed inset-x-0 bottom-0 z-50 bg-destructive px-4 py-2 text-center text-sm text-destructive-foreground pb-[max(0.5rem,env(safe-area-inset-bottom))]">
          You are offline. Nothing you do now is saved or sent. Reconnect, then check the page before trying again.
        </div>
      ) : null}
      {stale ? (
        <div role="status" data-testid="new-version-notice" className="fixed inset-x-0 top-0 z-50 flex items-center justify-center gap-3 bg-primary px-4 py-2 text-sm text-primary-foreground">
          <span>A new version of Enginious OS is ready.</span>
          <button type="button" className="min-h-9 rounded underline" onClick={() => window.location.reload()}>Refresh when you are ready</button>
        </div>
      ) : null}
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
