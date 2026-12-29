# Expenses, reimbursements and their approvals (Round B, rows 117 to 119)

**Status (30 December 2026, Dubai): LOCAL PROPOSAL** on branch `claude/batch-4-round-b-expenses`, built on the frozen Round A head `abaeda2` (draft PR #152). Not pushed, no pull request, required CI not run, not applied to any hosted database, Production unchanged. Verified locally only, with fictional data.

Source: `supabase/migrations/20270126002900` (entry, routing), `20270126003000` (decisions, money), `20270126003100` (readers, import, reminders); `apps/web/src/app/(app)/reimbursements/`; `apps/web/src/lib/expenses/`, `lib/actions/expenses.ts`, `lib/actions/expense-batch.ts`; `app/api/reimbursements/`; `components/budget/employee-costs.tsx`.

## 1. Model

* One expense is one `reimbursement_claims` row with one line (the payable unit), plus `expense_items` (kind, job, payer, stage, version), `expense_allocations` (parts), `expense_events` (history), `expense_batches` (saved previews), `expense_payments` (direct reimbursement records), `expense_settings` (one switch).
* The tables are closed to signed-in and anonymous roles; every read and write goes through the functions below, which check the caller.
* Stages: `draft`, `held_job`, `waiting_confirmation`, `waiting_review`, `waiting_finance`, `waiting_founder`, `cleared`, `returned`, `rejected`, `withdrawn`. The claim status follows: waiting = `submitted`, cleared = `approved`, returned = `draft`, withdrawn = `cancelled`.
* Claims submitted before row 117 keep the older approval route. An older draft is classified by its owner (`expense_classify`) before it can be sent.

## 2. Who checks what

Decided from the facts at decision time (`expense_operational`, `expense_clearers`), not stored as a named approver.

| Case | Purpose check | Then |
|---|---|---|
| Project cost | The job's project manager (or the acting one in date) | A Finance person independent of the case |
| Internal company cost | The actual reporting manager | Finance |
| Project manager's own, on their job | None | Finance |
| Project manager on another job | That job's manager | Finance |
| Finance person's own | Reporting manager | Another Finance person |
| CEO or CTO own | None; the existing independent Finance route | Finance |
| Split cost | Each part's own checker (all of them) | Finance, once |
| Personal money, entered by someone else | The payer confirms first; the recorder's own entry counts as their check | Purpose check still needed, then Finance |
| Outside or before an approved budget | Finance records the approval or exception relied on, or sends it to an authorised approver (`waiting_founder`) | |

Never the person who paid, entered or verified it. A CTO is not an automatic Finance backup; only the Finance role counts. When nobody is eligible the item stays and says what is missing.

## 3. Screens and controls

| # | Screen or control | Who | Behind it |
|---|---|---|---|
| EXP-01 | My Reimbursements, `/reimbursements` | Any employee; Finance without an employee record sees the company list only | `expense_list`, `expense_my_queue`, `claim_payroll_positions` |
| EXP-02 | "Waiting for you" card | Whoever the item waits for | `expense_my_queue` |
| EXP-03 | "Add expense" form: Internal company or Project, job (search by name, code or PM), "The job is not listed", receipt, date, amount, currency, purpose, "Goes to", Submit | Employee | `expense_jobs`, `expense_route_preview`, `expense_save`, `expense_submit`, private `receipts` upload |
| EXP-04 | "More options": no-receipt reason, who paid, category, entering for, paper original | Employee; "entering for" only where `expense_colleagues` returns people | `expense_save` |
| EXP-05 | "My expenses" (status, who it is with, days at step) and "Earlier claims" | Own | `expense_list`; older claims by RLS |
| EXP-06 | Project page "Add expense" (job preselected) | People who see project details | `/reimbursements?project=` |
| EXP-07 | Expense page `/reimbursements/<id>`: status, who, what happens next, blocker, waiting times, details, receipt, parts, "View progress" | Claimant, recorder, Finance, founder; a part's checker sees their part, not the total or (when split) the receipt | `expense_view`, `expense_receipt_path` |
| EXP-08 | Confirm, I paid this / Send back | The payer | `expense_confirm` |
| EXP-09 | Record their confirmation (offline) | Recorder, when the payer cannot sign in | `expense_confirm_offline` |
| EXP-10 | Approve purpose / Return to fix / Reject (reason needed for the last two) | The purpose checker | `expense_review` |
| EXP-11 | Send to the project manager (unlisted job) | Finance | `expense_route_job` |
| EXP-12 | Clear for payment (with receipt exception, late, budget and duplicate notes), Return, Reject, send beyond authority | Independent Finance | `expense_finance_decide` |
| EXP-13 | Authorise the exception / Refuse | Independent authorised approver | `expense_founder_decide` |
| EXP-14 | Record the conversion; per-project rate | Independent Finance | `expense_convert` |
| EXP-15 | Split across jobs and overhead (parts must equal the total) | Independent Finance | `expense_split` |
| EXP-16 | Record a direct reimbursement; Reverse it | Finance, not for their own; reversal by another Finance person. Sends no money | `expense_record_payment`, `expense_reverse_payment` |
| EXP-17 | Paper original received | Finance or HR, not the claimant | `expense_record_original` |
| EXP-18 | Name a cover reviewer | HR or Finance | `expense_cover_candidates`, `expense_set_cover` |
| EXP-19 | Reopen for review | Independent Finance only; refused once money is committed | `expense_reopen` |
| EXP-20 | Withdraw | Claimant or recorder, before clearance | `expense_withdraw` |
| EXP-21 | Returned item: fix and resubmit on the same page | Claimant or recorder | `expense_save`, `expense_submit` |
| EXP-22 | Older draft: "What is this for?" then classify | Owner | `expense_classify` |
| EXP-23 | Several receipts or a spreadsheet, `/reimbursements/import`: upload workbook, match columns, shared values, preview, choose receipts, fix or leave out rows, Check again, Send | Employee | `expense_batch_save/get/list`, `expense_matches`, `expense_save`, `expense_submit` |
| EXP-24 | Standard template and workbook read: `GET /api/reimbursements/template`, `POST /api/reimbursements/import` | Signed in | ExcelJS; values only, nothing executed |
| EXP-25 | Approvals page "Expenses" section and My Day links to the exact expense | Whoever it waits for | `expense_my_queue` |
| EXP-26 | "Employee expenses" on the project budget pages: pending, cleared, counted | Finance and budget viewers of the company | `expense_project_costs` |
| EXP-27 | Reminders: after 2 company working days to who can act, after 4 (or nobody able) to HR and Finance, once each. **Off by default, on no schedule** | Service role only | `expense_run_reminders` via `/api/cron/record-reminders` |

Coverage total: 27 entries (EXP-01 to EXP-27).

## 4. Actions that change data

Every action below takes the expense version shown on screen where it has one, and a stale one is refused ("This expense changed since you opened it"). Retrying a save or send with the same keys does not create a second expense.

| Action | Starting stage | Resulting stage | Stop and ask |
|---|---|---|---|
| Save and submit | none, draft, returned | confirmation, review, Finance or held | Missing receipt without reason; possible duplicate |
| Confirm / send back | waiting_confirmation | next step / returned | Never confirm for someone else |
| Review | waiting_review | next step, returned, rejected | A decision: a person's only |
| Finance clear / return / reject | waiting_finance | cleared, waiting_founder, returned, rejected | A decision: a person's only |
| Founder decide | waiting_founder | cleared or returned | A decision |
| Split, convert, route job | review or Finance stages | re-evaluated; affected checks asked again | |
| Record / reverse direct payment | cleared | cleared (off payroll while recorded) | Money record |
| Reopen | cleared (no money committed) | waiting_finance | Reason required |
| Withdraw | before clearance | withdrawn | |

## 5. Money rules

* One expense can be on payroll **or** recorded as reimbursed directly, never both (`expense_payroll_guard`, `claim_not_owed_reason`). A company card, company bill or cash advance creates no payment to the employee.
* Payroll takes a cleared expense in the company currency at the recorded conversion; the original amount and currency are kept.
* A cost linked into a project's final expenses cannot be entered there a second time (`expense_actual_link_guard`).
* Reopening a project settlement needs Finance (`pbx_reopen_settlement`, row 118); the executive title alone no longer reopens one.
* Late: more than 15 full calendar days after the expense date on the company calendar asks Finance for a review note. It never forfeits the claim.

## 6. Limits and open points

* No amount threshold sends a cost to a founder; Finance chooses to.
* A project's checker sees the receipt only when the cost is not split.
* Direct reimbursement proof is the required reference; no proof file is uploaded.
* A committed payment is corrected by reversal or a new entry; there is no "corrects" link.
* A job can be chosen only for expense dates on or after the person joined its team or was booked there; otherwise use "The job is not listed". The import preview does not check this; the send refuses with a message.
* After reloading a batch, receipt files for unsent rows must be chosen again. A file uploaded for a row that was never sent is not removed.
* Not verified: hosted database, Production, real phones, a hosted scheduler.
