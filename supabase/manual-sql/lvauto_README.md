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

**Prerequisites: rows 69 to 76** (`20270123000100` to `20270123000800`, the #130 set) and rows 56 and 62. The HR work (confirming balances, classifying Recovery credits) can start as soon as rows 77 and 78 are installed and the new web build is deployed; it does not wait for the jobs. Installing posts NO ledger row, changes NO balance and activates NO scheduler.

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
* HR has confirmed every person they want accrued (the scheduled run holds anyone whose ledger has an imported, adjusted or opening balance until HR confirms; `lvauto_30` shows how many are still waiting).
* For `comp_day_expiry`: HR has dated or accepted every Recovery credit (an undated credit never expires; a dated one that has lapsed is swept on the next run).
* The first scheduled run is watched: the HR status page shows its outcome and counts, and the switch can be turned OFF again immediately.

## Reports

`lvauto_30_report_status_readonly.sql` gives, per company, counts of eligible, confirmed, needs-review and not-yet-confirmed people, the held reasons, and credits still awaiting dates. **Would-post totals are not available from SQL**: the days a run would credit are computed by the application from the policy engine and the confirmation. Do not read a count as an amount.

## Rollback and forward recovery

`lvauto_90_rollback.sql` drops rows 77 to 79 only while nothing was ever posted. It **refuses** (ABORT, nothing changes) when any confirmation or classification posted a ledger row, any classification exists, any automation run was recorded, or a switch is ON or was ever switched on. Confirmations that posted nothing are dropped only after `set lvauto.accept_drop_unposted_confirmations = 'yes';` in the same session.

Once anything is posted, the only route is **forward recovery**: run `lvauto_71_disable_jobs.sql`, then HR posts a corrective, superseding confirmation in the app (it posts only the signed difference as a new row and keeps the earlier confirmation, its reason and its rows). A Recovery credit that must shrink goes through the Recovery credit reduction approval. Never delete or edit a posted row and never undo a staff balance.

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

Disposable PostgreSQL built from the repo migrations WITHOUT the blanket test grants, 14 fictional employees in two companies. Sanitised outputs are kept by the lead; summary:

* Before and after install, the fingerprint (md5 of every pre-existing ledger row and request, ordered) was identical; the ledger row counts were unchanged by the install.
* Install, re-install, verify: all `check` rows OK both times.
* Rollback with nothing posted: succeeded, no ledger row touched, fingerprint identical, reinstall and verify OK; a second run is a no-op.
* After one real confirmation posted a ledger row: rollback refused, also with the accept flag.
* Forward recovery: a corrective confirmation posted -2.00 as a new row; the earlier confirmation stayed (superseded); rollback still refused.
* Switch files: the enable file refuses without a named job; after one enable and one disable, rollback refuses because a job was once on.
* Not rehearsed here: the hosted database, the Supabase `service_role`, the scheduled routes, real data volumes.
