# People & Access: invites, Resend invite and password links

**Scope.** How a person gets from an emailed link to a password: Invite, Resend invite, Send password reset (administrator) and Forgot password (the person). Written 2026-11-12 when the links were fixed. The rest of the Account tab has no per-control reference yet (`docs/people-access-account-controls-verification.md` is an older input).

**Status (2026-11-12).** Branch `claude/invite-recovery-links`, built from `main` at `c6fdc84`. App only: **no migration, no SQL, no change to Supabase Auth settings, no change to who may invite or reset.** Not merged. Nothing was seen signed in by Claude, and Claude has no access to the hosted Auth users or Auth logs: everything said about the hosted project below is `Unverified` unless marked owner-reported.

Sources, read at the branch head:

* U `apps/web/src/lib/actions/users.ts` (`inviteUser`, `resendInvite`)
* A `apps/web/src/lib/actions/account-status.ts` (`adminSendPasswordReset`)
* P `apps/web/src/lib/actions/password.ts` (`requestPasswordReset`)
* EL `apps/web/src/lib/supabase/email-link.ts` (the client that asks for the email)
* L `apps/web/src/lib/auth/email-link.ts` (what a link brought back in the address)
* F `apps/web/src/components/auth/password-reset-form.tsx` (`/set-password`, `/reset-password`)
* LF `apps/web/src/app/login/email-link-forwarder.tsx`
* X `apps/web/src/proxy.ts` (public pages: `/login`, `/set-password`, `/forgot-password`, `/reset-password`)

## 1. The four ways a link is sent

| Control | Who | What is sent | Lands on |
|---|---|---|---|
| **Invite** (People & Access) | System Administrator | Supabase's invite email, asked for with the service key (U `inviteUser`) | `/set-password` |
| **Resend invite** (People & Access) | System Administrator | Supabase's password email (an invite cannot be sent twice) (U `resendInvite`) | `/set-password` |
| **Send password reset** (Account tab) | System Administrator | The same password email (A) | `/reset-password` |
| **Forgot password?** (sign-in page) | Anyone, for their own address | The same password email; the answer is the same whether or not the address has an account (P) | `/reset-password` |

The address the link returns to is `NEXT_PUBLIC_SITE_URL` plus the page. Supabase uses it only if it is on the project's allowed redirect list; otherwise it sends the person to the project's Site URL, which is the home address (`.env.example`).

## 2. The two faults fixed on 2026-11-12

**2.1 "This link is invalid or has expired" on every Resend invite, Send password reset and Forgot password link.** The three password emails were asked for with the signed-in session client. That client always uses the flow in which the link comes back as `?code=...` and can only be completed by the browser that asked for it (the secret half is kept in that browser's cookies). The pages that receive the link read only the session after `#`, and for Resend invite and Send password reset the asking browser is the administrator's, never the recipient's. So the link failed however fresh it was. Shown by test on the request each client sends (`lib/supabase/email-link.test.ts`): the session client sends a code challenge and writes a verifier cookie; the email-link client sends neither. The invite itself was not affected: it is asked for with a different client.

*Fix:* the three emails are asked for with EL, a client that uses the plain flow, keeps no session and writes no cookie. The link then carries the session after `#`, which the pages already read. The public key only: it can ask for an email and nothing else; who may ask is still decided by each action first.

**2.2 A link that opened the sign-in page.** When Supabase falls back to the Site URL (section 1), the link lands on the home address with its session after `#`; the home address needs a sign-in, so the person saw the sign-in page and the link was spent. This is what happens to an invite sent from a deployment whose address is not on the allowed list, such as a Preview. `Unverified` on hosted: the allowed list and the Preview's `NEXT_PUBLIC_SITE_URL` were not seen.

*Fix:* the sign-in page passes such a link on (LF): an invite to `/set-password`, a password reset to `/reset-password`, with the session still in the address. This works when the fallback address is this app. An invite link is still good for one use only.

## 3. What the receiving pages say

| What the address holds | Page says | Source |
|---|---|---|
| The session after `#` | The password form. The session is removed from the address at once | F, L `readEmailLink` |
| An error saying the link is used or too old (`otp_expired`) | "This link has already been used or has expired. A link works once, and some email systems open it before you do." and what to do next | F, L `isUsedOrExpired` |
| `?code=...` (a link sent before the fix) | "This link cannot be finished here. It was made in a way that only works in the browser that asked for it." and what to do next | F |
| Nothing | "This link is invalid or has expired." and what to do next | F |
| On the sign-in page, a used or expired link | "That link has already been used or has expired. A link works once. If you have set a password, sign in below; otherwise press Forgot password to get a new link." | LF |

Setting the password marks the account Active (unchanged; F `markActive`). The employee record, HR roles and module access are not touched by any of these.

## 4. Nothing is logged

The address, the session in it and the email's link are never written to a log, an audit entry or an error message. The audit entries are the existing ones and carry the action and the account only (`invitation_resent`, `password_reset_sent_by_admin`, `password_reset_requested`, `password_changed`). The tests use made-up placeholders.

## 5. Limits and what was not verified

* **Not reproduced against Supabase Auth.** The local stack uses an in-repo stand-in for sign-in, not Supabase Auth, and Claude has no access to the hosted project. The fault in 2.1 is shown on the request the app sends; what Supabase does with it (a `?code=` link) is its documented behaviour, not observed here. A signed-in check with a test account is still needed.
* **Email scanners.** Some mail systems open links before the person does, which spends a one-use link. That would also read as expired, and only the hosted Auth log can show it (a verification recorded before the person clicked). The fix does not change it.
* **A link sent before the fix** still fails; a new one must be sent after deployment.
* **The allowed redirect list and the email templates** are shared Auth settings and were not changed.

## 6. Tests

| File | What it shows |
|---|---|
| `lib/supabase/email-link.test.ts` (2) | The session client asks for a code only the asking browser can exchange and stores the secret in its cookies; the email-link client asks for a plain link and writes no cookie |
| `lib/auth/email-link.test.ts` (6) | Every shape an address can hold; where a stray link belongs |
| `app/login/email-link-forwarder.test.tsx` (4) | An invite and a reset are passed on with the session; a used link is explained and cleared from the address; an ordinary visit does nothing |
| `components/auth/password-reset-form.test.tsx` (4 added) | Working link, used link, older `?code=` link, empty address |
| `lib/actions/users.test.ts`, `lib/actions/password.test.ts` (new, 3), `lib/actions/account-status.test.ts` | The three emails are sent with the email-link client and never with the session client; refusals reach no service |

## 7. HR Batch 1: reactivation after employment has ended or after a rehire (LOCAL ONLY: branch `claude/session-c-hr-batch-1` on `main` `9f080284`; not pushed, no pull request, not merged, required CI not run; row 93 not applied to any hosted database; not deployed; no browser check, `Unverified`)

Nothing about invitations, Resend invite or password links changes. One account rule is added (`supabase/migrations/20270126000500_hr_employment_exit_access_rehire.sql`, `set_account_status(uuid, account_status, text)`, a complete successor that keeps every earlier check: System Administrator only, not one's own account, a reason of at most 500 characters, the last-administrator and deactivation blockers, the advisory lock, the audit row):

* **Reactivate is refused while the person's employment has ended and they have not been rehired.** The Account controls say "This person's employment has ended and they have not been rehired, so the account cannot be reactivated. HR records a rehire on the employee's profile first." (`apps/web/src/components/people-access/account-status-controls.tsx`).
* **After a rehire, reactivate is refused until an access review is recorded.** The controls say the person was rehired and that nothing they held before was restored or removed automatically; the System Administrator reviews the Roles and Module access tabs, types **What you reviewed and decided (required)** and presses **Record access review** (`record_rehire_access_review(uuid, text)`; never for their own account). Then: "The access review for this person's rehire is recorded. The account can be reactivated."
* If the employment check cannot be read the control says "Couldn't check whether this person's employment allows reactivation." and stays available; the database refuses if it must.
* When an exit's access cutoff is applied, the account is deactivated by the database and a sign-in block is placed, by the daily run, by HR's Apply now, or on the person's own next page load, where they see "Your access has ended" (`people-hr.md` section 22.1). An invitation or password link sent to a deactivated account is not changed by this batch (`Unverified`: not re-tested).
* `set_account_status` is no longer executable by PUBLIC or `anon` (it relied on its own checks before); signed-in people only.

Tests: `packages/rls-tests/test/hr_employment_exit.rls.test.ts`, `account_security_controls.rls.test.ts` (one assertion changed: an anonymous caller now gets "permission denied for function set_account_status"), `apps/web/src/components/people-access/account-status-controls.test.tsx`.
