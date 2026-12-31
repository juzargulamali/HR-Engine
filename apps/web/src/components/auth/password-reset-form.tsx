"use client";

import { plainMessage } from "@/lib/messages/plain";
import { useEffect, useState, type FormEvent } from "react";
import { getPasswordIssues, PASSWORD_REQUIREMENTS_TEXT } from "@enginious-hr/domain";
import { isUsedOrExpired, readEmailLink } from "@/lib/auth/email-link";
import { createClient } from "@/lib/supabase/client";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Alert } from "@/components/ui/alert";

type Status = "checking" | "ready" | "invalid";
type Reason = "used" | "other-browser" | "unknown";

/**
 * Shared by /set-password (invite completion) and /reset-password
 * (forgot-password completion) — both receive the exact same
 * access_token/refresh_token-in-URL-hash shape from Supabase's default
 * email templates (see the original comment this was extracted from,
 * still accurate): @supabase/ssr's browser client hardcodes flowType:
 * "pkce", so its automatic hash-detection refuses that shape of URL, and
 * setSession() is used directly instead of relying on it.
 */
export function PasswordResetForm({ mode }: { mode: "invite" | "reset" }) {
  const [status, setStatus] = useState<Status>("checking");
  const [reason, setReason] = useState<Reason>("unknown");
  const [password, setPassword] = useState("");
  const [confirmPassword, setConfirmPassword] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [pending, setPending] = useState(false);
  // The password is saved but the account could not be marked Active (see markActive): the person is told and can retry without setting the password again.
  const [userIdToActivate, setUserIdToActivate] = useState<string | null>(null);

  useEffect(() => {
    let cancelled = false;

    async function establishSession() {
      const link = readEmailLink(window.location.hash, window.location.search);

      let ok = false;
      if (link.kind === "tokens") {
        const supabase = createClient();
        const { error: sessionError } = await supabase.auth.setSession({ access_token: link.accessToken, refresh_token: link.refreshToken });
        ok = !sessionError;
      } else if (!cancelled) {
        // Say which of the two it is: a link that was already used or is too old, or one that can only be finished where it was asked for.
        setReason(isUsedOrExpired(link) ? "used" : link.kind === "code" ? "other-browser" : "unknown");
      }

      if (cancelled) return;
      if (ok) {
        // Drop the tokens from the visible URL/history now that they're spent.
        window.history.replaceState(null, "", window.location.pathname);
        setStatus("ready");
      } else {
        setStatus("invalid");
      }
    }

    establishSession();
    return () => {
      cancelled = true;
    };
  }, []);

  async function handleSubmit(event: FormEvent) {
    event.preventDefault();
    setError(null);

    const issues = getPasswordIssues(password);
    if (issues.length > 0) {
      setError(issues[0] ?? "Password doesn't meet the requirements.");
      return;
    }
    if (password !== confirmPassword) {
      setError("Passwords don't match.");
      return;
    }

    setPending(true);
    const supabase = createClient();
    const { data: updateData, error: updateError } = await supabase.auth.updateUser({ password });
    if (updateError) {
      setPending(false);
      setError(plainMessage(updateError.message, "Your password wasn’t changed. Try again."));
      return;
    }

    const userId = updateData.user?.id;
    if (userId && !(await markActive(userId))) {
      setPending(false);
      setUserIdToActivate(userId);
      return;
    }

    await finish();
  }

  /**
   * Marks the account Active once the first password exists. The database allows exactly this one change to one's own row
   * (profiles_self_activate: invited to active) and it matches nothing for an account that is already Active, which is the normal case
   * for a password reset. So the write is read back: a write that failed, or that matched nothing for someone still Invited, is retried,
   * and only then reported. Ignoring the result left a person who could sign in shown as Invited to the administrator.
   */
  async function markActive(userId: string): Promise<boolean> {
    const supabase = createClient();
    for (let attempt = 0; attempt < 3; attempt++) {
      if (attempt > 0) await new Promise((resolve) => setTimeout(resolve, 500 * attempt));
      const { error: updateError } = await supabase.from("profiles").update({ account_status: "active" }).eq("id", userId);
      if (updateError) continue;
      const { data } = await supabase.from("profiles").select("account_status").eq("id", userId).maybeSingle();
      if (data && data.account_status !== "invited") return true;
    }
    return false;
  }

  async function finish() {
    const supabase = createClient();

    // "Where supported" — Supabase's signOut(scope: 'others') invalidates
    // every OTHER session for this user server-side, leaving the one that
    // just set the new password signed in. Best-effort: a failure here
    // doesn't block completing the password reset itself.
    await supabase.auth.signOut({ scope: "others" });
    await supabase.rpc("log_security_event", { p_action: "password_changed" });

    // Full navigation, not router.push — proxy.ts's session check runs on
    // the server and only sees cookies once a real request lands there;
    // a client-side route change wouldn't force that round trip.
    // eslint-disable-next-line @next/next/no-location-assign-relative-destination
    window.location.href = "/";
  }

  async function retryActivation() {
    if (!userIdToActivate) return;
    setPending(true);
    if (await markActive(userIdToActivate)) {
      await finish();
      return;
    }
    setPending(false);
  }

  if (status === "checking") {
    return <p className="text-sm text-muted-foreground">Verifying your link…</p>;
  }

  if (status === "invalid") {
    const next = mode === "invite" ? "Ask HR to send you a new invite from People & Access." : "Request a new one from the forgot-password page.";
    return (
      <Alert variant="destructive" data-testid="email-link-invalid" data-reason={reason}>
        {reason === "used"
          ? `This link has already been used or has expired. A link works once, and some email systems open it before you do. ${next}`
          : reason === "other-browser"
            ? `This link cannot be finished here. It was made in a way that only works in the browser that asked for it. ${next}`
            : `This link is invalid or has expired. ${next}`}
      </Alert>
    );
  }

  if (userIdToActivate) {
    return (
      <div className="space-y-4">
        <Alert variant="destructive" role="alert" aria-live="assertive">
          Your password is saved, but we couldn&apos;t finish activating your account. Try again. If it keeps failing you can continue, and your administrator may still see you as invited.
        </Alert>
        <Button type="button" className="w-full" disabled={pending} onClick={retryActivation}>
          {pending ? "Trying…" : "Try again"}
        </Button>
        <Button type="button" variant="outline" className="w-full" disabled={pending} onClick={() => finish()}>
          Continue to the app
        </Button>
      </div>
    );
  }

  return (
    <form onSubmit={handleSubmit} className="space-y-4">
      <div className="space-y-1.5">
        <Label htmlFor="password">New password</Label>
        <Input
          id="password"
          type="password"
          autoComplete="new-password"
          required
          value={password}
          onChange={(e) => setPassword(e.target.value)}
          aria-describedby="password-requirements"
        />
        <p id="password-requirements" className="text-sm text-muted-foreground">
          {PASSWORD_REQUIREMENTS_TEXT}
        </p>
      </div>
      <div className="space-y-1.5">
        <Label htmlFor="confirmPassword">Confirm password</Label>
        <Input
          id="confirmPassword"
          type="password"
          autoComplete="new-password"
          required
          value={confirmPassword}
          onChange={(e) => setConfirmPassword(e.target.value)}
        />
      </div>
      {error ? (
        <Alert variant="destructive" role="alert" aria-live="assertive">
          {error}
        </Alert>
      ) : null}
      <Button type="submit" className="w-full" disabled={pending}>
        {pending ? "Saving…" : mode === "invite" ? "Set password & continue" : "Reset password & continue"}
      </Button>
    </form>
  );
}
