/**
 * Tells the other tabs of this browser that the SIGNED-IN SHELL was loaded or the SIGN-IN PAGE was shown, so a tab showing an earlier account's screen finds out at once, not at its next
 * quiet check (components/pwa/session-guard.tsx). The browser's own BroadcastChannel: same origin and same browser profile only, nothing stored, no polling, no request.
 * The message is one of two fixed words and carries nothing else: no user id, no email, no token, no page.
 *   "login-page"   the sign-in page was opened (after Sign out, an expiry, or on the way to another account): receiving tabs are covered at once, then checked
 *   "shell-loaded" a signed-in page was loaded in full (first load, reload, after sign-in): receiving tabs make one silent check
 * Not a trust signal: a tab that receives one still asks the server (GET /api/session) who is signed in; a forged message can only cause that one check.
 */
export type SessionSignal = "login-page" | "shell-loaded";
const NAME = "enginious-os-session";
const KNOWN: readonly string[] = ["login-page", "shell-loaded"];

export function announceSession(signal: SessionSignal): void {
  if (typeof BroadcastChannel === "undefined") return;
  try { const c = new BroadcastChannel(NAME); c.postMessage(signal); c.close(); } catch { /* an unsupported or blocked channel: the quiet check still applies */ }
}

/** Calls `onSignal` for a signal sent by ANOTHER tab (a channel never delivers to its own sender). Returns the function that stops listening. */
export function listenForSession(onSignal: (signal: SessionSignal) => void): () => void {
  if (typeof BroadcastChannel === "undefined") return () => undefined;
  try {
    const c = new BroadcastChannel(NAME);
    c.onmessage = (e: MessageEvent) => { if (typeof e.data === "string" && KNOWN.includes(e.data)) onSignal(e.data as SessionSignal); };
    return () => c.close();
  } catch { return () => undefined; }
}
