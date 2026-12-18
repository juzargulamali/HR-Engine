# attrec: owner SQL package for the Attendance, Leave and Recovery correction round

Draft PR #130 (not merged). Install-order rows 69 to 74 in `docs/launch-refinement-install-order.md`. **Nothing here has been run on any hosted database; the hosted state of these five migrations is not reported and must be treated as "not applied".** The files were run only against throwaway local databases with fictional data (section 7). Production is not verified.

## 1. What this package is for

| Row | Migration | What it fixes or adds |
|---|---|---|
| 69 | `20270123000100_leave_ledger_correctness.sql` | F7: Recovery credits past their expiry date cannot be spent at approval even when the expiry job has not run. F8: a new leave request is refused when its day total disagrees with the country calendar. F9: Recovery window top-up and reduction requests are tracked among pending rows only, so 0.5 then 1 then 0.5 works. |
| 70 | `20270123000200_attendance_presence_stale_clear.sql` | F10: after HR moves a shift, the obsolete self-clock presence row for the vacated date returns to "not recorded" the next time that date is synced. |
| 71 | `20270123000300_leave_day_work_review.sql` | HR Admin review of work recorded on a day of approved Annual Leave: Keep, Restore half or Restore one day, with a required reason, an audit trail and duplicate protection. Cancelling approved future leave now returns the net remaining charge. |
| 72 | `20270123000400_recovery_spendable_agreement.sql` | **Supersedes row 69 for Recovery.** One shared "spendable" figure (`comp_day_spendable`, `comp_day_spendable_many`, `comp_day_replay`, `comp_day_pick_lot`) replays the Recovery ledger so approval, the Leave card, Approvals, the team page, the profile and the expiry sweep agree: a spend is charged to the credit that was unexpired on its posting day, a cancellation after expiry returns the day to its own credit with its ORIGINAL expiry (already lapsed, so not spendable), and `comp_day_lapsed_unswept` becomes a wrapper over the same replay. `decide_leave_approval` now names `comp_day_spendable` instead of `comp_day_lapsed_unswept` (verifier `attrec_20a` row 3 asserts the new wording). Ambiguous history is counted for HR review, never guessed. |
| 73 | `20270123000500_leave_day_review_safety.sql` | **Supersedes row 71's `hr_decide_leave_day_review`.** The four-argument function is dropped and a five-argument one (`uuid, date, text, text, text`, the last being the evidence token read by `hr_get_leave_day_review`) is created; a public holiday and a day overlapping a Recovery window or credit are review-only; a stale or missing evidence token is refused. |

The web-side corrections of the same round (accrual route, Recovery expiry route, register, review panel, Approvals, Leave card) ship with the normal deploy and need no SQL. **The web build must be deployed together with (or before) rows 72 and 73**: the new pages call `comp_day_spendable` / `comp_day_spendable_many` and the five-argument review function; the old pages call the four-argument review function, which row 73 removes (pressing Decide on the old build then fails with a plain error and changes nothing).

**What no file here does.** Every migration is additive, idempotent and one transaction. **No file changes hosted data except the five migrations themselves, and the five migrations change no existing data row**: no historical balance, ledger row, approved request, credit or attendance record is modified, refunded or rewritten. A leave day is restored only later, by an HR Admin, through the review screen, and posts one new linked ledger row. Preflight, verify and report files are read-only. The four rollback files are the only other files that change the database (functions, triggers and one index only; never a data row).

## 2. Files (file-name order is run order within each phase)

| File | Kind | Reads or changes | Run |
|---|---|---|---|
| `attrec_00a_preflight_ledger_readonly.sql` | preflight | read-only | before rows 69 and 70 |
| `attrec_00b_preflight_review_readonly.sql` | preflight | read-only | before row 71 |
| `attrec_00c_preflight_spendable_readonly.sql` | preflight | read-only | before row 72 |
| `attrec_00d_preflight_review_safety_readonly.sql` | preflight | read-only | before row 73, **after row 71 is installed** (it reads `leave_day_reviews` and `ldr_facts`; on a database without row 71 it stops with an error) |
| `attrec_00e_preflight_engine_window_readonly.sql` | preflight | read-only | before row 74, **after row 73 is installed** (it reads `ldr_facts`; rows 1 and 2 `check` `OK`; rows 3 to 5 information) |
| `attrec_20a_verify_ledger_readonly.sql` | verify (rows 69, 70; row 3 describes the row 72 state) | read-only | after ALL of rows 69 to 74 |
| `attrec_20b_verify_review_readonly.sql` | verify (row 71; row 7 names the five-argument function of row 73) | read-only | after ALL of rows 69 to 74 |
| `attrec_20c_verify_spendable_readonly.sql` | verify (row 72) | read-only | after row 72 |
| `attrec_20d_verify_review_safety_readonly.sql` | verify (row 73) | read-only | after row 73 |
| `attrec_20e_verify_engine_window_readonly.sql` | verify (row 74) | read-only | after row 74 (rows 1 to 4 `check` `OK`; row 5 information) |
| `attrec_30a_report_daycount_readonly.sql` | report (replaces the former `attrec_20c_report_daycount_mismatch_readonly.sql`) | read-only | after row 69 |
| `attrec_30b_report_held_accrual_readonly.sql` | report (employees held out of automatic Annual accrual) | read-only | any time |
| `attrec_89_rollback_row74_engine_window.sql` | rollback of row 74 | **changes the database** | only on the owner's decision, FIRST (before 90a) |
| `attrec_90a_rollback_row73_review_safety.sql` | rollback of row 73 | **changes the database** | SECOND (after 89) |
| `attrec_90b_rollback_row72_spendable.sql` | rollback of row 72 | **changes the database** | SECOND |
| `attrec_90c_rollback_row71_review.sql` | rollback of row 71 | **changes the database** | THIRD; refuses while any restoration exists |
| `attrec_90d_rollback_rows69_70_ledger.sql` | rollback of rows 69 and 70 | **changes the database** | LAST; refuses if its index cannot be restored |

Each file returns ONE result set (the day-count report returns one set holding a summary section and a detail section).

## 3. Order of work (owner actions)

1. **Preflight A (read-only):** `attrec_00a`, `attrec_00b`, `attrec_00c`. Keep the output.
2. **Install** rows 69, 70, 71 in file-name order through the normal install route (row 71 needs `pay_session_active()`, row 56, and `inactive_session_row_guard()`, row 62, and stops with a plain message, changing nothing, if either is missing).
3. **Preflight B (read-only):** `attrec_00d` (every `check` row `OK`).
4. **Install** rows 72, 73 and 74 in file-name order; run `attrec_00e` (read-only, after row 73) before row 74.
5. **Verify (read-only):** `attrec_20a`, `attrec_20b`, `attrec_20c`, `attrec_20d`, `attrec_20e`. Stop on any `check` row that is not `OK`. Do not run `20a` or `20b` between rows 71 and 72/73 and expect all `OK`: `20a` row 3 and `20b` row 7 describe the final state (see section 4); a missing function reads as a FAIL, not an error.
6. **Reports (read-only):** `attrec_30a` and `attrec_30b`; review with HR. Do not correct anything to make a list empty.
7. **Deploy** the new web build (a separate owner decision; this package does not deploy). Deploy it with or before rows 72 and 73 (section 1).

Run every file with `psql -v ON_ERROR_STOP=1` or as one batch in the SQL editor: the rollback guards stop the script by raising an exception, and a script that continued after an error would only hit the aborted transaction and still change nothing.

## 4. Expected results

**`attrec_00a` (9 rows, column `result`).** Before installing: rows 1 to 4 say `yes (migration needed)`; after, `no (already installed)` (row 1 also counts the row 72 wording, `comp_day_spendable`, as installed). Row 3 may say `no (already installed or index missing: stop and ask if missing)`; if the index is missing before install, stop and ask. Rows 5 to 9 are counts for information. **Row 5 is an APPROXIMATE, conservative candidate count**: earned Recovery credits whose own expiry date has passed and that no `expired` ledger row names yet (it is counted per credit, so an expiry already posted for one award no longer hides the employee's other awards). It is not the exact spendable difference: a spend may already have used one of those credits; the exact days per employee are in `attrec_20c` rows 9 and 11 after row 72 is installed.

**`attrec_00b` (8 rows).** Rows 1 to 5 `check`: rows 1 to 4 must say `OK`; row 5 says `OK (not installed)` before and `already installed (re-run is safe)` after. Rows 6 to 8 are information.

**`attrec_00c` (7 rows, all information).** Candidate counts only (employees with any Recovery row; a spend and a lapsed credit; a cancellation and a lapsed credit; allocation across expiries; review-needed shapes). A candidate is not a confirmed change.

**`attrec_00d` (5 rows).** Rows 1 to 3 `check`, every one `OK` (row 2 says `OK (will be replaced by the 5-argument form)` before row 73 and `already installed (re-run is safe)` after). Rows 4 and 5 information: decided restorations already posted, and how many are on a public holiday (history, never changed).

**`attrec_20a` (16 `check` rows).** Every row `OK`. Row 3: approval excludes lapsed credits through `comp_day_spendable` (the row 72 wording). Rows 1, 2, 14 and 16 are about the helpers (the lapsed helper is now a stable wrapper). A `NOT OK` means a definition differs from the migration: re-run the migration (section 6) and re-verify.

**`attrec_20b` (13 `check` rows and 1 `information` row).** Rows 1 to 13 `OK`; row 7 requires the five-argument `hr_decide_leave_day_review(uuid,date,text,text,text)` executable by `authenticated` and not `anon`. Row 14 is a count line (`0 / 0 ; half 0, whole 0` on a database with no restoration). Row 3 (privileges on `leave_day_reviews`) was `OK` on a build with ordinary Supabase default grants; it can report FAIL only inside the RLS test harness, which re-grants all table privileges. A FAIL on a real hosted install is a real finding: stop and ask.

**`attrec_20c` (8 `check` and 3 information rows).** Rows 1 to 8 `OK`. Row 9: number of employees whose spendable figure differs from what the row 69 approval used (read the list command in the file); row 10: employees whose Recovery history cannot be attributed exactly (HR review; nothing is guessed); row 11: Recovery days currently lapsed and not yet swept (the next expiry sweep will post exactly these). Counts are information, not faults.

**`attrec_20d` (6 `check` and 1 `information` row).** Rows 1 to 6 `OK`; row 7 counts decided restorations that the corrected rules would now refuse (history; never changed).

**`attrec_30a` (report).** Open requests (submitted, pending approval, approved) in three groups: `checked_ok`, `checked_mismatch` (a calculation exists and disagrees with the stored total: review with HR) and `uncheckable` (no active leave policy covers the start date, so the total was NOT checked). The summary rows say how many are in each group; the detail rows list every mismatch and every uncheckable record. A clean result is no `checked_mismatch` rows; `uncheckable` rows are not "fine", they were simply not checked. Nothing is corrected, refunded or rewritten. The new submission guard (F8) applies to NEW submissions only; a submission with no covering policy is already refused by the existing `leave_requests_guard_type` trigger.

**`attrec_30b` (report).** Active AE, SA and PL employees the monthly leave-accrual route HOLDS (reason `opening_balance_unconfirmed`, `untagged_adjustment`, `orphan_reversal` or `no_baseline_existing_employee`). It is the hold list, not the "will post" list. An empty list is the good result only if the accrual route is meant to run for everyone.

## 5. What each rollback does and does not undo

All four are NOT ADVISED. Each is one transaction and safe to run twice. **No rollback ever deletes or edits a ledger row, a review row, a request or an audit row.** Order is newest first: **89 (row 74), then 90a, then 90b, then 90c, then 90d**. Roll the web app back before (or together with) 90a and 90b.

* **`attrec_89` (row 74).** Puts back the row 73 `ldr_facts` only; aborts atomically if row 73 is not installed; never touches a ledger, review or audit row. After it the engine's own `leave_conflict` / HR-verification flag (and the 24-hour window spanning other dates) block a day again, so clean Annual days with real clocked work become review-only: the defect row 74 fixes.
* **`attrec_90a` (row 73).** Puts back the row 71 `ldr_facts` and the four-argument `hr_decide_leave_day_review`. It aborts atomically, changing nothing, if the row 71 restoration guard or helpers are missing. It does not undo any restoration or review row. After it, public holidays and days overlapping Recovery windows become actionable again and a decision no longer checks stale evidence.
* **`attrec_90b` (row 72).** Restores the row 69 bodies of `comp_day_lapsed_unswept` and `decide_leave_approval` and drops `comp_day_pick_lot`, `comp_day_replay`, `comp_day_spendable`, `comp_day_spendable_many`. It does not undo any approval, redemption, cancellation or expiry posted while installed. After it, a spend can again be charged to an already-expired credit and a cancellation after expiry makes the credit look spendable until the sweep runs.
* **`attrec_90c` (row 71). SAFE ONLY WHILE NO RESTORATION EXISTS.** It raises an exception and changes nothing if (a) the row 73 five-argument function is still installed (run 90a first), or (b) any leave day restoration exists: a `leave_ledger` row with `reference_type = 'leave_day_review'` or a decided review with restored days. Otherwise it drops the three RPCs, the restoration guard, the helpers and puts back the `20270120000200` `cancel_leave_request`. Once HR has restored any day, this rollback is permanently refused: undoing a restoration is a separate, audited HR correction, never done here.
* **`attrec_90d` (rows 69 and 70).** It raises an exception and changes nothing if (a) row 72 is still installed (run 90b first), or (b) the previous unique adjustment index cannot be recreated because approved adjustments created while the fix was installed would now violate it (more than one non-cancelled, non-rejected adjustment of one kind for one window). Otherwise it restores the previous bodies of `decide_leave_approval`, `submit_leave_request`, `recovery_sync_window_requests` and `sync_attendance_presence_for_day`, recreates the previous index and drops the two helpers. It does not undo requests created or approved while installed, presence rows already put back to "not recorded", or requests submitted with a checked total. A refusal because of the index means: leave rows 69 and 70 installed and let HR resolve the duplicate adjustments through the normal screens (never edit them here).

## 6. Recovery instructions

* **A verifier row is not `OK`.** Keep the output. Re-run the migration the row belongs to (`attrec_20a` rows 1 to 2 and 4 to 16: `20270123000100` or `…000200`, then `…000400` for row 3; `attrec_20b`: `…000300`, and `…000500` for row 7; `attrec_20c`: `…000400`; `attrec_20d`: `…000500`); migrations are idempotent and replace the definitions. Run the verifier again. If it still fails, stop and ask; do not edit data or privileges by hand.
* **A migration stopped part way or the connection dropped.** Each migration is one transaction, so either all of it applied or none. Run the matching preflight: if it says migration needed, re-run; if it says already installed, run the verifier.
* **Row 71 says to install row 56 or row 62 first.** Install that migration, then re-run row 71. Nothing was changed.
* **A rollback refused to run.** That is its safety check working: nothing was changed. Read the message, keep the migrations installed and ask. Never remove the blocking rows.
* **Use a rollback only** when the owner decides the change must be withdrawn, in the order in section 5. Prefer re-applying the migration over rolling back.
* **A day was restored by mistake.** There is no undo here and no screen undoes it. Record it for HR to correct through an audited manual adjustment (a separate owner decision). Never delete the ledger row.

## 7. Verified results and owner decisions (kept apart)

**Verified locally on a throwaway populated database (not hosted).** A database built from every migration up to row 68 with ordinary default grants (no all-privileges re-grant), seeded with fictional employees, approved annual leave with deductions, Recovery credits (earned, redeemed, expired, swept and unswept), Recovery windows with a pending top-up and an approved reduction, a held opening balance and an open request with a wrong total. Rows 69 to 73 were installed in order and every `attrec_20a` to `attrec_20d` check row was `OK` (16, 13, 8 and 6); preflights and reports ran; a leave day restoration was then posted through the new function; the four rollbacks ran in the documented order, the unsafe cases were refused atomically with nothing changed (restoration present; newer row still installed; duplicate approved adjustments), the safe cases succeeded, a second run was safe, and the migrations were re-applied and re-verified. Counts of data rows were identical before and after. Detail: the coordinator's rehearsal record. Hosted, Vercel and Production: not run, not verified.

**Owner decisions and actions still open (not verified results):**

1. Whether and when to install rows 69 to 74 on the hosted database, and to deploy the web build (with or before rows 72 and 73; row 74 needs no web change).
2. **Held accrual (decision needed before the accrual cron is ever scheduled).** The route no longer lets any global or other-employee evidence release a held employee. Every existing employee without their own grant history stays held (`attrec_30b` lists them). Choose and record an explicit per-employee baseline marker (an HR-confirmed "accrual starts from date X with opening balance Y", or HR posting a tagged opening/carryover grant for each held employee). Do not rely on `created_at` for imported staff; a bulk import that preserves or overwrites it can release someone wrongly or hold someone wrongly. No cutover date was chosen.
3. Whether to review the `attrec_30a` mismatch and uncheckable rows with HR and what, if anything, to correct (never automatic).
4. What HR does with employees whose Recovery history is review-needed (`attrec_20c` row 10).
5. Scheduler activation for the leave accrual and Recovery expiry routes stays an owner decision (not registered; hosted scheduler status `Unverified`).

## 8. Outstanding risks (read before installing)

* **F11 legacy eligibility is unchanged** and remains a documented risk: the older eligibility logic for existing balances was deliberately not altered in this round.
* **Held employees have no release marker and no HR screen yet.** The accrual route now holds an employee and leave type out of automatic posting (an opening balance, an untagged adjustment, an orphan reversal, or an existing employee with no grant history of their own). It reports them in its response and log, and `attrec_30b` lists them; there is no list on a screen and no "baseline confirmed" action. They receive no automatic accrual until an owner-decided baseline confirmation exists.
* **Expiry timing.** With row 72 installed, approval, the Leave card, Approvals, the team page and the profile show the spendable figure, which excludes a credit past its expiry date even before the sweep posts it, and a cancellation after expiry returns the day to its own (already lapsed) credit. The `comp_day_balances` view and any other raw ledger sum still include a lapsed credit until the sweep runs. History the replay cannot attribute exactly is counted as review-needed (`attrec_20c` row 10), never changed.
* **F8 covers new submissions only.** Existing mismatches are report-only (`attrec_30a`). A leave policy change between page load and submit can cause a correct refusal.
* **Start-date attribution.** The register's "Recorded hours" column and the Recovery logic still attribute a whole clock segment to its start date (SQL, unchanged). The leave-overlap cue and the review panel split segments at local midnight.
* **Review cue on Recovery days.** The register Review cue also appears on Recovery Leave days; the panel there is review-only.
* **Hosted PostgREST row cap is unverified.** The accrual and expiry routes now page and fail closed, but the hosted cap was not observed.
* **Cron routes were verified in-process, not over HTTP**, and are not scheduled.
* **Time-bomb in other tests.** Existing RLS tests that seed Recovery credits with near-future calendar expiries and then approve Recovery leave will start failing once those dates pass (only one such file was found failing today and was corrected).
