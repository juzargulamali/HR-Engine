# Employee private fields and Birthdays today (Round 4: data layer)

Status: implemented on the draft branch `claude/privacy-birthdays-data-layer` (based on draft PR #121's `1aa5b00b`; not merged, not deployed). New migration `supabase/migrations/20270119000100_employee_private_fields_and_birthdays.sql`. **Local stack, fictional data only.** Hosted database, hosted Preview and Production: `Unverified` (the migration has not been applied anywhere hosted; the owner decides).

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

## 3. Design (smallest maintainable)
1. **Column privileges on `employees`.** `SELECT` is revoked from `anon`/`authenticated` on the table and granted back on every column except the three private ones (computed from `information_schema.columns`, so a column added later starts private). INSERT/UPDATE are untouched, so edit rights and onboarding keep working. Row visibility (`employees_select`) is unchanged: no row is newly visible. A direct or wildcard read of a private column is refused with `42501`.
2. **`employee_private_fields(p_employee_id)`**: SQL, stable, `SECURITY DEFINER`, `search_path = public, pg_temp`, executable by `authenticated` only. Checks the active profile and either self (`e.user_id = auth.uid()`, not deleted) or an unrevoked HR Admin scope on the employee's company and country. Anyone else gets an empty result. This is the only reader (no second copy of the data).
3. **`birthdays_today()`** and **`birthdays_upcoming()`**: no arguments. They call the internal `_birthdays_today_for(user, at)` / `_birthdays_upcoming_for(user, at)` with `auth.uid()` and `now()`. The internal functions and helpers (`_birthday_falls_on`, `_birthday_viewer_ok`) are not executable by `authenticated` or `anon`, so the clock and viewer cannot be chosen by a caller; tests call the internal form as the owner with a fixed clock. Return columns for Today: `kind` (`self` or `colleague`), `display_name`, `given_name` (self only), `country_code`. Upcoming: `employee_id`, `display_name`, `country_code`, `days_until`. No date of birth, year, age or contact is returned.
4. One database call per My Day load for each widget; no polling, cron, per-person query or shared cache.

## 4. Reader and writer inventory (code read at this commit)
| Path | Before | Now |
|---|---|---|
| `employees/[id]/page.tsx` private query | table select of the 3 columns | `rpc("employee_private_fields")`, only for self or in-scope HR on the Overview tab; an error or empty result shows "Could not load" |
| `edit-employee-form.tsx` | DOB shown with private fields | DOB input shown only when the private read succeeded; hidden `dobIncluded=1` |
| `lib/actions/employees.ts` update/terminate | wrote DOB from the form | writes DOB only when `dobIncluded` is sent, so an HR user who could not read it cannot blank it |
| `updateOwnContactInfo`, onboarding insert | writes | unchanged (writes need no SELECT; no `.select()` of private columns) |
| `birthdays-section.tsx` | selected the date of birth and computed days in the page | `rpc("birthdays_upcoming")` |
| `app/(app)/page.tsx` own DOB read | selected `date_of_birth` | removed; greeting from `birthdays_today()` |
| `lib/birthdays/load.ts` | queried employees | one `rpc("birthdays_today")`; failure returns `failed` and My Day still renders |
| `inv_get_employee`, `_hr_lock_employee` | return whole row | `SECURITY DEFINER`, not executable by `authenticated`: unaffected |
| Triggers, audit trigger | row based | unaffected by column privileges |
`select("*")` on employees: none in `apps/web/src`.

## 5. Compatibility, safe order, rollback and recovery
* **Safe order.** Apply the migration (install-order row 55) **before** the new web build. The old web build on the new schema fails closed (private reads are refused, no value shown). The new web build on the old schema shows "Could not load" for the private fields and omits the birthday widgets (the RPCs do not exist). The hosted Preview database does not have the migration, so the Preview of this branch will fail closed until the owner applies it. `Unverified` hosted.
* **Rollback** (`supabase/manual-sql/privbd_90_rollback.sql`): roll the web build back first, then run it. It restores table-wide `SELECT` and drops the new functions. **It re-opens the old exposure** (sysadmin, Finance, CEO, CTO and manager could read the three columns through the data API again). It deletes no data.
* **Recovery.** Re-applying the migration after a rollback restores protection (idempotent). Preservation fingerprints (`privbd_05_preservation_check_readonly.sql`: counts and md5 fingerprints, no values) were identical before and after every step.
* Owner packs: `privbd_00_preflight_readonly.sql`, `privbd_05_preservation_check_readonly.sql`, `privbd_20_verify_readonly.sql` (31 OK rows on a good install), `privbd_90_rollback.sql`.

## 6. Tested matrix
* Database (`packages/rls-tests/test/employee_private_fields_direct_read.rls.test.ts`, 115 tests): each of the 3 fields for allowed (self, company HR, HR scoped to the employee's country, sysadmin who also holds HR) and denied (sysadmin, Finance, CEO, CTO, manager, other-company HR/CEO, peer, HR scoped to another country, unlinked sysadmin, HR-B plus CEO-A, revoked HR, deactivated HR): direct and wildcard reads refused with `42501`, the checked reader returns the value or nothing, edit rights, denied edits leave the record unchanged, internal functions not executable, definer/search_path/privilege facts, who can read employee audit rows.
* Birthdays (`birthdays_today.rls.test.ts`, 18 tests, injected clock): audience matrix, revoked executive, unlinked, terminated and deactivated viewers, midnight differences (Dubai ahead of Riyadh and Warsaw), 29 February, yesterday and tomorrow, termination today and yesterday, the advance card, public interface shape.
* Gateway (`os-shell-checks/privacy-api-checks.mjs`, real signed-in tokens, no app): 166 checks, 166 pass (direct and wildcard refusal, positive control, checked reader, response keys, no marker in any body).
* Browser: `os-shell-checks/module-checks.mjs` (the five round-3 observations are now acceptance checks; missing fixtures BLOCK). Seeds: `seed/birthdays.sh` verifies the rows it creates and exits 1 on any missing one.
* App: `lib/birthdays/today.test.ts`, `birthdays-today.test.tsx`.

## 7. Local rehearsal (logs `/tmp/p2/rehearsal/*`, in the evidence ZIP)
Upgrade of a populated pre-migration database: apply, idempotent re-apply, rollback, recovery re-apply. Preservation fingerprints identical at every step; verify 31 OK after apply and after recovery; 17 FAIL after rollback (protection absent, as expected) and the preflight then shows the exposure re-opened. Clean install via `build-db.sh`: verify 31 OK.

## 8. Known limits and open items
* Not changed, pre-existing: `guard_employee_self_update` does not cover `date_of_birth`, nationality or gender (a self-edit of DOB through the data API is not blocked by the guard); `has_role` ignores account status (a deactivated HR account can still read employee audit rows; the new reader does check it); country-scoped HR/CEO/CTO cannot see employee rows at all under the company-only row policy.
* `audit_log` rows for employees carry the whole record in their JSON. Their readers are company-wide HR grants only (proved by a test); not changed.
* The previous exposure is documented by the historical Round-3 direct-read run (`/tmp/p2/historical-before.log`, in the evidence ZIP).
* Owner decisions open: apply the migration to the hosted database and when; whether to guard `date_of_birth` in the self-update guard; whether country-scoped HR should see rows.
