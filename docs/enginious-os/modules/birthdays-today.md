# Employee private fields and Birthdays today (Round 4: data layer)

Status: implemented on draft PR #122 (branch `claude/privacy-birthdays-data-layer`, based on draft PR #121's `1aa5b00b`; not merged, not deployed). Three staged migrations (section 3). **Privacy is not complete until Stage C is installed and verified** (section 5). **Local stack, fictional data only.** Hosted database, hosted Preview and Production: `Unverified` (the migration has not been applied anywhere hosted; the owner decides).

## 1. Policy (owner-confirmed)
| Data | Who may read it |
|---|---|
| `employees.personal_email`, `employees.phone`, `employees.date_of_birth` (so also birth year and age) | the linked employee themself; an active HR Admin whose unrevoked grant covers the employee's company **and** country (a grant with a null company or country covers all) |
| Business contact details | unchanged (not private fields) |
| "Birthdays today" notice | names and region label only, audience in section 2 |
No title grants a private field: System Administrator, line manager, Finance, CEO and CTO get nothing by title. A separately held HR Admin grant is judged in its own scope. A deactivated or inactive profile reads nothing.

## 2. Audience of the notice (derived from the signed-in session only)
| Viewer | Receives |
|---|---|
| The celebrant | the existing greeting once (given name from the database when available, otherwise a neutral greeting); not repeated in the list; other celebrants still shown |
| Ordinary employee, manager, HR, Finance, System Administrator | today's colleagues of their **own assigned company and country together** |
| Linked login without an executive role and without an employee record | nobody (never falls back to all regions) |
| Any active (unrevoked) CEO or CTO grant, any scope, even with no employee link | all regions, with region labels (UAE, Saudi Arabia, Poland) |
| Revoked executive role | exception removed, local audience only |
Excluded for every viewer: removed records, terminated, past termination date (measured on the celebrant's local day), missing date of birth. The celebrant's local date uses `country_timezone()` (AE Dubai, SA Riyadh, PL Warsaw); 29 February is celebrated on 28 February in common years (same rule as `packages/domain/src/birthdays.ts`).
The HR advance card (`birthdays-section.tsx`, days 1 to 3) keeps its existing authorised audience: an unrevoked `hr_admin`/`ceo`/`cto` grant that is company-wide (null country), exactly what the old company-only row policy allowed. It never includes day zero, and applies the same eligibility checks. It does not widen for regional executives.

## 3. Design (three stages; smallest maintainable)
| Stage | Migration | What | Safe for which builds |
|---|---|---|---|
| A, additive | `20270119000100_employee_private_fields_and_birthdays.sql` | `employee_private_fields()` (SQL, stable, `SECURITY DEFINER`, `search_path = public, pg_temp`, signed-in only: the employee themself or an active, unrevoked HR Admin whose grant covers the employee's company AND country; otherwise no row), `birthdays_today()` / `birthdays_upcoming()` (no arguments; viewer, grants and clock come from the session and `now()`), and internal `_birthdays_*_for` helpers that nobody signed in can execute. **Nothing is revoked.** One transaction. | main, #121 and this branch |
| B, narrowing | `20270119000200_employee_private_audit_and_inactive_guard.sql` | `session_account_active()`; `audit_log_select_hr` gains one clause (employee audit rows need an active account; every other table and the company rule are as before); a row trigger refuses a change to the three fields when the signed-in account is inactive. No role or `has_role` change. One transaction. | main, #121 and this branch (affects only inactive accounts) |
| C, **gated** restriction | `20270119000300_employee_private_columns_restrict.sql` | `SELECT` on `employees` withdrawn from `anon`/`authenticated` and granted back on an **explicit reviewed list** of the 26 other columns (a replay or a later column can never widen access). INSERT/UPDATE untouched. One transaction. | **this branch only** (see section 5) |
Return columns for Today: `kind` (`self` or `colleague`), `display_name`, `given_name` (self only), `country_code`. Upcoming: `employee_id`, `display_name`, `country_code`, `days_until`. No date of birth, year, age or contact is returned. One database call per My Day load for each widget.

## 4. Reader and writer inventory (code read at this commit)
| Path | Before | Now |
|---|---|---|
| `employees/[id]/page.tsx` private query | table select of the 3 columns | `rpc("employee_private_fields")`, only for self or in-scope HR on the Overview tab; an error or empty result shows "Could not load" |
| `edit-employee-form.tsx` | DOB shown with private fields | DOB input only when the private read succeeded; hidden `dobIncluded=1`; an explicit "Remove the stored date of birth" checkbox (`dobClear=1`) |
| `lib/actions/employees.ts` `updateEmployee` (both the ordinary and the termination path) | wrote DOB from the form (blank = null) | `dateOfBirthPatch()`: a birth date is written only when the form showed it, the value is a valid date (or `dobClear=1`), AND the database's own reader `employee_private_fields()` answers this person for this employee. The decision is taken before any write, so a refused change cannot leave half of a termination saved. A blank is "no change". A form flag alone confers nothing. |
| `updateOwnContactInfo` | wrote both contact fields, a missing field became null | writes only the fields that were submitted; a submitted blank still clears (the person's own edit) |
| onboarding insert | writes | unchanged (no `.select()` of private columns) |
| `birthdays-section.tsx`, `app/(app)/page.tsx`, `lib/birthdays/load.ts` | read DOB / employees | `rpc("birthdays_upcoming")`, `rpc("birthdays_today")`; a failed read says "Could not load" |
| `inv_get_employee`, `_hr_lock_employee` | return whole row | `SECURITY DEFINER`, not executable by `authenticated`: unaffected |
`select("*")` on employees: none in `apps/web/src`.

## 5. Release order (the "migration first" instruction of Round 4 was UNSAFE and is replaced)
Reproduced locally in `packages/rls-tests/test/private_fields_release_stages.rls.test.ts` (79 tests, one scratch database per stage): main (`28a121c6`) selects the three columns in its first employee query, so once Stage C is installed the whole detail view fails (`42501`); draft #121 (`1aa5b00b`) reads them separately, and its HR form submits a blank birth date that its action writes as null (at database level that null write succeeds at every stage: only the gate and the new server check stop it).
| Client | before A | A | A+B | A+B+C (privacy complete) |
|---|---|---|---|---|
| main `28a121c6` | supported | supported | supported | **deliberately unsupported** (`42501`, view fails) |
| draft #121 `1aa5b00b` | supported | supported | supported | **deliberately unsupported** (`42501`; blank-DOB erasure risk) |
| this branch | **unsupported** (`42883`: the new operations do not exist; fails closed: "Could not load", widgets say so) | supported | supported | supported |
**Safe order:** (1) Stage A, (2) Stage B, (3) deploy the web build of this branch as ONE production release (the stack's intermediate web versions are never served on their own), (4) wait for the gate, (5) Stage C, (6) `privbd_20_verify_readonly.sql` must say `PRIVACY COMPLETE = YES`.
**Gate for Stage C:** no build that reads the three columns directly can still be served (no Preview, rollback target or cached deployment on main or #121) and no old HR form can still be open. Until Stage C is installed, direct reads still work: **do not call the work private during that interval.**
**Prevention of unsupported combinations:** the gate above (owner step), the refusal of `privbd_90_rollback.sql` while Stage C is installed, and the fail-closed behaviour of this branch's build on the old schema. Nothing here needs a hosted step from this task.
**Recovery.** Default: re-apply the stage (every file is idempotent and keeps the restrictions) and deploy a build compatible with the installed stage; data is never touched (preservation fingerprints identical at every step). Roll the web build back only to a build that is compatible with the stage installed. **Emergency reversal (separately labelled, re-opens the exposure):** `privbd_91_emergency_reopen_stage_c.sql` grants `SELECT` to `authenticated` only (never to anonymous). Stage B rollback `privbd_92_stage_b_rollback.sql` re-opens the inactive-account gaps only. Stage A rollback `privbd_90_rollback.sql` re-opens nothing but refuses while Stage C is installed.
Owner packs: `privbd_00_preflight_readonly.sql`, `privbd_05_preservation_check_readonly.sql`, `privbd_20_verify_readonly.sql` (stage aware), `privbd_90`, `privbd_91`, `privbd_92`.

## 6. Tested matrix
* Database, private fields (`employee_private_fields_direct_read.rls.test.ts`, 163 tests): each of the 3 fields for allowed and denied audiences; direct and wildcard reads refused `42501`; the checked reader; **edit assertions per role and field alone**: every denied role is pinned to an exact outcome (`rowCount 0` from the row policy, or `42501` from the inactive-account guard), an unexpected success fails the test (the helper itself is tested to throw on an allowed role), each attempt is committed and read back from the stored row, with successful edits as controls.
* Audit (`employee_audit_inactive.rls.test.ts`, 23 tests): the payload (`before_data`/`after_data` text) holds old and new markers for an active company-wide HR Admin; the same user, same session scenario, gets zero rows and zero markers after deactivation; revoked grant, other company, country-scoped HR and System Administrator without HR get none; history is preserved; audit writing continues; the inactive account cannot change any of the three fields (update or insert) and is refused with `42501`.
* Staged compatibility (above) plus atomicity (an injected failure before `commit` leaves no function and no privilege change), replay with a deliberately restricted dummy column (never readable), real migration behaviour on a Supabase-style default-privilege database before the harness's blanket test grant.
* Birthdays (`birthdays_today.rls.test.ts`, 18 tests): audience matrix, clock cases, upcoming card, public interface shape.
* Gateway (`os-shell-checks/privacy-api-checks.mjs`, real tokens, no app): 218 checks including the Finance-only login (`fin.only`), exact statuses (`403 42501`, anon `401 42501`), populated positive controls, session controls, response shapes; a deliberately exposed database makes it fail (96 failures), so it cannot pass on a broken query.
* Browser: `os-shell-checks/module-checks.mjs` (the five round-3 observations are acceptance checks; missing fixtures BLOCK; `fin.only` per field and on the fallback tab).
* App: `employees.dob.test.ts` (38: reader error, unauthorised, missing flag, blank, stale form, clear, invalid date, termination order, contact form), `today.test.ts`, `birthdays-today.test.tsx`.

## 7. Local rehearsal (logs in the evidence ZIP)
Populated pre-migration database (built with `MIGRATIONS_BEFORE=...`, then the three seeds), copied to a scratch database: Stage A, idempotent re-apply, Stage B, re-apply, Stage C, re-apply, **refused Stage A rollback while Stage C is installed**, emergency reopen (verify then says `PRIVACY COMPLETE = NO`), default recovery (re-apply Stage C: `YES`), Stage B rollback and re-apply, and three installs each interrupted by an injected error before `commit` (nothing left behind). The preservation snapshot (counts and md5 fingerprints, no values) was identical at every step. The stand-in for the hosted runner is `psql -f` (one file, `begin`/`commit` inside each file); the Supabase CLI was not available locally: `Unverified`.

## 8. Known limits and open items
* **Self-service date of birth (owner decision).** Today an employee CAN change their own date of birth through the data API (`guard_employee_self_update` does not guard it); pinned by a test as current behaviour. Recommended policy for review: HR-only correction, self-service kept for personal e-mail and phone. The guard is isolated in `supabase/proposals/employees_self_dob_guard_PROPOSAL.sql` (not a migration) with `employee_self_dob_proposal.rls.test.ts`; not installed.
* **Country-scoped HR and the profile.** The checked reader answers an HR grant scoped to a country for employees of that country. Opening the full profile needs the employee ROW, whose policy (`employees_select`) is company-wide HR only, so a country-scoped HR can call the limited reader but cannot open the profile. Row scope was not changed. Worldwide CEO/CTO breadth applies to today's notices only.
* Other unrelated policy issues, reported not changed: `has_role` ignores account status everywhere else (a deactivated HR still reads audit rows of the other 10 audited tables and can change non-private employee fields); the self-update guard also omits nationality and gender; the advance card exposes the month and day of upcoming celebrants (not year or age) to company-wide HR, CEO and CTO, the audience you specified.
* `audit_log` rows written BEFORE Stage B keep the whole record in their JSON (history is preserved); they are now readable only by an active company-wide HR Admin.
* Owner decisions open: applying the stages to the hosted database and when; the gate for Stage C; the self-DOB guard.
