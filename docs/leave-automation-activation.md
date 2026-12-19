# Leave automation: one-time setup, then everything in the app

**Audience: the owner.** Two scheduled jobs exist: the monthly **Annual accrual** (`/api/cron/leave-accrual`) and the daily **Recovery expiry** (`/api/cron/comp-day-expiry`). After a one-time installation, enabling, reviewing and pausing happen **inside Enginious OS** at **People & HR > Background processing > Leave automation**. Nothing in this guide needs SQL once setup is done, except the emergency pause.

**Four facts, kept apart.**

| Fact | State |
|---|---|
| Merged | Rows 77 to 79 and the confirmation work: merged (pull request 131, `bb738da3`). Rows 80 and 81, the owner controls and the schedule: merged ([#133](https://github.com/juzargulamali/HR-Engine/pull/133), merge commit `a1508c65b55a352f7b9d6a689f22e3468fd9b286`, approved head `5e004163`). |
| Required CI on the exact head | **#133**: `lint-typecheck-test` and `rls-policies` green on the approved head `5e004163fc130cbcb6f6c413eae84d30eabc0aa9` before the merge (checked on GitHub). Historical, preserved: an earlier push of that branch (`6bd37628`) had failed `lint-typecheck-test` on a panel test timing out; it was fixed before approval. **After the merges (all test-only fixes):** #133 merge `a1508c65`: post-merge `rls-policies` FAILED on Polish date fixtures (Dubai date used for Polish employees). [#135](https://github.com/juzargulamali/HR-Engine/pull/135) merge `fba662c4`: `rls-policies` passed, but post-merge `lint-typecheck-test` FAILED on a Leave panel interaction timing issue (a click on a button still disabled while a transition settled). [#136](https://github.com/juzargulamali/HR-Engine/pull/136) merge `6f0a07d1`: both required checks and Vercel succeeded; `main` is green there (GitHub, independently checked). |
| Hosted database | Owner-reported, not seen by Claude: rows 77 to 79 were installed first (48 verifier checks passed, both switches OFF, zero runs; the report carries no date in this repository). Rows 77 to 81 were later installed and verified (`lvauto_20_verify_readonly.sql` 71 OK, 0 failing, both switches OFF, zero runs, zero switch changes; `lvauto_80` run: one active operator, one binding ever). This installation was reported before the #133 merge, so it is installation evidence, not release evidence. Claude ran no SQL against any hosted database. |
| Production | Deployed from the merge commit through the normal Git integration (deployment reported successful on GitHub). `vercel.json` on `main` registers the three schedules. The owner reported `CRON_SECRET` and the service key present in Production. Whether the schedules appear and fire in the Vercel project, and the owner page in Production, are `Unverified` by Claude (no authenticated access). Both jobs remain OFF; activation is a separate owner decision. |

**Both jobs are OFF by default, including on the first deployment of this change.** The schedule is registered, but a scheduled call while a job is off returns right after the secret check, the mode check and one read of the switch: it reads no employee data, plans nothing, writes no leave and records no run.

## A. One-time setup (owner; about ten minutes)

1. `lvauto_00b_preflight_rows_80_81_readonly.sql`: every `check` row `OK`.
2. Install `20270124000100_leave_automation_owner_binding_and_change_log.sql` (row 80), then `20270124000200_leave_automation_readiness_owner_switch_and_hold.sql` (row 81). Additive, idempotent, safe to run twice, independent of the separate pull request 132 migrations. Installing posts nothing and changes no switch.
3. `lvauto_20_verify_readonly.sql`: every `check` row `OK`, both switches `OFF`.
4. `lvauto_80_provision_operator.sql`, **once**: type the owner's sign-in email in the same session (`set lvauto.operator_email = '...';`). It refuses unless that account is active and a System Administrator for all companies. Until it runs, nobody can switch anything from the app. Nothing else names the owner.
5. In the Vercel project (Production), the two server settings must exist: `CRON_SECRET` (Vercel sends it as a bearer on every scheduled call) and `SUPABASE_SERVICE_ROLE_KEY`. The page tells you if either is missing: **Needs setup** appears in the review and Enable stays unavailable. The same check without opening the app: `node scripts/check-leave-automation-setup.mjs` (prints yes/no only, never a value).
6. Deploy the web build **after** row 81 (an older build would count the database's new "balance not confirmed" hold as a failed run).
7. Schedules (`apps/web/vercel.json`, UTC): Annual accrual `30 2 1 * *` (1st of the month, 02:30), Recovery expiry `20 1 * * *` (daily 01:20), plus the existing `employment-changes` `45 0 * * *`. These are Vercel **Cron Jobs**, not the separate Vercel Schedules product. Per the Cron Jobs "usage and pricing" page (https://vercel.com/docs/cron-jobs/usage-and-pricing; as given in the owner's brief, Claude could not open it): up to 100 per project; Hobby runs once a day or less often, at some point inside the scheduled hour; Pro and Enterprise allow per-minute. Your plan and whether the schedules show in the project's Cron Jobs page after deployment are `Unverified` until you look.
8. Smoke checks while both jobs stay OFF (optional, read-only): a call without the secret returns 401; `?mode=preview` with the secret returns a preview and writes nothing.

That is all of the one-time work. A configured schedule alone does not prove a run succeeded: after enabling, the page shows "awaiting first run" until a run is recorded.

## B. Routine, in the app

**HR** (People & HR > Employees): filter **Balances: Pending / Needs review**, tap the status on a row, confirm both balances once. A new hire shows the same step in setup ("Confirm leave balances"); it never blocks creating the person and can be resumed. Completing the last person does **not** switch anything on.

**Owner** (Background processing > Leave automation), per job, independently:

1. The header says, for example, "6 of 8 checked · 2 left" (dynamic across every company; future hires and inactive people are explained, not counted).
2. **Review** shows what would change today, who is held and why (counts only for the owner), and anything that must be fixed first. For the **first** activation, every eligible active person must have both balances confirmed and no unresolved review item; the posting population (including Recovery history outside the active directory) is checked too, and an unreviewed posting is surfaced and prevented.
3. **Enable** is one deliberate click per job. It works only against a review the server recorded for you moments earlier (bound to you, the job, the current state and readiness, and the planned result; single use, valid 30 minutes on the same day). At the click the server recomputes what the job would do, and only if that equals what you reviewed does it make a short (2-minute) final authorisation the database requires; so an old review cannot switch the job on even if the people and totals look the same (for example a different dated credit is now due). If anything material changed, or the review expired, the page shows the **revised** summary, records it for you and keeps the job off: read it and press Enable (or Resume) once more. If the revised summary cannot be recorded, Enable is replaced by **Review again**. The page never retries or enables by itself. After a failed or dropped request, any earlier Enable is removed and the state is re-read; Pause always stays available.
4. While on: the last result (for example "posted 1 · 0 held", "Partly done", "Result not available" when a record cannot be read, awaiting first run) and **Pause**. After a failed or uncertain request the page re-reads the real state before it says what happened. Pause stops later batches, never reverses anything posted; a batch already past its switch check finishes. **Resume** needs a fresh review.
5. Only people who are active, not deleted and already started are ever posted for; a leaver or future starter with an expiring Recovery credit is shown to you as held (people and days) and blocks enabling until resolved. A hire added **after** activation whom HR has not confirmed is held for the unconfirmed kind only (clear reason; confirmed staff keep running; the other job is unaffected). You do not need to re-enable anything; once HR confirms, the next run includes them with no missed or double credit.

There is no Run now, no raw JSON and no manual sync. Enabling, pausing, reviewing and deploying never post leave themselves; only a scheduled run does.

## C. Emergency and recovery

* **Pause everything without the app:** `lvauto_71_disable_jobs.sql` (logged as `emergency_disable_sql`). To stop the calls entirely, also remove the two schedule entries from `apps/web/vercel.json` by a reviewed change.
* `lvauto_70_enable_jobs.sql` is **retired**: it only stops with a message. Enabling is possible only in the app, after a server-recorded Review.
* `lvauto_30_report_status_readonly.sql`: aggregate counts per company, no names.
* Rollback (`lvauto_90_rollback.sql`) is refused once any confirmation posted, any run was recorded or a job was ever on. Forward recovery: pause, HR confirms the right figure again with a reason (a correction posts only the difference), a wrong Recovery credit goes through the existing reduction approval. Posted rows are never edited or deleted.

## D. What the code proves and what must be observed

* **In code and tests (CI, real PostgreSQL):** owner-only controls (active trusted global System Administrator plus live session, verified in the database at every protected call), readiness, review-before-enable with stale and replayed requests rejected, the per-kind future-hire hold in both planners and both posting functions, cheap disabled calls, strict `mode`, the schedule file, installation not touching existing switches or ledgers.
* **Only observable on the hosted project (owner, `Unverified` here):** the Vercel plan and cron limits, `CRON_SECRET` and the service key present in Production, that the schedules appear and fire, function time against headcount, hosted database state of rows 80 and 81, a real phone.

## E. Still open (unchanged by this work)

* Carry-forward of unused Annual leave: no job posts one; this change adds none.
* Poland leaver settlement (`apps/web/src/lib/actions/polandTermination.ts`) still reads the ledger without confirmations (owner decision, `docs/enginious-os/05-data-tests-and-release-ledger.md` section D).
* For `comp_day_expiry`: an undated Recovery credit never expires; HR can leave a credit deliberately undated (shown as excluded from expiry in the review). A dated credit that has lapsed is expired by the next run once the job is on.
