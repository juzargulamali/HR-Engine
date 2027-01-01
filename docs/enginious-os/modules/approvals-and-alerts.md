# Approvals and Alerts: module reference

**Status: LOCAL CANDIDATE** (branch `claude/approvals-alerts-operational-simplification` from `main` `d035b26c`). Not pushed, no pull request, required CI not run, migrations rows 128 to 131 not applied to any hosted database, Production unchanged. Written against the code on the branch.

## 1. Screens and controls

| # | Screen or control | Who sees it | What it does | Code |
|---|---|---|---|---|
| AP-01 | Approvals tabs: For me, Waiting on others, My requests, Reviewed | Everyone signed in | `/approvals?tab=waiting\|mine\|reviewed` | `approvals/views.tsx` |
| AP-02 | For me: count line and Review next | Everyone | One entry per task this person can do now; the menu entry and My Day use the same list | `approvals/my-actions.ts`, `lib/approvals/pending.ts` |
| AP-03 | Finish times to check (Approve, Return, Apply now) | The HR employee's reporting manager, or a CEO or CTO for all companies when the manager cannot act | `hr_self_clock_decide`, `hr_self_clock_finish` | `approvals/simplification-sections.tsx` |
| AP-04 | Delayed leave you can decide (Approve, Reject, with what was confirmed) | HR Admin of the company, not the applicant | `leave_hr_direct_decide` | same |
| AP-05 | Move to the other CEO or CTO | HR Admin or CEO/CTO who is neither the employee nor the new approver; only the sole HR employee's own leave, and only when due or the present approver cannot act | `leave_founder_cover` | same |
| AP-06 | Expense approvals and payments: Confirm purpose and approve | A CEO or CTO for all companies who is the Finance claimant's reporting manager | `expense_founder_clear` | same |
| AP-07 | Confirm payment; reconcile (It was paid / It was not paid) | The same approver; independent Finance only when the approver cannot confirm | `expense_direct_confirm`, `expense_direct_reconcile` | same |
| AP-08 | Recovery card: Verify & Approve | A reviewer who may both verify the hours and decide | `recovery_verify_and_approve` (two audit events, one transaction) | `recovery-credit-decision-form.tsx` |
| AP-09 | Waiting on others | Company HR (leave, Recovery Leave, timesheets, letters, older claims, expenses); HR, Finance or CEO/CTO (payroll); Finance (older claims, expenses); CEO/CTO and preparers (pay changes). No buttons for someone else's step, no amounts on the oversight rows, nothing the viewer asked for or can decide | Who has it now, what is needed, how long at this step | `views.tsx` `WaitingView`; `approvals_oversight` (row 131), `leave_manager_steps_waiting`, `pay_change_steps`, `expense_direct_list` |
| AP-10 | Attendance: Your finish time (propose, status) | An HR Admin with an open shift of their own | `hr_self_clock_propose` | `attendance/own-finish-panel.tsx` |
| AP-11 | Expense claim page: Payment card (Pay directly instead, Record proof, Replace the proof, It was not paid, Confirm payment) | Claimant; the approver; independent Finance | `expense_direct_reserve/proof/release/confirm/reconcile` | `reimbursements/[id]/direct-payment.tsx` |
| AL-01 | Alerts: Review (popover, bottom sheet on a phone) | HR Admin | One incident: person, shift, both dates, hours, corrections, what is still open, the actions this viewer may take; opening it writes nothing; Escape returns focus | `alerts/incident-dialog.tsx`, `incident.tsx`; `recovery_alert_incidents` |
| AL-02 | Move N resolved alerts to history | HR Admin of the company | `recovery_alerts_reconcile(company, true)`; safe to repeat | `alerts/page.tsx` |
| AL-03 | Review in the register / Open the full record | HR Admin | The register on the exact company, date and employee, unfiltered | `lib/hr/queue.ts` |
| AL-04 | Changes to records: Request a change | The affected employee | The existing concern route; once answered, "Ask HR" and the outcome stays | `approvals/round-a-sections.tsx` |

## 2. Routing table

| Request | Normal actor | Exceptions | Intervention | Timing | Evidence | Result | Recovery |
|---|---|---|---|---|---|---|---|
| HR employee's own missed finish time | Reporting manager | Manager cannot act: CEO or CTO for all companies. Nobody: refused, HR names a manager | None | On sending | Exact time and reason | Applied once, Recovery recalculated, one private notice to the employee | Changed shift: superseded. Refused by another safeguard: approved, not applied, "Apply now" after it clears |
| Ordinary missed finish time | HR Admin closes it (unchanged) | Own shift refused | | | Reason | Closure; hours still need verification | |
| Hours check before Recovery Leave | HR Admin (never their own) | Sole HR employee's case: their reporting manager | | | What was checked | Verified; Verify & Approve records both together | A verified, applied time that earns nothing closes its own review; other flags stay |
| Ordinary leave | Reporting manager | Advance Annual, probation, more than 7 calendar days late, Recovery over limit: manager confirms facts, HR decides | Independent HR may decide directly | Reminder after 2 working days, overdue after 4 (1 when urgent); no calendar: repair route, no date assumed | Team cover or actual absence | First valid decision wins; nothing automatic | Reload |
| Sole HR employee's own leave | Reporting manager who is CEO or CTO for all companies: one decision | Manager unavailable or overdue: moved once to the other CEO or CTO by an authorised person who is neither | Request-specific move | Same as above | Reason | Elapsed time kept | If nobody can move it, it stays held and says so |
| Title and salary, or salary | HR prepares; CEO or CTO authorises where required; a different company Finance holder checks | Preparer, employee and authoriser cannot check | | | Exact terms | Applied on the effective date | Withdraw, decline, stale version refused |
| Finance employee's own straightforward expense | Their reporting manager who is CEO or CTO for all companies | Anything not straightforward: ordinary reviewer and Finance | | | Figures and receipt | Purpose and financial approval in one step, stored as two | Any change to the claim voids it |
| Payment of that claim | Payroll (default) | Direct: reserve, claimant pays, records reference and proof, approver confirms | Approver cannot confirm: independent Finance reconciles | | Proof of payment | One payment, claim closed | Proof alone never closes; a possibly paid claim never returns to payroll silently |
| Acknowledged working-time alert | HR Admin | | Move to history only when the source proves it resolved | | The exact period | Audited, status `obsolete` | Open shift, running period, missing check, pending credit, correction or unmatched: stays, with the resolver named |

## 3. Who can act (enforced in the database)

Rows 128 to 131 check eligibility inside each function; the screens only draw what those readers return. No new role and no new privilege. HR Admin alone is not offered the Finance pay check. A failed read says it could not load.

## 4. Proof and gaps

* Database: `packages/rls-tests/test/approvals_alerts_simplification.rls.test.ts`, `approvals_alerts_upgrade.rls.test.ts`.
* Browser (local stack, separate signed-in people): `apps/web/os-shell-checks/approvals-alerts-flow.mjs` with `seed/approvals-alerts.sh`.
* Not checked: a screen reader, Firefox, WebKit, Safari, physical phones, measured contrast of the new controls, hosted behaviour and speed. The Move to history button was not pressed in the browser (proven in the database tests). Reconcile of a direct payment by independent Finance was not driven in the browser.
* Alerts list is limited to the newest 300 alerts.
* Waiting on others does not list commercial approvals, Sales handovers, project assignments, equipment work or record-change confirmations; those stay on their own screens. The older decision cards under For me keep their existing detail: completed and next steps were not added to every one of them.
* Project-lead confirmations and removal of temporary cover are unchanged; removal is a step in the administrator's handover, not an automatic reminder.
