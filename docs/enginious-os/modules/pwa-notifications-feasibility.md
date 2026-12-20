# PWA notifications: feasibility and local simulation (Stage 6A)

## Purpose and status
* **Local simulation only. This is NOT Web Push delivery and is not available to staff.** Nothing is sent, no browser permission is requested, no keys exist, no network is used.
* Code: `apps/web/src/lib/notifications-sim/` (`types.ts`, `rules.ts`, `harness.ts`, `harness.test.ts`). It is imported by nothing outside its folder and never references `Notification`, `PushManager`, `serviceWorker`, `fetch` or `process.env`; the test file asserts both.
* The recipient rules are **PROPOSED QA rules** traced to existing code, not approved policy. Facts about the app are encoded as fixtures with the source path in comments in `rules.ts`; server-only code is not imported (only the pure `@enginious-hr/domain` business-time helpers).
* Opening a notice is modelled as `openNotification(session, ref)`: no or invalid session returns `sign_in`; a different account, a deactivated person or lost access returns `denied`; a decided, closed or withdrawn item returns `gone`; otherwise the current data is refetched. Lock-screen text is generic and identical per category (identical for both leave outcomes); no names, reasons, ids, buttons or links; `ref` is an opaque token.
* Verification at this commit: vitest `src/lib/notifications-sim` only. Real devices, real push services and the hosted app: not tested (`Unverified`).

## Per-category table
| # | Category | Recipient (proposed) | Source rule (repo) | Suppress when | Gaps / owner decisions |
|---|---|---|---|---|---|
| 1 | Forgot to clock out | The employee with the open record, only | Open session = clock-in without clock-out: `apps/web/src/lib/attendance/open-session.ts` (`openSessionCue`, `FORGOT_CLOCK_OUT_REASON`). Only an after-the-fact HR close exists (`hr_close_attendance_session`, `lib/actions/attendanceClocking.ts`). | Clock-out exists; rule unresolved; recipient inactive; one reminder per rule occurrence key | **No reminder rule exists in the repo.** Rule is an injected input; default sends nothing. Owner must define when (shift, flexible, overnight, travel, client-site, work mode). Never auto clock-out. |
| 2 | Pending approval | The approver on the active pending step (`approvals.approver_id`), never the requester | `supabase/migrations/20260926000000_phase3_leave_and_approvals.sql` (`approvals`, `decide_leave_approval`: only the assigned approver decides while `decision='pending'`); `lib/approvals/pending.ts` | Step decided, step not the ACTIVE one (a lower-ordered step of the same request is still pending; `approvals.step_order`, next step inserted only after the previous is approved, `decide_leave_approval` ~lines 309-322), request cancelled or not awaiting decision, approver changed, approver inactive. Proved by tests `defect5: ...` (later step gets nothing; earlier decided step gets nothing; after advance the old approver's notice opens as `gone`) | **Queue steps** (`approver_id` null, `queue_roles`, Recovery Leave; `20261106000000_...sql`) have many eligible deciders: no single recipient, sim sends nothing. Whether approvers are ever reassigned in place is `Unverified`. Only leave steps modelled; expenses, timesheets, letters, payroll are not. |
| 3 | Leave approved / rejected | The requester, only after the final decision | `decide_leave_approval` sets `leave_requests.status` to `approved` / `rejected` (same migration, ~lines 302, 367); `cancelled` is not a decision (`20261026000001_cancel_leave_request_resolves_approval.sql`) | Not final (`pending_approval`, `cancelled`); requester inactive | Intermediate step approvals are not "final"; owner to confirm whether the requester wants a notice per step (none proposed). |
| 4 | New task assigned | Current assignee (`proj_tasks.assignee_id`) on a new assignment | `supabase/migrations/20261120000100_proj_core_tables.sql`; in-app text `project_task_assigned` in `lib/projects/notification-text.ts` | Reassigned since; stale assignment event; task closed; unrelated edits; no access to the task's project; inactive. A new assignment is a new event id (`assignmentEventId`), so A -> B -> A notifies three times while a replay of the same event id is suppressed (test `defect2: assignment A -> B -> A ...`); how the real app would mint the event id is `Unverified` | Whether self-assignment should notify is not defined (`Unverified`). Task-collaborator notices not modelled. |
| 5 | Task deadline | Current assignee, task open with a due date | `proj_tasks.due_date` is a plain `date`; `lib/projects/work-attention.ts` (assignee's own list skips `ready_for_review` and blocked tasks); `packages/domain/src/businessTime.ts` | Closed (`done`, `cancelled`, `deferred`); no due date; not in the lead window; already overdue; moved date gets one new key | **Lead time is not defined anywhere** (injected, null = nothing sent). Which time zone applies to a task (company country vs site) is `Unverified`; sim uses the task's country via `resolveCountryTimeZone`. Whether blocked tasks should still remind is an owner decision. Time of day to send: undefined. |
| 6 | Task overdue | Current assignee after the due day ends | `work-attention.ts` (`late = due_date < today`) | Done/cancelled/deferred; not yet past the business day; repeats (one per task, assignee and due date) | Repeat cadence (daily nudge or once) is an owner decision; sim sends once. |
| 7 | Project handover received | The Project Manager named on the handover (`proj_handovers.pm_user_id`) with current project access | `20261120000100_proj_core_tables.sql` (`status`, `pm_user_id`); `lib/projects/handover-process.ts` (`pm_assigned`: PM accepts or clarifies); `notification-text.ts` (`project_handover_assigned`) | Status not `pm_assigned` (withdrawn, accepted, clarification requested); no access; duplicates | "Current project access" for a PM before the project exists is not precisely defined in code (`Unverified`). Resubmission after clarification is not modelled as a new notice. |

## Unresolved rules (owner decisions)
1. Forgot-to-clock-out reminder rule (trigger time per shift or mode, once or repeating, quiet hours).
2. Task deadline lead time and send time of day.
3. Overdue repeat cadence.
4. Whether blocked and ready-for-review tasks should notify.
5. Which time zone governs a date-only task deadline.
6. Queue approvals: who is notified when several people may decide.
7. Self-assignment and leave step-by-step notices.
8. Default opt-in: the sim treats every category as off until the person turns it on, per device.

## What live delivery would require (none of it built)
* **Keys:** a VAPID key pair; the private key as a secret, never in the repo. Not created.
* **Subscriptions:** a table keyed to the signed-in person and device (endpoint, keys, category opt-ins, status). **Needs a database migration, out of scope**; RLS so a person sees only their own.
* **Scheduling:** deadline, overdue and clock-out reminders are time-based. Vercel cron on the free plan is limited (frequency and count: `Unverified`; check `apps/web/vercel.json` and current vendor docs); existing cron routes live under `apps/web/src/app/api/cron/`. The alternative is `pg_cron` in Supabase (availability and limits on the free plan: `Unverified`). Activating any scheduler is an owner decision.
* **Sender:** a server route using Web Push with the VAPID key; must recheck eligibility at send time (as the sim does) and prune expired endpoints.
* **Payload privacy:** generic text and an opaque reference only; no names, reasons, decisions or ids; opening requires sign-in and a fresh authorised read.
* **Unsubscribe:** on logout, deactivation, role or access change, and account change on a shared device (sim: `logout`, owner mismatch, deactivation checks).
* **iOS / iPadOS:** push works only for a site added to the Home Screen and after an explicit user action; version 16.4 or later (`Unverified` vendor claim; no repo source). The sim models both gates.
* **Rate limits and cost:** push-service quotas, Vercel invocation limits and Supabase free-tier row and egress limits are `Unverified`; volume here is low (a small staff, seven categories) but not measured.
* **Service worker:** this stage's PWA work is separate; any push handler would be a later, separately reviewed change.

## Verification gaps
Not run: any real device, browser permission prompt, push service, Vercel or Supabase behaviour. Facts quoted from code were read, not executed, except via the sim's fixtures.

## What the QA round tests now prove (local simulation only)
* **Idempotent registration:** the same device id registered again is one subscription; the latest owner and opt-outs win; a device re-registered by another account is owned by that account only (`ownersOf`), and signing the first account back in without a fresh registration does not revive its old subscription (the replacement is proven by a revert: removing it fails three tests); two different devices of one person each still notify (tests `defect1: ...`).
* **Assignment identity:** replay of one assignment event is suppressed; a genuine later assignment, including back to a previous assignee, notifies; an older event no longer matching the current assignment is suppressed (`defect2`).
* **Per-project grants:** losing access to one project while keeping another suppresses that project's notices at dispatch and returns `denied` on open; the other project is unaffected (`defect3`). The per-project grant model (`World.projectGrants`) is a PROPOSED fixture; how the real app stores per-project grants is `Unverified`.
* **Overdue after reassignment:** the "changed grants" test now uses a genuinely overdue task (due 2026-12-19, clock 2026-12-20) and checks the baseline sends before the reassignment.
* **Active approval step only** (`defect5`): see category 2.

## Verification gaps (addendum)
* Unverified / owner decision, still open: queue steps (no single recipient), whether a later step may be notified in advance, whether approvers are reassigned in place, how assignment event ids are minted, and the per-project grant storage. The active-step rule is derived from `decide_leave_approval` by reading, not by running the database.
* Only the local simulation was run (vitest `src/lib/notifications-sim`); no real device, push service, or hosted database.
