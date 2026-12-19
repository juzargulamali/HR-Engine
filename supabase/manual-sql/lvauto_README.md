# Leave balance confirmation and automation: owner pack (rows 77 to 81)

Everything here is for the **owner** to run in the Supabase SQL editor, in file order. Claude did not run any of it against the hosted database; the rehearsal below was on a disposable local PostgreSQL with fictional data only. Hosted results are owner-reported.

Aggregate only: no file prints a name or a per-person amount. Read-only files are labelled `readonly`.

## What this installs

Five migrations, installed in file-name order. Rows 77 to 79 are the confirmation and the posting batches (installed). Rows 80 and 81 are installed too. Owner-reported (not seen by Claude), and BEFORE #133 merged: rows 77 to 81 installed, `lvauto_20_verify_readonly.sql` 71 OK and 0 failing, both switches OFF, zero recorded runs and switch changes at verification, `lvauto_80` completed (one active operator, one binding ever). That is installation evidence, separate from post-deployment Production verification, which is still `Unverified`. **Rows 80 and 81** finish the automation: the owner binding, the switch change log, the readiness review, the in-app enable and pause, and the hold for people nobody has confirmed. They need only rows 77 to 79 and are independent of any other pending migration:

| Row | Migration | Adds |
|---|---|---|
| 77 | `20270123000900_leave_balance_confirmation.sql` | `leave_balance_confirmations`, `hr_leave_balance_facts`, `hr_confirm_leave_balances`, `hr_preview_recovery_breakdown`, `comp_day_replay_lots`, the `lbc_*` helpers |
| 78 | `20270123001000_recovery_credit_classification.sql` | `recovery_credit_classifications`, `hr_preview_recovery_classification`, `hr_classify_recovery_credit`, `hr_replay_receipt` |
| 79 | `20270123001100_leave_automation_status_and_batches.sql` | `automation_job_settings` (both OFF), `automation_job_runs`, `hr_leave_balance_status`, `hr_leave_automation_status`, the two service-only posting batches |
| 80 | `20270124000100_leave_automation_owner_binding_and_change_log.sql` | `leave_automation_operators` (EMPTY), `lbc_owner_actor` / `lbc_assert_owner` / `leave_automation_is_operator`, `automation_job_changes` (append-only log), `automation_job_settings.state_version`, the triggers that bump the version and log every switch change |
| 81 | `20270124000200_leave_automation_readiness_owner_switch_and_hold.sql` | `lbc_employee_in_scope` (the one scope rule), `leave_automation_readiness`, `owner_leave_automation_state`, `owner_leave_automation_set` (enable only against a server-recorded review, pause always), `automation_job_reviews` + the service-only `leave_automation_record_review`, the two posting batches re-issued with the scope rule (`not_in_scope`), the confirmation hold and the in-flight lock, and `hr_leave_balance_status` / `lbc_facts` re-issued so a reviewed undated Recovery credit is `confirmed` |

**One scope rule and a genuine review.** A person is in scope when they are active, not deleted and their hire date has been reached on their own country's date (`lbc_employee_in_scope`). The review, the readiness and both posting batches (re-read under the employee lock at write time) use it; a row for anyone else is refused as `not_in_scope` (a hold, never a failure), whatever their confirmation state. Leavers, deleted people and not-yet-started people with Recovery days that would expire are counted in the review (people, lots, days) and block enabling. **Enabling needs proof of a real review**: the web server records the review it showed the owner (`leave_automation_record_review`, service role only) and the owner function enables a job only against that unconsumed record (same owner, job, switch version, readiness and effect; 30 minutes, same UTC day). The live-session check cannot be made on a service call, so it is repeated at enable. **Final decision:** at the click the web server recomputes the planner effect and only if it equals the reviewed effect calls the service-only `leave_automation_authorise_review`, which stamps `automation_job_reviews.authorised_at`; `owner_leave_automation_set` enables only a review authorised in the last 2 minutes. A direct call by the operator with an old review (even one whose totals and statuses, and so readiness fingerprint, are unchanged) returns `review_again`. The verifier has one more check (92, the authorise function is service-role only and the owner function uses `authorised_at`) and the rollback drops the new function.

Rows 80 and 81 install no job, change no switch, post no leave and reset nothing: a reinstall keeps every switch, version and log row as they are.

**Prerequisites: rows 69 to 76** (`20270123000100` to `20270123000800`, the #130 set) and rows 56 and 62. The HR work (confirming balances, classifying Recovery credits) can start as soon as rows 77 to 79 are installed AND the new web build is deployed WITH the server-side Supabase service key available to it (HR's Confirm step asks the database, through the service-only `lbc_issue_entitlement_basis`, for a one-use, 15-minute entitlement basis; without the key a confirmation cannot be saved). It does not wait for the jobs. Installing posts NO ledger row, changes NO balance and activates NO scheduler. Row 77 also adds a before-insert trigger on `leave_ledger` (`leave_ledger_employee_lock`) that serialises writers per employee; it posts nothing and changes no existing row.

## Fresh installation: the ONE current sequence (rows 77 to 81)

This is the only sequence to follow on a database that has none of rows 77 to 81. The two older "Order for rows..." sections below are historical (the original staged installs) and are superseded for a fresh installation. The existing hosted installation is already owner-reported complete (installed and verified before #133 merged); do not repeat it.

1. **Confirm the existing prerequisites:** rows 69 to 76 and rows 56 and 62 are installed (see Prerequisites above).
2. **Run `lvauto_00_preflight_readonly.sql`** (read-only): every `check` row `OK`.
3. **Install migration rows 77, 78 and 79**, in file-name order (`20270123000900`, `…1000`, `…1100`). Each is additive and safe to run twice.
4. **Run `lvauto_00b_preflight_rows_80_81_readonly.sql`** (read-only). It must come AFTER step 3, because its first check is that rows 77 to 79 are installed.
5. **Install migration rows 80 and 81**, in file-name order (`20270124000100`, `…0200`).
6. **Run the current combined verifier `lvauto_20_verify_readonly.sql`** (it covers rows 77 to 81; the original row-79-only verifier with 29 checks no longer exists): every `check` row `OK`, both switches `OFF`. The hosted owner report is 71 rows OK, none failing (rows marked `information` are counts, not checks).
7. **Provision the owner once with `lvauto_80_provision_operator.sql`** (the operator provisioning SCRIPT, not the row 80 migration): set `lvauto.operator_email` first in the same session. Afterwards verifier information row 86 (active operators) reads 1.
8. **Confirm the server configuration** for the web build: `CRON_SECRET` and `SUPABASE_SERVICE_ROLE_KEY` exist in the hosting project (never print their values).
9. **Deploy the current web build, after row 81** (not after row 79).
10. **Verify Production and the scheduled registration separately** (owner access): the owner page, both jobs `OFF`, and the three schedules in the hosting project. Database evidence does not stand in for these.
11. **Leave both jobs OFF.** Activation is a separate owner decision, taken in the app (Review, then Enable from a fresh review). HR can start confirming balances as soon as rows 77 and 78 are installed and the build is live.

Do not mix up: **row 80** is a migration (`20270124000100_...`); **`lvauto_80_provision_operator.sql`** is a one-off owner script that adds the first operator; **verifier row 86** is an information row that counts active operators.

## HISTORICAL, superseded for a fresh installation: order used for rows 80 and 81 (one-time owner setup, then everything is in the app)

Kept as evidence of the staged install. For a fresh installation follow the one current sequence above.

1. `lvauto_00b_preflight_rows_80_81_readonly.sql`: every `check` row `OK`.
2. Install rows 80 and 81 (file-name order). Each is additive and safe to run twice.
3. `lvauto_20_verify_readonly.sql`: every `check` row `OK` (both switches still `OFF`).
4. `lvauto_80_provision_operator.sql`: **once**. Type the owner's sign-in email in the same session first (`set lvauto.operator_email = '...';`). It refuses unless that account is active and a System Administrator for all companies. Until it runs nobody can switch anything from the app. It prints a count, never an email.
5. Deploy the web build that carries the Leave automation section (and the cron schedule, which only acts while a job is ON).
6. **From here the owner works only in the app** (Admin > Background processing > Leave automation): Review, Enable, Pause, Resume. HR completing the last person never turns anything on. After the first activation a newly hired person without a confirmation is held for that kind only; confirmed people keep running.
7. `lvauto_71_disable_jobs.sql` is the emergency pause when the app cannot be used (it is logged). `lvauto_70_enable_jobs.sql` is **retired**: it only stops with a message (enabling is done in the app against a review the server recorded). A database owner can still hand-type an `update` on `automation_job_settings`; the database does not try to stop a superuser, but it logs the change as `sql_enable` (verifier row 83).

## HISTORICAL, superseded for a fresh installation: order used for rows 77 to 79 (installed first)

Kept as evidence of the original staged install. Its verifier step used the then row-79-only `lvauto_20` (29 checks) and its deploy step came after row 79; both are superseded by the one current sequence above (combined verifier after row 81, deploy after row 81).


1. `lvauto_00_preflight_readonly.sql`: every `check` row `OK`. Rows marked `information` are counts for you.
2. Install the three migrations in order (rows 77, 78, 79). Each is additive and safe to run twice.
3. `lvauto_20_verify_readonly.sql`: every `check` row `OK` (rows 7, 8 and 70 are information; both switches must read `OFF` now).
4. Deploy the web build (the Leave status page, the confirmation panel and the cron routes call these functions; deploy it after step 3).
5. HR confirms balances in the app. Optional progress at any time: `lvauto_30_report_status_readonly.sql`.
6. **Owner decision, later:** the in-app Enable (rows 80 and 81 above). `lvauto_70_enable_jobs.sql` is retired (it only stops with a message). `lvauto_71_disable_jobs.sql` is the emergency switch-off.
7. `lvauto_90_rollback.sql` exists only for a mistaken install before anything is posted.

## Activation gates (all must be true before step 6)

* Step 3 passed on the hosted database.
* A saved confirmation is a stored baseline, NOT an active job: nothing accrues or expires because HR confirmed. Only the owner's Enable in the app (plus a separately created schedule) makes a job run.
* Every eligible active person has BOTH balances confirmed and nothing is in review (first activation only; the readiness review in the app counts them and says who is left, in numbers). Since row 81 the scheduled run holds EVERY person without a current confirmation of that kind, including a clean ledger and a genuine zero starter; Annual and Recovery are independent. People HR deliberately left undated are not pending: their days are shown as excluded from expiry. `lvauto_30` shows how many are still waiting.
* The web build that sends the four evidence fields per accrual row and the country per expiry row is deployed; older routes are refused by the database as 'does not carry' and post nothing.
* The jobs are decided one by one: `leave_accrual` and `comp_day_expiry` are separate switches. The schedule is in `apps/web/vercel.json` and only acts while its switch is ON.
* For `comp_day_expiry`: HR has dated or accepted every Recovery credit (an undated credit never expires; a dated one that has lapsed is swept on the next run).
* The first scheduled run is watched: the HR status page shows its outcome and counts, and the switch can be turned OFF again immediately.

## Pausing and the in-flight boundary

Pause is always allowed and needs no review, no preview and no history. A posting batch holds a shared lock for its whole transaction and reads the switch only after it has the lock; the owner's change takes the same lock exclusively. A batch that already checked ON finishes (the pause waits for it, seconds at most); the next batch reads OFF and refuses every row. Nothing already posted is ever reversed. A request that is sent twice (a lost response) is answered with its first result and changes nothing, so a retry can never undo a later pause.

## Reports

`lvauto_30_report_status_readonly.sql` gives, per company, counts of eligible, confirmed, needs-review and not-yet-confirmed people, the held reasons, and credits still awaiting dates. **Would-post totals are not available from SQL**: the days a run would credit are computed by the application from the policy engine and the confirmation. Do not read a count as an amount.

## Rollback and forward recovery

`lvauto_90_rollback.sql` drops rows 77 to 81 only while nothing was ever posted and no job was ever switched on (it also drops the entitlement basis table, the ledger lock trigger, the owner binding and the change log). There is no rollback of rows 80 and 81 alone: they re-issue the two posting batches. Once a job has been on, the way back is forward recovery, never a drop. Do NOT run it to "test" the guard: with nothing posted it really drops the tables. The guard is evaluated at run time on every run, so it refuses as soon as the first posting or switch-on has happened; the rehearsal below ran it both before (it succeeded and was reinstalled) and after (it refused, also with the accept flag). It **refuses** (ABORT, nothing changes) when any confirmation or classification posted a ledger row, any classification exists, any automation run was recorded, or a switch is ON or was ever switched on. Confirmations that posted nothing are dropped only after `set lvauto.accept_drop_unposted_confirmations = 'yes';` in the same session.

Once anything is posted, the only route is **forward recovery**: run `lvauto_71_disable_jobs.sql`, then HR opens the person and uses Confirm leave balances again with a reason (the app records it as a correction) (it posts only the signed difference as a new row and keeps the earlier confirmation, its reason and its rows). A Recovery credit that must shrink can be reduced in the application only when it is a single credit that arrived through an attendance-window Recovery credit request (the reduction then arrives as a request in Approvals); an opening-balance or confirmation credit has no reduction screen, so leave the figure and ask the system owner. Never delete or edit a posted row and never undo a staff balance.

## Files

| File | Kind |
|---|---|
| `lvauto_00_preflight_readonly.sql` | read-only (rows 77 to 79) |
| `lvauto_00b_preflight_rows_80_81_readonly.sql` | read-only (rows 80 and 81) |
| `lvauto_20_verify_readonly.sql` | read-only (rows 77 to 81) |
| `lvauto_30_report_status_readonly.sql` | read-only |
| `lvauto_80_provision_operator.sql` | one-time: names the owner (changes one table, audited) |
| `lvauto_70_enable_jobs.sql` | RETIRED: only aborts with a message; changes nothing |
| `lvauto_71_disable_jobs.sql` | emergency: changes the switches (logged, audited) |
| `lvauto_90_rollback.sql` | changes the database (guarded) |

## Rehearsal evidence (local, fictional data, not hosted)

Disposable PostgreSQL built from the repo migrations (rows 1 to 76, then rows 77 to 79 from the closeout branch) WITHOUT the blanket test grants, 16 fictional employees in two companies (14 AE as before, plus two Polish starters hired on 1 January of this year with a constant full-time contract). The script and the sanitised output are kept by the lead (`run-rehearsal.sh`, `10-rehearsal-f-wA.txt`). The install checks and the genuine postings are kept apart:

**Install, re-install, retry (nothing intentional changes):**
* The fingerprint (md5 of every pre-existing ledger row and request, ordered; 18 leave rows, 2 comp rows) was identical before install, after install and after re-install; no row was posted by the install. `lvauto_20_verify_readonly.sql`: 0 `NOT OK` after the clean install and after the re-install.
* Retrying committed requests (same key, same basis, the basis long consumed and the balance moved on) replayed them and posted no new row; the verifier stayed at 0 `NOT OK` after the retries.

**Real postings that exercise check 62 (intentional changes; the pre-existing fingerprint stayed identical, only new rows were added):**
* Joining-date grant of 26: a Polish starter, fresh start, figure 0: posted 26.00 (one `accrual` row of 26). Check 62: `OK`. The verifier of the earlier candidate (`cd8636a7`) said `NOT OK` on exactly this posting because it added the grant to a delta that already includes it.
* 26 plus 2 brought forward: a second starter, fresh start, figure 2: posted 28.00 (an `accrual` of 26 and an `adjustment` of 2). Check 62: `OK`.
* A correction on each (imported balance, a reason): 26 to 24 (-2.00) and 28 to 27 (-1.00), superseding the first confirmation (kept). Check 62 covers current AND superseded rows: `OK`.
* Disposable fixture (a confirmation inserted and the verifier run inside a transaction that is rolled back): a nonzero `posted_delta` of 5 with NO linked posting: `NOT OK`; with a linked posting of 4: `NOT OK`. After the rollbacks the real data: `OK`.
* Rollback was refused after the first posting (5 posted rows); the pre-existing fingerprint is unchanged.
* Read-only `hr_replay_receipt`: same request `replay`, changed figure `conflict`, unused key `null`.
* Not rehearsed here: the hosted database, the Supabase `service_role` (absent locally: the verify check says so and passes), the scheduled routes, real data volumes.

## Rehearsal evidence for rows 80 and 81 (local, fictional data, not hosted)

Disposable PostgreSQL, rows 1 to 76, 16 fictional people in two companies and two countries, rows 77 to 79 installed and four people already confirmed (the state of the hosted database), no blanket test grants. Script and output are kept by the lead (`rehearsal-g-wA/run-rehearsal.sh`, `evidence-g-wA/10-rehearsal-g-wA.txt`, `12-rollback-check.txt`).
* Preservation: the fingerprint of every pre-existing ledger row, request and employee was identical before the install, after the install, after a re-install while a job was ON and after every owner action (only HR's confirmation rows were added). Switches, versions and the change log survived the re-install unchanged.
* Verifier: 0 `NOT OK` after the install, after the owner steps and at the end.
* Owner: before `lvauto_80` nobody could act; the pack refused an unknown email and an account without the role, provisioned once and again (idempotent); an unbound System Administrator stayed refused.
* Readiness: 4 of 16 checked, the enable attempt answered `not_ready`; HR completed the other twelve and nothing turned on; stale review `review_again`, fresh review `enabled`, the double click `replayed`; pause, then the replay of the old enable returned its original answer and the job stayed paused; resume after the pause needed a fresh review; the SQL wrapper refused while an item was in review and enabled only a ready job; the emergency disable paused both and logged.
* Rollback: refused after confirmations posted rows, and (on an empty install) refused after a switch-on by the change-log guard; with nothing posted and nothing switched on it removed rows 77 to 81 and they reinstalled.
* Not rehearsed: the hosted database, the web app, the scheduled routes, real volumes.
