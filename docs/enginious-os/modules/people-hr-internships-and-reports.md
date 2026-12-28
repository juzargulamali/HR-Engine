# Internships, the older Annual Leave figure, Reports & Statements (rows 109 to 111)

Status: LOCAL PROPOSAL (2026-12-28, corrected the same day after review). Not pushed, not merged, not installed on any hosted database, Production not verified. Read from the code at the local branch; browser and database proof used fictional data.

Sources: `supabase/migrations/20270126002100_*` (row 109), `20270126002200_*` (row 110), `20270126002300_*` (row 111); web `app/(app)/employees/[id]/internship-section.tsx`, `employees/new/new-employee-form.tsx`, `app/(app)/reports/`, `app/api/reports/statement/route.ts`, `lib/reports/`, `app/(app)/payroll/[id]/statement-release.tsx`.

## Internships
| Screen or control | Who | Function | Notes |
|---|---|---|---|
| New employee, intern tick: end date, paid, working pattern, note | HR Admin | insert then `ic_register` | supervisor required; a paid intern without a stipend is named, never shown as zero |
| Overview, Internship: extend or change terms (restore access tick) | HR Admin | `ic_amend` | new term version; stale page refused |
| Overview: Finance note on stipend | Finance | `ic_finance_review` | |
| Overview: cutoff with its time zone; link to an optional assessment on the Performance tab | HR Admin, supervisor | existing performance tools | optional; nothing waits for it |
| Overview: recommend extension or conversion | direct supervisor | `ic_recommend` | changes nothing |
| Overview: prepare conversion | HR Admin | `ic_prepare_conversion` | |
| Overview: approve, return, refuse | eligible CEO or CTO, not the preparer | `ic_decide_conversion` | applies once, on the effective date |
| Overview: **Try again** on an approved conversion that could not be put in force | HR Admin | `ic_retry_conversion` | applies once; a repeat says it is already applied; nothing changes while the cause remains |
| Overview: **Return to preparation** on the same | HR Admin | `ic_return_conversion` | approval is withdrawn; HR prepares and an executive decides again |
| Overview: record and verify a Recovery exception after the end | HR Admin, then Finance | `ic_recovery_exception`, `_verify` | records only; pays nothing |
| HR Alerts, group Internships | HR Admin | `ic_queue` | expiring, expired, recommendation, decision, conversion not in force, stipend, exception |
| Scheduled route `/api/cron/employment-changes` | service | `ic_process_due` | answers with `converted`, `expired` and `failed` counts; any failure is HTTP 500 with case ids in the server log only, never database wording; repeat-safe; not activated anywhere |
| Letter template type `internship_certificate` | HR Admin | `ic_certificate_facts` | completed or converted only |

Rules enforced in the database: supervisor cannot be an intern; no business roles; no salary advance or loan (all paths); no discretionary leave; Annual entitlement counts from the employment start and is zero without a mandatory basis; unpaid internships are excluded from payroll; a paid intern is a stipend line; a mid-month conversion from a **paid** internship, and unpaid leave, go to Finance (`payroll_decide_conversion_split`); a mid-month conversion from an **unpaid** internship pays only the salary portion from the conversion date, and a conversion on the 1st has no internship portion; completion uses the existing end of employment; no automatic payout.

`employees.employment_start_date` is not readable by signed-in users (row 55c column list). The Confirm leave balances actions (`lib/actions/leaveBalanceConfirmation.ts`, `readEntitlementException` in `lib/hr/leaveBalanceData.ts`) ask `ic_entitlement_exceptions()` for the one person, HR of the company only; only a database without that function falls back to the hire date. The scheduled accrual read uses the service role and is unchanged.

The paid or unpaid status of a term decides pay already worked, so a later change cannot reprice it (refused with a plain message). A repeated save is accepted as a repeat only when every term that decides something matches. An approved conversion that fails on its date keeps the person's access as approved, stays on the card and under Alerts, and is retried by the daily run.

## Older Annual Leave figure (row 110)
HR alone states how many of an earlier period's days are still in the current balance. Empty is refused; 0 is a figure; whole or half days; the page's balance must still be current. Balance before and after, who, when and why are kept (`employment_periods`). A repeat deducts nothing.

## Reports & Statements (`/reports`)
Ten reports: employee directory, leave, Recovery, attendance, payroll, reimbursements, loans and advances, internship, employment movements, monthly management summary. Filters: period presets and custom dates, company, department, employee, manager, employment type, current or former, status. Screen (30 a page, totals over every matched row), Excel, PDF, print view. All four read one definition (`rpt_statement` and its helpers), so they agree.

How figures are attributed:
* **Money** is totalled by status group and currency: approved not yet on payroll, approved on payroll, waiting for a decision, rejected or cancelled (not payable). Payroll lines of rejected or cancelled runs are not counted as pending.
* **Leave and Recovery** belong to the employment period in which they were recorded; a period's own figures are not repeated in the next one, and days HR moves to the current balance are shown from the date of that correction. An early return counts only once it is applied.
* **Attendance** uses the effective leave range (early return and employment cutoff included) and counts register corrections from the audit log, without their private reason.
* **Attendance exception days** in the summary are the days the attendance statement marks (a presence conflict or a session still open), one per person and date; none shows 0. The statement's "No attendance record" note on a leave day is not counted.
* **Movements and summary** read historical employment periods: one event per start or end, "Internship completed" only for the end that closed the internship, headcount from periods, "Open HR actions" as of today (labelled so), and Not recorded where a figure cannot be derived. Profile shortcuts open the same report with the person selected. The existing headcount and reconciliation CSV downloads stay.

Viewing is scoped in `_rpt_view_levels`; files in `_rpt_export_levels` (narrower): directory HR, founders; leave own, team, HR, founders; Recovery own, HR, founders; attendance own, team, HR, founders; payroll own, Finance, founders; reimbursements and loans Finance, founders; internship and movements HR, founders; summary HR, Finance, founders. **Owner decision still open:** whether HR, Finance or a country executive should download more than this. A System Administrator role alone grants nothing. Each file or print is logged (`report_download_log`); a file is refused above 5,000 rows rather than cut; period at most 1,100 days. Loan repayments are not recorded anywhere, so a loan reads as issued and repaid and outstanding read Not recorded. Recording repayments is deferred to the Finance module (owner, 2026-12-28); download permissions stay as built.

## Statement release
Payroll run page, approved runs only: Finance of the company or a founder releases; never their own; bound to the run version; repeat-safe; a later change shows as Changed since release and the employee keeps the released figures.
