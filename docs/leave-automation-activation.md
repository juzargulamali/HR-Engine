# Leave automation: owner activation, monitoring, disable and recovery

**Audience: the owner.** This guide covers the two scheduled jobs prepared by the "Confirm leave balances and automate future postings" pull request: the monthly Annual Leave accrual (`/api/cron/leave-accrual`) and the daily Recovery Leave expiry (`/api/cron/comp-day-expiry`). It is the one place for the steps, in order, with the gate that must be true before each step.

**Where things stand (four facts, kept apart).** Merged: **no** (draft pull request, number pending; branch `claude/gifted-pasteur-vzfaf0`). Required CI (`lint-typecheck-test`, `rls-policies`) on the exact head: **pending**, see the pull request. Hosted database result for install-order rows 77 to 79: **not run** (no owner-reported state; Claude ran no SQL against any hosted database). Production: **not applicable** (nothing is deployed from this branch; Vercel Production behaviour of both routes is `Unverified`).

**Both jobs are OFF twice over after this change.**

1. **Not registered with the scheduler.** `apps/web/vercel.json` lists only `/api/cron/employment-changes`. Nothing in this pull request adds the other two (`apps/web/vercel.json` is unchanged; `apps/web/src/cronAutomationRoutes.test.ts` asserts neither route is registered).
2. **Database switch, default off.** `automation_job_settings` (rows `leave_accrual` and `comp_day_expiry`, `enabled` false). A run that reaches a route while the switch is off writes nothing and answers `{"status":"disabled", ...}` with the same body a preview would give. An unreadable switch answers 500 and writes nothing. The posting functions also refuse every row while the switch is off, a second guard if the owner switches off between the route's read and its write. Sources: `supabase/migrations/20270123001100_leave_automation_status_and_batches.sql`, `apps/web/src/lib/cron/automationJob.ts`, the two route files.

No deployment, Preview, page load or staff session writes anything automatically. The existing `employment-changes` schedule and the Recovery window processor are untouched; there is no second scheduler for either new job.

Facts about the hosted project (database state, the Vercel plan and its cron limits, whether `CRON_SECRET` is set, cron history) are **owner-reported or `Unverified`**. This guide says "check" where only the owner can.

---

## 1. Install the database changes (rows 77, 78, 79), in order

Gate: rows 69 to 76 and rows 56 and 62 are installed. The owner's brief states rows 69 to 76 were installed by the owner with 58 of 58 checks (owner-reported; Claude did not see it, and the older Map text still says "not applied"). Run `lvauto_00` to confirm; its rows 1 to 5 must say `OK`.

1. `supabase/manual-sql/lvauto_00_preflight_readonly.sql` (read-only). Every `check` row (1 to 5 and 13) must say `OK`. Rows 6 to 12 are counts for you (row 6 shows whether rows 77 to 79 are already installed).
2. Install `20270123000900_leave_balance_confirmation.sql` (row 77), then `20270123001000_recovery_credit_classification.sql` (row 78), then `20270123001100_leave_automation_status_and_batches.sql` (row 79), in that order. Each is additive, idempotent and one transaction. Installing posts no ledger row, changes no balance and schedules nothing.
3. `supabase/manual-sql/lvauto_20_verify_readonly.sql` (read-only). Every `check` row must say `OK` (29 `check` rows by reading the file; rows 7, 8 and 70 are information). Row 7 must show both switches `OFF` and row 8 `0` runs.
4. Deploy the new web build **after** row 79 (the Employees list, the Leave tab and both routes call the new functions).

Stop on any `NOT OK` or query error; do not edit data to force a pass. Re-running a row is safe. Full file list and order: `supabase/manual-sql/lvauto_README.md`; install-order rows: `docs/launch-refinement-install-order.md`.

## 2. HR confirms every employee (in parallel; no code step)

Gate to continue: HR has confirmed every person they want accrued. This does not need to wait for anything above except rows 77 and 78 and the new build.

What HR does, once per person: Employees, open the person, Leave tab, **Confirm leave balances**; type the Annual and Recovery days remaining (blank = not confirmed, 0 = confirmed zero), Preview, give a reason where asked, tick the box, Confirm. A new starter can confirm 0 and 0 in one action. The Employees list shows **Leave balances: Pending / Confirmed / Needs review** with a filter; there is no bulk action. Details: `docs/enginious-os/modules/people-hr.md` section 21 and `docs/enginious-os/staff-guidance/people.md` ("Confirm an employee's leave balances").

Until an employee is confirmed: a person whose own record proves they are a genuine new starter with a clean history is still accrued on the existing safe path; everyone else (an opening balance, an untagged adjustment, an unlinked reversal, or no baseline) is **held** with a reason code and nobody receives a lifetime top-up. A person who would be owed more than 60 days in one posting (a lifetime backlog) is **held** with the reason `amount_exceeds_single_posting` until HR confirms them (the database refuses a single posting above 60 days, `lbc_accrual_one` in row 79).

## 3. Review the aggregate report

`supabase/manual-sql/lvauto_30_report_status_readonly.sql` (read-only, counts per company, no names, no per-person days): eligible people, Annual confirmed, Annual confirmed but needs review (entitlement basis missing), Annual not yet confirmed, Recovery confirmed, Recovery not yet confirmed, Recovery credits awaiting dates, two held-reason counts, the two switches and the recorded runs. **It cannot say how many days a run would credit** (that is computed by the application): do not read a count as an amount. The amounts come from the preview in section 4. Row 4 ("no confirmation yet") includes people whose clean ledger the job still accrues without a confirmation; its label says so.

Gate: you are satisfied with who is confirmed, who needs review and who is still held. For `comp_day_expiry`, HR has dated or deliberately left unclassified every Recovery credit (an undated or unclassified credit never expires; a dated credit that has lapsed is expired by the next run, so classify with care).

## 4. Read each job's preview (read-only)

Preconditions (owner, hosted, `Unverified` by Claude): the web build that sends the evidence fields (hire date, country, FTE signature and policy version for each Annual row; country for each expiry row) is deployed, and `SUPABASE_SERVICE_ROLE_KEY` is present for the cron routes and for the Confirm leave balances action (it issues the one-use entitlement basis); `CRON_SECRET` is set for the Production environment in the Vercel project settings; the new build is deployed. Vercel sends `Authorization: Bearer <CRON_SECRET>` on every cron call; both routes refuse anything else with 401 before any data access (`apps/web/src/lib/cron/auth.ts`, `cronAutomationRoutes.test.ts`). Never paste the secret into a chat, ticket or file.

Call shape (replace `<production-host>`; keep the secret in your shell, not in history or documents):

```
curl -s -H "Authorization: Bearer $CRON_SECRET" "https://<production-host>/api/cron/leave-accrual?mode=preview"
curl -s -H "Authorization: Bearer $CRON_SECRET" "https://<production-host>/api/cron/comp-day-expiry?mode=preview"
```

`?mode=preview` is **always read-only**: it never reads or changes the switch, writes nothing and calls no posting function. It is built by the same planner as a real run (`apps/web/src/lib/cron/annualAccrualPlanner.ts`, `compExpiryPlanner.ts`). For Annual accrual `?mode=preflight` is the same preview (legacy name). **Do not call either route without `?mode=preview` after a switch is on unless you intend the real run.** With the switch off a call without the mode still writes nothing.

How to read the Annual preview: `wouldPost` and `postings[]` are the rows a run would post now (`amountDays` per person; `confirmed: true` means computed only from the entitlement earned after HR's confirmed date; `confirmed: false` is the old safe path for a valid unconfirmed history); `held_for_hr_reconciliation[]` (same as `ambiguousBaselines`) are refused with a reason code (`opening_balance_unconfirmed`, `untagged_adjustment`, `orphan_reversal`, `no_baseline_existing_employee`, `confirmation_needs_review`, `reversal_of_covered_grant`, `amount_exceeds_single_posting`); `blockedEntitlementConfig[]` means the entitlement could not be computed (for example Poland without a complete FTE history); `unconfirmedAccounts` and `unconfirmed[]` list every active account HR has not confirmed yet with what a run does for it; `confirmedAccounts` and `confirmed[]`. Recovery preview: `postings[]` (`partial` means only the remaining part of a credit lapses), `heldForReview[]`, `undatedDaysNeverExpire`. A 500 means it could not load completely (a paged read failed, or country or time-zone data is incomplete): nothing was written; fix and re-run.

**The preview lists employee and company ids.** Keep it private. Expected on the first read: no one confirmed is topped up to a lifetime figure; held people match what you saw in section 3.

Gate: the preview is what you expect for both jobs.

## 5. Switch on one job (owner decision, audited)

Run `supabase/manual-sql/lvauto_70_enable_jobs.sql` after naming the job in the same session, one job at a time:

```
set lvauto.enable = 'leave_accrual';      -- or 'comp_day_expiry'
```

With no setting, or any other value, the file stops and changes nothing (`'both'` is accepted but not advised for the first activation). It changes only `automation_job_settings` (audited, `enabled_by = 'owner_sql'`). It registers nothing and posts nothing.

## 6. Register the schedule (a reviewed change, then deploy)

Vercel reads cron definitions only from `vercel.json` in the project's Root Directory (`apps/web`), and runs them for Production deployments only (Vercel behaviour as understood from the repository's earlier notes; `Unverified` by Claude). Replace `apps/web/vercel.json` with this exact content by a reviewed pull request (the existing entry is kept as is):

```json
{
  "crons": [
    { "path": "/api/cron/employment-changes", "schedule": "45 0 * * *" },
    { "path": "/api/cron/leave-accrual", "schedule": "30 2 1 * *" },
    { "path": "/api/cron/comp-day-expiry", "schedule": "20 1 * * *" }
  ]
}
```

Annual accrual: the 1st of each month at 02:30 UTC (on Hobby, within the 02:00 UTC hour). An anniversary inside a month is credited by the first run after it (one accrual per employee per month, the key is `accrual:<employee>:<type>:<YYYY-MM>`). Recovery expiry: daily at 01:20 UTC. Both paths are already in the proxy's public list (`apps/web/src/proxy.ts`) so the scheduler's session-less call reaches the route; the secret is still required. `apps/web/src/vercel-cron-config.test.ts` is the existing test that pins a fixed minute and hour and fails if a registered job is not reachable without a session; run it on the reviewed change. **That same change must also update `apps/web/src/cronAutomationRoutes.test.ts`**: its test "neither route is registered in apps/web/vercel.json in this build" asserts the opposite and will fail once the entries are added (it pins the off-by-default state of this build, so it is changed deliberately, in the activation pull request, not worked around).

**Check before merging that change (owner, `Unverified` by Claude):** the Vercel plan and its cron limits. The reference for `crons` in `vercel.json` is Vercel's Cron Jobs "Usage and pricing" page (https://vercel.com/docs/cron-jobs/usage-and-pricing). As stated by the owner's brief (the page itself is not reachable from the build environment, so Claude did not read it; re-read it before relying on this): a project may define up to **100 cron jobs across all plans**; on **Hobby** each job may run **once a day or less often** and runs **at some point within the scheduled UTC hour** (not at the exact minute); **Pro and Enterprise** support per-minute schedules. The three entries (`employment-changes` daily, `leave-accrual` monthly, `comp-day-expiry` daily) are within those stated limits on every plan, but on Hobby the times below are approximate to the hour (`02:30` means some time in the 02:00 UTC hour). The owner's actual plan and project settings are not known to Claude (`Unverified`); no subscription is assumed or added, and this change alters neither the plan nor the schedule. The separate **Vercel Schedules** product (`schedules` in `vercel.json`, `@vercel/schedules`) has different limits and syntax and is not used here; do not apply its numbers to `crons`. If the cron limit is reached the alternative is a manual `curl` per month for the Annual route with the switch on, which this guide does not recommend because it depends on someone remembering.

Registering alone posts nothing while the switch is off; switching on alone posts nothing until a real (non-preview) call arrives.

## 7. Monitor the first scheduled run

* **HR sees it in the app**, for their own companies only: the Employees list and each Leave tab show one line per job, for example "Annual Leave accrual: on, last run 2027-02-01 (success)..." or "off. Nothing is posted automatically until the owner switches it on" (`hr_leave_automation_status`, no names, amounts or secrets). A run records `success`, `partial` (some posted, some failed) or `failed` with a short reason (ids stripped) and aggregate counts per company (`posted`, `duplicate`, `stale`, `refused`, `held`, `unconfirmed`). A run made while the switch is off records nothing (the status shows the last real run only).
* **You see it in Vercel function logs** (one line per run, counts only): `[leave-accrual] run <id> completed: posted=.. duplicate=.. stale=.. refused=.. held=.. unconfirmed=.. blocked=..` (or `FAILED`), `[comp-day-expiry] run <id> ...`, and `switch is OFF` lines while disabled. The Annual route also keeps its existing warning that lists held employee and leave-type keys (ids, no names). A failed run answers a non-2xx status so Vercel's cron monitoring shows it.
* **How to read the counts.** `stale` is normal after a concurrent HR change or a late approval (the next run recomputes it; it is not a failure). `duplicate` is a retried run (nothing posted twice). `refused` is a failure to investigate (the reason is stored without ids; the run answers 500). `held` and `unconfirmed` are people waiting for HR.
* **Check after the first run (read-only SQL, aggregate):** `lvauto_20_verify_readonly.sql` again (row 8 now counts the recorded runs; row 62 and the others must stay `OK`) and `lvauto_30_report_status_readonly.sql` (row 11 shows runs by outcome). Compare a handful of postings with the preview you kept (private).

## 8. Disable

1. Run `supabase/manual-sql/lvauto_71_disable_jobs.sql` (kill switch; safe to run any number of times; switches both jobs off; audited). Effect is immediate: the next call writes nothing and answers `status: "disabled"`.
2. To stop the calls entirely, also remove the two entries from `apps/web/vercel.json` by a reviewed change and deploy.

Disabling never undoes, deletes or edits anything already posted. The ledger is append-only.

## 9. Rollback is refused once a job was ever on: forward recovery only

`supabase/manual-sql/lvauto_90_rollback.sql` removes rows 77 to 79 only while **nothing was ever posted**. It **refuses (ABORT, nothing changes)** when any confirmation or classification posted a ledger row, any classification exists, any automation run was recorded, either switch is ON, or either switch **was ever on** (the audit trail has an update that set `enabled = true`; that is the only proof that no scheduled posting happened, because scheduled rows carry no confirmation reference). So once HR has confirmed a person who needed a posting, or a job was ever switched on, rollback stays refused for good.

Forward recovery instead of rollback, in this order:

1. Switch both jobs off (section 8).
2. **A wrong confirmation:** HR opens the person's Leave tab and confirms the right figure again with a reason. The database records a **correction** that supersedes the earlier confirmation and posts only the new signed difference as a new row; the earlier confirmation, its reason and its rows stay. There is no separate "Correct" button: the same Confirm leave balances form does it.
3. **A Recovery credit that must shrink** goes through the existing Recovery credit reduction approval, never a direct edit. Unclassified Recovery days are classified from the same card ("Classify these days"), once per credit.
4. **A wrongly scheduled posting:** the run's rows are ordinary ledger rows; correct them by a new adjustment through the normal HR route. Never delete or edit a posted row and never undo a staff balance.

## 10. What is still manual or open

* Carry-forward of unused Annual Leave and any forfeiture: **no route, job or SQL function posts a carryover or a forfeiture today** (`policy_leave_types.carryover_max_days` and `carryover_expiry_months` are stored but nothing runs on them, `docs/05-automation-rules.md` section 5.1 describes a run that does not exist). Annual balances neither carry nor expire automatically. This pull request does not add one (no new forfeiture, expiry of Annual balances, payroll or settlement change).
* Poland leaver settlement: `apps/web/src/lib/actions/polandTermination.ts` still classifies the ledger without confirmations, so for a confirmed Poland employee the old opening balance and adjustment rows can still make that true-up refuse, and its lifetime grant baseline ignores the confirmed entitlement. Not changed (payroll and settlement are out of scope); owner decision (`05` section D).
* Hosted facts to check yourself, all `Unverified` here: the Vercel plan and its Cron Jobs limits (100 jobs per project; Hobby once a day or less often, within the scheduled UTC hour); `CRON_SECRET` present in Production only; function timeout against headcount (reads are paged 1000 at a time, posting is in chunks of 200 rows per call); that the hosted PostgREST row cap is handled (the paged reads fail closed if it is not); the state of rows 77 to 79 on the hosted database; Production behaviour of both routes; cron history.
* Not verified by Claude: any hosted run, the HTTP and Vercel boundary of the routes (route tests use a stubbed admin client; one real-PostgreSQL test drives the routes' planners and posting against a local database, `packages/rls-tests/test/lv_cron_automation.rls.test.ts`), a real phone.


## 9. Second review pass (PR 131): what changed in the routes and how to read them

* **`mode` is strict.** No `mode` is the authorised posting run; `mode=preview` (and `mode=preflight` on both routes) is read-only. Anything else that is present (`prevew`, `mode=`, `?mode`, `Preview`, a padded or repeated value, and an explicit `mode=run`) answers HTTP 400 before the switch is read, before any data read and before any write; 401 without the secret still comes first. Reason: a typed-wrong preview used to fall through to a real run while the switch was on. If the owner wants an explicit `mode=run` accepted it is a one-line change in `apps/web/src/lib/cron/mode.ts`.
* **Evidence at write time.** Each Annual row carries the hire date, country, FTE signature and policy version the planner used; each expiry row carries the country. A missing field is refused and a mismatch is counted `stale` (reported by reason in `staleReasons`; not a failure, the next run recomputes). The FTE signature is parity-tested against SQL on real PostgreSQL.
* **Policies.** Both policy tables are read in full pages with exact counts and fail closed; the policy in force is chosen per country on that country's local date; a country with no usable policy is listed in `policyGaps` (information, not a failure). A cap of 0 is a real cap.
* **What the employee message says.** The Leave tab shows the database's own `automation_next` text: a saved confirmation is a stored baseline, not an active job; some valid unconfirmed histories can accrue once the owner switches the job on; Recovery is never added by a job. Run-record counts and hosted results stay owner-reported.
* **Rollback guard.** Checked before and after postings on the local rehearsal: allowed before any posting, refused after one (and after any run record or switch-on).
* **Vercel cron limits (correction of the first draft of this section).** `crons` in `vercel.json` follow Vercel's Cron Jobs "Usage and pricing" page (https://vercel.com/docs/cron-jobs/usage-and-pricing): up to 100 jobs per project on every plan; Hobby runs each job once a day or less often, at some point within the scheduled UTC hour; Pro and Enterprise allow per-minute schedules (figures as given in the owner's brief; Claude could not open the page, so they are `Unverified` until the owner re-reads it; the hosted plan and project settings are `Unverified` too). The Vercel **Schedules** product is a different feature with different limits and is not used. The explicit `mode=run` refusal and the 400 on malformed or repeated `mode` values are unchanged. The plan and the schedule are not changed by this pull request.
