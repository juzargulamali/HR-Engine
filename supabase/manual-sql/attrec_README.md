# attrec: owner SQL package for the Attendance, Leave and Recovery correction round

Draft PR #130 (not merged). Install-order rows 69 to 71 in `docs/launch-refinement-install-order.md`. **Nothing here has been run on any hosted database; the hosted state of these three migrations is not reported and must be treated as "not applied".** The files were run only against throwaway local databases with fictional data. Production is not verified.

## 1. What this package is for

| Row | Migration | What it fixes or adds |
|---|---|---|
| 69 | `20270123000100_leave_ledger_correctness.sql` | F7: Recovery credits past their expiry date cannot be spent at approval even when the expiry job has not run. F8: a new leave request is refused when its day total disagrees with the country calendar. F9: Recovery window top-up and reduction requests are tracked among pending rows only, so 0.5 then 1 then 0.5 works. |
| 70 | `20270123000200_attendance_presence_stale_clear.sql` | F10: after HR moves a shift, the obsolete self-clock presence row for the vacated date returns to "not recorded" the next time that date is synced. |
| 71 | `20270123000300_leave_day_work_review.sql` | HR Admin review of work recorded on a day of approved Annual Leave: Keep, Restore half or Restore one day, with a required reason, an audit trail and duplicate protection. Cancelling approved future leave now returns the net remaining charge. |

The web-side corrections of the same round (accrual route, Recovery expiry route, register, review panel) ship with the normal deploy and need no SQL.

**What no file here does.** Every migration is additive, idempotent and one transaction. **No file changes hosted data except the three migrations themselves, and the three migrations change no existing data row**: no historical balance, ledger row, approved request, credit or attendance record is modified, refunded or rewritten. A leave day is restored only later, by an HR Admin, through the new screen, and posts one new linked ledger row. The preflight, verify and report files are read-only. The two rollback files are the only other files that change the database (and only functions, triggers and an index).

## 2. Files

| File | Kind | Reads or changes | Run |
|---|---|---|---|
| `attrec_00a_preflight_ledger_readonly.sql` | preflight | read-only | before rows 69 and 70 |
| `attrec_00b_preflight_review_readonly.sql` | preflight | read-only | before row 71 |
| `attrec_20a_verify_ledger_readonly.sql` | verify | read-only | after rows 69 and 70 |
| `attrec_20b_verify_review_readonly.sql` | verify | read-only | after row 71 |
| `attrec_20c_report_daycount_mismatch_readonly.sql` | report | read-only | after row 69 |
| `attrec_90a_rollback_review.sql` | rollback of row 71 | **changes the database** | only on the owner's decision, FIRST |
| `attrec_90b_rollback_ledger.sql` | rollback of rows 69 and 70 | **changes the database** | only on the owner's decision, SECOND |

## 3. Order of work (owner actions)

1. **Preflight (read-only):** run `attrec_00a` then `attrec_00b`. Keep the output.
2. **Install** the three migrations in file-name order (`…000100`, `…000200`, `…000300`) through the normal install route. Rows 69 and 70 are independent of each other; row 71 needs `pay_session_active()` (row 56, `20270120000100`) and `inactive_session_row_guard()` (`20270122000300`, row 62) and stops with a plain message, changing nothing, if either is missing.
3. **Verify (read-only):** run `attrec_20a` then `attrec_20b`. Stop on any `check` row that is not `OK`.
4. **Report (read-only):** run `attrec_20c` and review the rows with HR. Do not correct anything to make it empty.
5. **Deploy** the new web build (a separate owner decision; this package does not deploy).

Installing the SQL before the new web build is safe: the old pages simply have no Review button. Deploying the web build before the SQL is also safe, but pressing Review then shows "Could not load this review. Try again." until row 71 is installed (the screen never shows an empty review as if it were fine).

## 4. Expected results

**`attrec_00a` (9 rows, column `result`).** Before installing: rows 1 to 4 say `yes (migration needed)`. After installing they say `no (already installed)`. Row 3 may say `no (already installed or index missing: stop and ask if missing)`; if the index is missing before install, stop and ask. Rows 5 to 9 are counts for information (credits already past their expiry with no expiry row, approved window top-up or reduction requests, stale self-clock rows, pending and approved leave requests, employees without an active leave policy today). A count is not a fault and no count means a row will be changed.

**`attrec_00b` (8 rows).** Rows 1 to 5 are `check`: rows 1 to 4 must say `OK` (row 1 `MISSING: install 20270120000100 first` or row 2 `MISSING: install 20270122000300 first` means install that migration first); row 5 says `OK (not installed)` before and `already installed (re-run is safe)` after. Rows 6 to 8 are `information`: whether the old `cancel_leave_request` is still installed (`yes (migration changes it)` before, `no (already net-aware)` after), the number of existing deductions with more than one linked reversal (the new guard checks only new rows), and the number of approved Annual or Recovery requests.

**`attrec_20a` (16 `check` rows).** Every row must say `OK`: the two helpers exist, are `security definer` and are not executable by `anon` or `authenticated` (1, 2); the approval and submit functions carry the new checks and keep their approver, queue, hard-stop, balance and routing logic (3 to 7); the window-request lookup and unique index are pending-only and the other two window indexes are untouched (8 to 11); the presence function clears only an obsolete self-clock row and keeps `security definer` (12, 13); the lapsed-credit helper is read-only and the two entry points keep their grants (14, 15); a credit with no expiry date is never counted as lapsed (16). A `NOT OK` means a definition differs from the migration: re-run the migration (section 6) and re-verify.

**`attrec_20b` (13 `check` rows and 1 `information` row).** Rows 1 to 13 must say `OK`: table with row level security; one review per request and date; `anon` has no privilege and `authenticated` has `SELECT` only; one permissive select policy for HR Admin with an active session, one restrictive active-session policy, no write policy; audit, immutability and inactive-session triggers; the restoration guard on `leave_ledger`; the three RPCs executable by `authenticated` and not `anon`; helpers not executable; `cancel_leave_request` reverses the net amount; every restoration is a linked `reversal` of an Annual deduction in the allowed shape; no deduction restored beyond its amount; nothing posted to `comp_day_ledger`; every decided review has a reason, an actor and (for a restore) a ledger row. Row 14 is a count line (open and decided reviews, half and whole restorations; `0 / 0 ; half 0, whole 0` right after install).

*Known note on row 3.* The same check can report FAIL inside the RLS test harness, because the harness re-grants all table privileges to `authenticated`. On a real install the migration revokes them and the row says `OK`. A FAIL on a real hosted install is a real finding: stop and ask (do not grant or revoke by hand).

**`attrec_20c` (report; one row per existing request).** Lists pending or approved requests whose stored `total_days` disagrees with the calculation (`stored_total`, `calculated_total`). **No rows is the clean result.** Rows are information for HR: nothing is corrected, refunded or rewritten, and this check applies to new submissions only (F8). Requests in a country with no active leave policy at the start date are not listed (not comparable).

## 5. What each rollback does and does not undo

Both are NOT ADVISED. Each is one transaction and safe to run twice. **No rollback ever deletes a ledger row, a review row or an audit row.**

* **`attrec_90a_rollback_review.sql` (row 71).** Drops the three RPCs, the restoration guard trigger and function, and the three helpers (`ldr_facts`, `ldr_work_on_date`, `ldr_assert_hr`), and puts back the `20270120000200` `cancel_leave_request`. It first prints how many requests already carry a day restoration. It does **not** undo any restoration already posted (they stay as ordinary linked `reversal` rows and the balance keeps them), does **not** drop `leave_day_reviews` and does not remove its audit history. After it, a later cancel of an approved future request that had a half restoration would treat the request as already reversed and **not return the remaining charge**: do not roll back while such a request exists. Undoing a restoration is a separate, audited correction decided by HR, never done here.
* **`attrec_90b_rollback_ledger.sql` (rows 69 and 70).** Restores the previous bodies of `decide_leave_approval`, `submit_leave_request`, `recovery_sync_window_requests` and `sync_attendance_presence_for_day`, drops the two helpers, and recreates the previous adjustment index (skipped with a notice if approved adjustments created while installed would now violate it). It does **not** undo reduction or top-up requests created or approved while installed, self-clock presence rows already put back to "not recorded", or requests submitted with a checked total. After it the defects return: a lapsed credit is spendable at approval, a stored day count is trusted as sent, 0.5 then 1 then 0.5 leaves the credit at 1, and a vacated self-clock presence row stays.
* **Order: `attrec_90a` first, then `attrec_90b`.** Run 90a alone if only the review feature must go; the two are otherwise independent in effect.

## 6. Recovery instructions

* **A verifier row is not `OK`.** Keep the output. Re-run the migration the row belongs to (rows 1 to 13 of `attrec_20a`: `…000100` or `…000200`; `attrec_20b`: `…000300`); migrations are idempotent and replace the definitions. Run the verifier again. If it still fails, stop and ask; do not edit data or privileges by hand.
* **A migration stopped part way or the connection dropped.** Each migration is one transaction, so either all of it applied or none. Run the matching preflight: if it says migration needed, re-run; if it says already installed, run the verifier.
* **Row 71 says to install row 56 or row 62 first.** Install that migration (its own pack), then re-run row 71. Nothing was changed.
* **Use a rollback only** when the owner decides the change must be withdrawn, in the order in section 5. Prefer re-applying the migration over rolling back.
* **A day was restored by mistake.** There is no undo here and no screen undoes it. Record it for HR to correct through an audited manual adjustment (a separate owner decision). Never delete the ledger row.

## 7. Owner decisions and actions (kept apart from verified results)

Verified locally (not hosted): the three migrations install on a database built from every migration; the five read-only files and both rollbacks were run against throwaway databases (preflight changes from yes to no to yes around an install and a rollback; the ledger verifier returned 16 of 16 `OK`; the review verifier's row 3 FAILs inside the RLS harness only, as noted above); rollbacks were run twice and the migrations re-installed cleanly. Hosted, Vercel and Production: not run, not verified.

Owner decisions and actions still open:

1. Whether and when to install rows 69 to 71 on the hosted database, and to deploy the web build.
2. Whether employees held out of automatic leave accrual (section 8) are reconciled by HR and how a confirmed baseline is recorded. Accrual stays held for them until that exists.
3. Whether to look at the `attrec_20c` rows with HR and what, if anything, to correct (never automatic).
4. Scheduler activation for the leave accrual and Recovery expiry routes stays an owner decision (not registered; hosted scheduler status `Unverified`).

## 8. Outstanding risks (read before installing)

* **F11 legacy eligibility is unchanged** and remains a documented risk: the older eligibility logic for existing balances was deliberately not altered in this round.
* **Held employees have no release marker and no HR screen yet.** The accrual route now holds an employee and leave type out of automatic posting (an opening balance, an untagged adjustment, an orphan reversal, or an existing employee with no grant history). It reports them in its response and log only; there is no list on a screen and no "baseline confirmed" action. They receive no automatic accrual until an owner-decided baseline confirmation exists.
* **Expiry timing.** Cancelling an approved leave after a credit's expiry restores a day until the next expiry sweep removes it, and balance displays that sum the ledger can show a lapsed credit until the sweep. Approval itself ignores lapsed credits (row 69).
* **F8 covers new submissions only.** Existing mismatches are report-only (`attrec_20c`). A leave policy change between page load and submit can cause a correct refusal.
* **Start-date attribution.** The register's "Recorded hours" column and the Recovery logic still attribute a whole clock segment to its start date (SQL, unchanged). The leave-overlap cue and the review panel split segments at local midnight.
* **Review cue on Recovery days.** The register Review cue also appears on Recovery Leave days; the panel there is review-only.
* **Hosted PostgREST row cap is unverified.** The accrual and expiry routes now page and fail closed, but the hosted cap was not observed.
* **Cron routes were verified in-process, not over HTTP**, and are not scheduled.
* **Time-bomb in other tests.** Existing RLS tests that seed Recovery credits with near-future calendar expiries and then approve Recovery leave will start failing once those dates pass (only one such file was found failing today and was corrected).
