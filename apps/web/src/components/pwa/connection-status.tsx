"use client";

import { useEffect, useRef, useState, useSyncExternalStore } from "react";
import { useRouter } from "next/navigation";
import { listenForInstallPrompt } from "@/lib/pwa/install-prompt";
import { dismissWriteNotice, getWriteState, installWriteTracker, markWritesReconciled, subscribeWrites } from "@/lib/pwa/write-tracker";

/** Not more often than this: the version is looked at when the person comes back to the app, never on a timer. */
export const VERSION_CHECK_MIN_GAP_MS = 30 * 60 * 1000;

/**
 * Quiet notices for the installed app (and the browser):
 *  1. Offline: says what is true. Reading what is on the page works; changes cannot be saved. If a save was in progress when the connection dropped, its result is UNCERTAIN: the
 *     server may or may not have recorded it. Nothing is queued and nothing is re-sent by the app.
 *  2. Reconnect after an interrupted save: the page is first compared with the server (one probe, then router.refresh), screens that offer a save stay off until then, and a notice
 *     stays until the person dismisses it: "check what is recorded before trying again". Never a success message, never an automatic retry.
 *  3. A newer version: when the person returns to the app, ONE small request asks which build the server is running (/api/release-capability, public, no data, no credentials; it is
 *     NOT an access check, see session-guard.tsx). If it differs from the build this page was loaded with, "refresh when you are ready" appears. A page that fails to load a script
 *     from a build that is gone shows the same notice. It never reloads by itself, so nobody loses a form, a scan or a save.
 * No service worker and no app-managed storage are involved.
 */
export function ConnectionStatus({ build, checkVersion = defaultCheck, now = () => Date.now(), probe = defaultProbe }: { build: string | null; checkVersion?: () => Promise<string | null>; now?: () => number; probe?: () => Promise<boolean> }) {
  const router = useRouter();
  const online = useSyncExternalStore(subscribeOnline, () => navigator.onLine, () => true);
  const writes = useSyncExternalStore(subscribeWrites, getWriteState, getWriteState);
  const [stale, setStale] = useState(false);
  const [unreachable, setUnreachable] = useState(false); // the last comparison with the server got no answer
  const checking = writes.held && online && !unreachable;
  const last = useRef<number>(0);

  useEffect(() => installWriteTracker(), []);
  // The browser offers its install prompt once, early: listen from the moment the signed-in shell loads, not only after the account menu is first opened.
  useEffect(() => listenForInstallPrompt(), []);

  // Compare the page with the server once the connection is back (or the server answers again) after a save of unknown outcome.
  useEffect(() => {
    if (!writes.held || !online) return undefined;
    let live = true;
    void probe().then((reachable) => {
      if (!live) return;
      if (!reachable) { setUnreachable(true); return; } // still no answer: stay held; "Check again" tries once more
      setUnreachable(false);
      router.refresh();
      markWritesReconciled();
    });
    return () => { live = false; };
  }, [writes.held, online, probe, router]);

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
            ? "You are offline and a save was interrupted. It may or may not have been recorded. Do not repeat it yet: when you reconnect, this page will show what was saved."
            : "You are offline. You can read what is on this page, but changes cannot be saved until you reconnect. A save you try now will not go through."}
        </div>
      ) : null}
      {online && writes.held ? (
        <div role="status" data-testid="reconcile-notice" className="fixed inset-x-0 bottom-0 z-50 flex flex-wrap items-center justify-center gap-3 bg-destructive px-4 py-2 text-center text-sm text-destructive-foreground pb-[max(0.5rem,env(safe-area-inset-bottom))]">
          <span>{checking ? "Back online. Checking what was saved…" : "A save was interrupted and the server could not be reached to check it. Saving stays off until it has been checked."}</span>
          {checking ? null : <button type="button" className="min-h-9 rounded underline" onClick={() => { setUnreachable(false); void probe().then((ok) => { if (ok) { router.refresh(); markWritesReconciled(); } else setUnreachable(true); }); }}>Check again</button>}
        </div>
      ) : null}
      {online && !writes.held && writes.reconciled ? (
        <div role="status" data-testid="reconciled-notice" className="fixed inset-x-0 bottom-0 z-50 flex flex-wrap items-center justify-center gap-3 bg-primary px-4 py-2 text-center text-sm text-primary-foreground pb-[max(0.5rem,env(safe-area-inset-bottom))]">
          <span>A save was interrupted while the connection was down. This page now shows what is recorded on the server. Check it before trying again.</span>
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
      <span hidden data-testid="build-marker" data-build={build ?? ""} />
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

/** Can the server be reached at all? (the public build route: no credentials, no data) */
async function defaultProbe(): Promise<boolean> {
  try { const res = await fetch("/api/release-capability", { cache: "no-store", credentials: "omit" }); return res.ok; } catch { return false; }
}
