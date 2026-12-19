# Leave balance confirmation and automation: owner pack (rows 77 to 79)

Everything here is for the **owner** to run in the Supabase SQL editor, in file order. Claude did not run any of it against the hosted database; the rehearsal below was on a disposable local PostgreSQL with fictional data only. Hosted results are owner-reported.

Aggregate only: no file prints a name or a per-person amount. Read-only files are labelled `readonly`.

## What this installs

Three migrations, installed in file-name order (`docs/launch-refinement-install-order.md` rows 77 to 79 are added by the lead's map update):

| Row | Migration | Adds |
|---|---|---|
| 77 | `20270123000900_leave_balance_confirmation.sql` | `leave_balance_confirmations`, `hr_leave_balance_facts`, `hr_confirm_leave_balances`, `comp_day_replay_lots`, the `lbc_*` helpers |
| 78 | `20270123001000_recovery_credit_classification.sql` | `recovery_credit_classifications`, `hr_preview_recovery_classification`, `hr_classify_recovery_credit` |
| 79 | `20270123001100_leave_automation_status_and_batches.sql` | `automation_job_settings` (both OFF), `automation_job_runs`, `hr_leave_balance_status`, `hr_leave_automation_status`, the two service-only posting batches |

**Prerequisites: rows 69 to 76** (`20270123000100` to `20270123000800`, the #130 set) and rows 56 and 62. The HR work (confirming balances, classifying Recovery credits) can start as soon as rows 77 to 79 are installed AND the new web build is deployed WITH the server-side Supabase service key available to it (HR's Confirm step asks the database, through the service-only `lbc_issue_entitlement_basis`, for a one-use, 15-minute entitlement basis; without the key a confirmation cannot be saved). It does not wait for the jobs. Installing posts NO ledger row, changes NO balance and activates NO scheduler. Row 77 also adds a before-insert trigger on `leave_ledger` (`leave_ledger_employee_lock`) that serialises writers per employee; it posts nothing and changes no existing row.

## Order (the fewest runs that are safe)

1. `lvauto_00_preflight_readonly.sql`: every `check` row `OK`. Rows marked `information` are counts for you.
2. Install the three migrations in order (rows 77, 78, 79). Each is additive and safe to run twice.
3. `lvauto_20_verify_readonly.sql`: every `check` row `OK` (rows 7, 8 and 70 are information; both switches must read `OFF` now).
4. Deploy the web build (the Leave status page, the confirmation panel and the cron routes call these functions; deploy it after step 3).
5. HR confirms balances in the app. Optional progress at any time: `lvauto_30_report_status_readonly.sql`.
6. **Owner decision, later:** `lvauto_70_enable_jobs.sql` (name the job first; see the file) once HR is satisfied. `lvauto_71_disable_jobs.sql` is the kill switch. Enabling a switch does not create a schedule: the schedule is a separate deployment-settings step.
7. `lvauto_90_rollback.sql` exists only for a mistaken install before anything is posted.

## Activation gates (all must be true before step 6)

* Step 3 passed on the hosted database.
* A saved confirmation is a stored baseline, NOT an active job: nothing accrues or expires because HR confirmed. Only the switches in `lvauto_70` (plus a separately created schedule) make a job run.
* HR has confirmed every person they want accrued (the scheduled run holds anyone whose ledger has an imported, adjusted or opening balance until HR confirms; an unconfirmed person accrues only on the safe path: no opening balance, no untagged adjustment, and either grant rows exist or no annual ledger row at all and the record was created at hire; `lvauto_30` shows how many are still waiting).
* The web build that sends the four evidence fields per accrual row and the country per expiry row is deployed; older routes are refused by the database as 'does not carry' and post nothing.
* The jobs are decided one by one: `leave_accrual` and `comp_day_expiry` are separate switches and separate schedules. The schedules themselves are an owner decision in the deployment settings; nothing here creates one.
* For `comp_day_expiry`: HR has dated or accepted every Recovery credit (an undated credit never expires; a dated one that has lapsed is swept on the next run).
* The first scheduled run is watched: the HR status page shows its outcome and counts, and the switch can be turned OFF again immediately.

## Reports

`lvauto_30_report_status_readonly.sql` gives, per company, counts of eligible, confirmed, needs-review and not-yet-confirmed people, the held reasons, and credits still awaiting dates. **Would-post totals are not available from SQL**: the days a run would credit are computed by the application from the policy engine and the confirmation. Do not read a count as an amount.

## Rollback and forward recovery

`lvauto_90_rollback.sql` drops rows 77 to 79 only while nothing was ever posted (it also drops the entitlement basis table and the ledger lock trigger). Do NOT run it to "test" the guard: with nothing posted it really drops the tables. The guard is evaluated at run time on every run, so it refuses as soon as the first posting or switch-on has happened; the rehearsal below ran it both before (it succeeded and was reinstalled) and after (it refused, also with the accept flag). It **refuses** (ABORT, nothing changes) when any confirmation or classification posted a ledger row, any classification exists, any automation run was recorded, or a switch is ON or was ever switched on. Confirmations that posted nothing are dropped only after `set lvauto.accept_drop_unposted_confirmations = 'yes';` in the same session.

Once anything is posted, the only route is **forward recovery**: run `lvauto_71_disable_jobs.sql`, then HR opens the person and uses Confirm leave balances again with a reason (the app records it as a correction) (it posts only the signed difference as a new row and keeps the earlier confirmation, its reason and its rows). A Recovery credit that must shrink can be reduced in the application only when it is a single credit that arrived through an attendance-window Recovery credit request (the reduction then arrives as a request in Approvals); an opening-balance or confirmation credit has no reduction screen, so leave the figure and ask the system owner. Never delete or edit a posted row and never undo a staff balance.

## Files

| File | Kind |
|---|---|
| `lvauto_00_preflight_readonly.sql` | read-only |
| `lvauto_20_verify_readonly.sql` | read-only |
| `lvauto_30_report_status_readonly.sql` | read-only |
| `lvauto_70_enable_jobs.sql` | changes the switches (owner decision, audited) |
| `lvauto_71_disable_jobs.sql` | changes the switches (kill switch, audited) |
| `lvauto_90_rollback.sql` | changes the database (guarded) |

## Rehearsal evidence (local, fictional data, not hosted)

Disposable PostgreSQL built from the repo migrations (rows 1 to 76, then rows 77 to 79 from the QA branch) WITHOUT the blanket test grants, 14 fictional employees in two companies. The script and the sanitised output are kept by the lead (`run.sh`, `10-rehearsal-qa.txt`). The install checks and the genuine postings are kept apart:

**Install, re-install, retry (nothing intentional changes):**
* The fingerprint (md5 of every pre-existing ledger row and request, ordered; 18 leave rows, 2 comp rows) was identical before install, after install, after re-install, after a rollback with nothing posted, and after the reinstall; the ledger row counts were unchanged, and no row was posted by the install.
* `lvauto_20_verify_readonly.sql` ran twice after install and twice after the postings: no `NOT OK` row (the new checks cover the entitlement basis table, its service-only issuer, the ledger lock trigger and the boundary rule).
* Rollback with nothing posted, with the accept flag: succeeded, including the basis table and the lock trigger; a second run is a no-op.
* Retrying the same confirmation request (same key, same basis) replayed it and posted no new row.

**Genuine postings (intentional changes; the pre-existing fingerprint stayed identical, only new rows were added):**
* Employee 1 imported 12 over an empty ledger: +12.00. Employee 8 imported 6 over a ledger of 4: +2.00. Employee 7 confirmed 18 against a ledger of 18 and Recovery 25: posted 0.00. That first posting for employee 7 was a **no-op**: it recorded the confirmation but changed no balance.
* A NON-ZERO correction followed through the application function: employee 7 corrected 18 to 20 (+2.00) and employee 1 corrected 12 to 11 (-1.00), each as a superseding confirmation (kind correction) that kept the earlier confirmation and its row.
* Rollback was refused after the first posting (2 posted rows), also with the accept flag, and again after the corrections (4 posted rows) and after a job was switched on and off. The guard is evaluated on every run: before any posting it permits, after the first posting it refuses.
* Switch files: the enable file refuses without a named job; a disabled run records nothing in `automation_job_runs`.
* Not rehearsed here: the hosted database, the Supabase `service_role` (absent locally: the verify check says so and passes), the scheduled routes, real data volumes.
