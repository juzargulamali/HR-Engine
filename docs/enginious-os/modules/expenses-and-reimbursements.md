# Expenses, reimbursements and their approvals (Round B, rows 117 to 119)

**Status (30 December 2026, Dubai): DRAFT, pull request #153** (`claude/round-b-qa` into the frozen Round A head `abaeda2`, draft PR #152). Both stay drafts. Not merged, not applied to any hosted database, Production unchanged. Sections below describe the corrected version after independent review; it was verified locally with fictional data (including the follow-up on report shares, preparation controls, upload recovery and amounts), and the automatic check results for its exact head are recorded on the pull request, not here.

Source: `supabase/migrations/20270126002900` (entry, routing), `20270126003000` (decisions, money), `20270126003100` (readers, import, reminders); `apps/web/src/app/(app)/reimbursements/`; `apps/web/src/lib/expenses/`, `lib/actions/expenses.ts`, `lib/actions/expense-batch.ts`; `app/api/reimbursements/`; `components/budget/employee-costs.tsx`.

## 1. Model

* One expense is one `reimbursement_claims` row with one line (the payable unit), plus `expense_items` (kind, job, payer, stage, version), `expense_allocations` (parts), `expense_events` (history), `expense_batches` (saved previews), `expense_payments` (direct reimbursement records, each with its own proof file), `expense_evidence` (evidence added after a decision), `expense_settings` (one switch).
* The tables are closed to signed-in and anonymous roles; every read and write goes through the functions below, which check the caller.
* Stages: `draft`, `held_job`, `waiting_confirmation`, `waiting_review`, `waiting_finance`, `waiting_founder`, `cleared`, `returned`, `rejected`, `withdrawn`. The claim status follows: waiting = `submitted`, cleared = `approved`, returned = `draft`, withdrawn = `cancelled`.
* Claims submitted before row 117 keep the older approval route. An older draft is classified by its owner (`expense_classify`) before it can be sent.

## 2. Who checks what

Decided from the facts at decision time (`expense_operational`, `expense_clearers`, `expense_founder_deciders`), not stored as a named approver.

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
| Outside, before or without an approved budget | Goes to one independent authorised approver (`waiting_founder`); a note from Finance cannot authorise it | Finance clears after that |

**Finance independence** (`expense_participants`): the claimant, the person who paid, the recorder, anyone who checked the purpose, identified the job, set or changed the split, a conversion or a project amount, or gave the budget exception cannot give Finance clearance on that expense. Viewing it, or passing it on unchanged, does not count. A later role change does not remove the record of what someone did. The person who checked or prepared it cannot decide the exception either.

**Finance cover** (`expense_set_cover`, `expense_finance_acts`): the ordinary route is the company's Finance role. A CEO or CTO whose role is limited to no company and no country can act as Finance on one expense only when HR or company Finance names them for it, until a stated date; one of them is enough. The title alone gives nothing. It can be removed, it is logged, and it never lets someone act on a case they had a hand in. Cover records no payment and reverses none. When nobody is eligible the item stays and says what is missing.

## 3. Screens and controls

| # | Screen or control | Who | Behind it |
|---|---|---|---|
| EXP-01 | My Reimbursements, `/reimbursements` | Any employee; Finance without an employee record sees the company list only | `expense_list`, `expense_my_queue`, `claim_payroll_positions` |
| EXP-02 | "Waiting for you" card | Whoever the item waits for | `expense_my_queue` |
| EXP-03 | "Add expense" form: Internal company or Project, job (search by name, code or PM), "The job is not listed", receipt, date, amount, currency, purpose, "Goes to", Submit | Employee | `expense_jobs`, `expense_route_preview`, `expense_save`, `expense_submit`, private `receipts` upload |
| EXP-04 | "More options": no-receipt reason, who paid, category, entering for, paper original. Under "Entering for", a PM or Finance also has **Not in the list, or they have left?** with **Find**: exact name or employee number only | Employee; "entering for" where `expense_colleagues` returns people or `expense_can_enter_for_others` is true. A former employee is never listed; only the exact lookup finds them, for Finance or a PM of their company, and the save then needs the PM's own job or company Finance and a date within their employment | `expense_save`, `expense_colleagues` |
| EXP-05 | "My expenses" (status, who it is with, days at step) and "Earlier claims" | Own | `expense_list`; older claims by RLS |
| EXP-06 | Project page "Add expense" (job preselected) | People who see project details | `/reimbursements?project=` |
| EXP-07 | Expense page `/reimbursements/<id>`: status, who, what happens next, blocker, waiting times, details, receipt, parts, "View progress" | Claimant, recorder, Finance, founder; a part's checker sees their part, not the total or (when split) the receipt | `expense_view`, `expense_receipt_path` |
| EXP-08 | Confirm, I paid this / Send back | The payer | `expense_confirm` |
| EXP-09 | Record their confirmation (offline), saying how and when | Recorder or company Finance, when the payer has no sign-in, or has completed their exit (ended, last day passed) with the account deactivated. Whoever records it gives neither the clearance nor the exception on that claim. My queue shows **Record confirmation**; if the recorder can no longer act, company Finance | `expense_confirm_offline` |
| EXP-10 | Approve purpose / Return to fix / Reject (reason needed for the last two) | The purpose checker | `expense_review` |
| EXP-11 | Send to the project manager (unlisted job) | Finance | `expense_route_job` |
| EXP-12 | Clear for payment (with receipt exception, late and duplicate notes), Return, Reject. Outside an approved budget the button reads **Send for an exception decision** (note optional) | Independent Finance or named cover | `expense_finance_decide` |
| EXP-13 | Authorise the exception / Refuse | Independent authorised approver | `expense_founder_decide` |
| EXP-14 | Record or correct the conversion and each project rate. Shown to whoever may prepare the case, also after they have prepared it, and listed under "Waiting for you" as **Record the rate** | Company Finance or named cover, never the claimant or payer | `expense_convert`, `expense_can_prepare`, `expense_rate_missing` |
| EXP-15 | Split across jobs and overhead (parts must equal the total; each part of a divided cost says what it covers on the receipt). Changed parts are checked again; unchanged parts keep their check | Company Finance or named cover (not the claimant or payer), who then cannot clear it | `expense_split` |
| EXP-16 | Record a direct reimbursement: date, amount, reference and a **proof of payment file** (separate from the receipt); the payee is shown. Reverse it (history kept). View proof of payment | Company Finance (not cover), not for their own; reversal by another Finance person. Sends no money | `attachProof`, `expense_record_payment`, `expense_reverse_payment`, `expense_proof_path` |
| EXP-17 | Paper original received | Finance or HR, not the claimant | `expense_record_original` |
| EXP-18 | Name a cover reviewer (purpose check) or Authorise Finance cover (global CEO or CTO, with an end date) | HR or company Finance, never for their own expense | `expense_cover_candidates`, `expense_set_cover` |
| EXP-19 | Reopen for review | Independent Finance only; refused once money is committed | `expense_reopen` |
| EXP-20 | Withdraw | Claimant or recorder, before clearance | `expense_withdraw` |
| EXP-21 | Returned item: fix and resubmit on the same page | Claimant or recorder | `expense_save`, `expense_submit` |
| EXP-22 | Older draft: "What is this for?" then classify | Owner | `expense_classify` |
| EXP-23 | Several receipts or a spreadsheet, `/reimbursements/import`: upload workbook, match columns, shared values, preview, choose receipts, fix or leave out rows, Check again, Send | Employee | `expense_batch_save/get/list`, `expense_matches`, `expense_save`, `expense_submit` |
| EXP-24 | Standard template and workbook read: `GET /api/reimbursements/template`, `POST /api/reimbursements/import` | Signed in | ExcelJS; values only, nothing executed |
| EXP-25 | Approvals page "Expenses" section and My Day links to the exact expense | Whoever it waits for | `expense_my_queue` |
| EXP-26 | "Employee expenses" on the project budget pages: pending, cleared, counted | Finance and budget viewers of the company | `expense_project_costs` |
| EXP-27 | Reminders: after 2 company working days to who can act, after 4 (or nobody able) to HR and Finance, once each. **Off by default, on no schedule** | Service role only | `expense_run_reminders` via `/api/cron/record-reminders` |

| EXP-28 | Add new evidence (on a cleared, rejected or committed expense); Record the review | Claimant, recorder or Finance adds; independent Finance records the outcome. Nothing is paid, unpaid or reopened by adding it | `attachProof`, `expense_add_evidence`, `expense_resolve_evidence` |
| EXP-29 | "I have new evidence: send it again" on a rejected expense | Claimant or recorder | `expense_save` with `linked_claim_id`; the rejection stays; one live linked expense per original |

| EXP-30 | Unused uploads (on My Reimbursements and the import page): files the person uploaded that nothing refers to, older than an hour; Remove these files asks first | Own uploads only | `expense_unused_uploads`, `expense_discard_upload`, the private file store |
| EXP-31 | Discard an unfinished import (saved batch); rows already sent stay, files of the others are checked and removed. Only the version the list showed is discarded: if it changed since, nothing is removed, a message says so and the list is read again | Batch owner | `expense_batch_discard(batch, version)`, `expense_discard_upload` |
| EXP-32 | Reports & Statements, Reimbursements: a split cost shows a reader with only the team relationship the parts they check, labelled "(your part)", or nothing; money that never goes through payroll has its own status filter and total captions | Existing report rights; downloads unchanged | `_rpt_claim_share`, `_rpt_rows`, `rpt_report`; restrictive policies `reimbursement_split_share`, `reimbursement_lines_split_share` |
| EXP-33 | Final expenses, a line paid from an advance: **Which receipt is this?** offers the payer's receipts that cover the whole line, with amount, currency and reference, or **None of these: a separate purchase**. Nothing is preselected; Submit waits for the answer. Changing how or by whom a line was paid, on the line or for the list, clears its answer on the affected lines only. While the receipts cannot be read, a saved link is kept, an unanswered advance line waits for them (Save draft still works) and Try again reads them without leaving the form. Shown only when such a receipt exists. A grouped figure is told to use one line per receipt | The person writing the final expenses (PM) | `expense_advance_receipts`, `pbx_save_actuals_draft`, `expense_actual_link_guard` |
| EXP-34 | **Resolve expense** (queue), then **Reject expense** with a mandatory reason, on a delegated expense waiting for confirmation whose date is now outside the person's employment, where neither the payer nor whoever entered it can act and nothing is paid or on a payroll run. It replaces Record confirmation there. Nothing is automatic; the claimant, receipt, dates and history stay; the claimant can send it again with new evidence once they can sign in | Active Finance of the claim's company with no part in the expense. No title, Finance cover or other company gives it | `expense_stranded`, `expense_resolvers`, `expense_resolve_stranded` (rechecks under lock), rejection by `_exp_end` |

Coverage total: 34 entries (EXP-01 to EXP-34).

### What a purpose checker of one part sees

Lists, the approvals page, the expense page, history notes and notices show only their part: the amount labelled "Your part", their job, what the part covers and who set that from the receipt, and that the receipt is held by Finance. Not the total, the other parts, the receipt file, payment references or proofs.

### Importing several expenses (EXP-23)

* A person, payment method or file name the sheet gives but the screen cannot match stays **pending**, with the sheet's words shown and a control in the row. It is never filled with a default. Shared values fill only blank cells.
* Two different files with one name are both kept; the row says which is its own.
* Each row is checked against the job and person allowed on **its own expense date** (`expense_row_problem`). After an edit the matches, route and permissions are read again by themselves; Send waits for that. Send reads them once more, and if anything differs from what was shown it says so and sends nothing.
* After a lost response the screen reads which rows are already saved and shows them as sent; pressing Send again does not enter them twice. A claim version read back from the server is used for display only: a resend carries only a version this screen's own save returned, so a row changed or returned meanwhile is refused and the row links to the saved expense. A file already uploaded for a row is reused. It is removed only when the row is dropped, given another file or the import is discarded, and nothing refers to it (`expense_discard_upload`).
* Totals use each currency's own decimals (KWD 1.001 + 2.002 = KWD 3.003) and never add currencies together.
* After reloading a saved batch, files not yet sent must be chosen again (they stay on the device).

## 4. Actions that change data

Every action below takes the expense version shown on screen where it has one, and a stale one is refused ("This expense changed since you opened it. Check the current details and decide again."). Retrying a save or send with the same keys does not create a second expense. A change to the amount, date, job, split, conversion or payer asks again for the checks that depended on it; adding a missing receipt keeps the payer's confirmation and the completed checks, replacing one does not. Lateness is recalculated from the first submission against the corrected date.

| Action | Starting stage | Resulting stage | Stop and ask |
|---|---|---|---|
| Save and submit | none, draft, returned | confirmation, review, Finance or held | Missing receipt without reason; possible duplicate |
| Confirm / send back | waiting_confirmation | next step / returned | Never confirm for someone else |
| Review | waiting_review | next step, returned, rejected | A decision: a person's only |
| Finance clear / return / reject | waiting_finance | cleared, waiting_founder (no approved budget to cover it), returned, rejected | A decision: a person's only |
| Founder decide | waiting_founder | cleared or returned | A decision |
| Split, convert, route job | review or Finance stages | re-evaluated; affected checks asked again | |
| Record / reverse direct payment | cleared | cleared (off payroll while recorded) | Money record |
| Reopen | cleared (no money committed) | waiting_finance | Reason required |
| Withdraw | before clearance | withdrawn | |

## 5. Money rules

* One expense can be on payroll **or** recorded as reimbursed directly, never both (`expense_payroll_guard`, `claim_not_owed_reason`). A company card, company bill or cash advance creates no payment to the employee.
* Payroll takes a cleared expense in the company currency at the recorded conversion; the original amount and currency are kept.
* A cost linked into a project's final expenses cannot be entered there a second time (`expense_actual_link_guard`). A final-expenses line paid from an advance is linked only to the receipt the person chooses (EXP-33): project, payer, paid from the advance, a sent or cleared expense, the project's currency (its rate recorded first) and no more than is left of it. Nothing is matched by amount, date or order. An approved budget then holds the approved final expenses plus only what is left of each expense, including the one being decided (`expense_budget_state`). Where an unlinked line of the same amount by the same person exists, Finance is asked why the expense is separate (`expense_actual_matches`).
* Personal money above an advance is entered as its own expense and linked as "Already in an employee claim": it is then paid once, by payroll or direct reimbursement, and project settlement owes nothing more for it.
* A split amount is private to the claimant, whoever entered it, Finance, an exception approver and existing company-wide HR, Finance, CEO or CTO readers. The team relationship shows only the reader's own parts, in the receipt's currency with no made-up conversion, in the report and not at all on the claim tables.
* Reopening a project settlement needs Finance (`pbx_reopen_settlement`, row 118); the executive title alone no longer reopens one.
* All parts of one expense on a project count together against its budget, and two clearances on the same budget take turns. A cost only partly linked into final expenses keeps its remainder counted. No over-budget limit is delegated to Finance anywhere in the system (a policy gap for the owner).
* "Owed" and "paid" come from records: waiting for a payroll run, on a run, sent, reimbursed directly with proof, paid by company card or from an advance, or billed to the company (never called paid; supplier payment is not tracked). An employee's personal excess over an advance is claimed as its own expense for the excess only.
* Late: more than 15 full calendar days after the expense date on the company calendar asks Finance for a review note. It never forfeits the claim.

### The person shown is the person saved (EXP-04)

* A saved claim never changes person: `expense_save` takes the employee from the stored row. The form therefore fixes **Entering for** once a draft exists, or may exist after a lost answer, and offers **Open the saved draft** or **Start a separate entry** (blank, for Myself, new keys; the draft keeps its details and receipt).
* After a lost answer the retry uses the same key and recovers only the same attempt. The database compares what the screen sends with what is stored (`_exp_same`: amount, currency, date, payer, job, purpose, category, reason, person, receipt). Unchanged: a draft is sent once, and a sent expense is reported as sent. Different, returned, rejected or withdrawn: nothing is written or sent, the typed values stay on screen, and **Open the saved expense (new tab)** is offered; the person reads the current version there and sends from it. A version that moved is refused in the same way, with its own wording for a returned expense.
* A search result that arrives after another choice, a changed query or a new entry is ignored; Submit waits for a search in progress; a successful send returns the form to Myself.
* Editing a saved or returned claim names whose it is.

### A payer who has left (EXP-04, EXP-09)

* Eligibility is one function, `expense_offline_payer` (row 117), read at save with the employee and profile rows locked. A suspended account of somebody still employed, an ended employment whose account is still active, or any unclear state is not eligible: that person confirms personally, and nothing is inferred from silence.
* No account or access is restored and nobody is rehired. The employee stays the payee; a direct reimbursement with proof pays them.
* Dates: a cost of a person whose employment has ended must fall within it (`expense_employed_on`, the corrected last day included, and earlier periods closed by a rehire). The job and short-notice rules are unchanged.
* Who records it: the queue, notice and reminder go to the recorder while their account is active (otherwise company Finance). The button and the database also accept company Finance while the recorder is active.
* Exit processing: entry does not wait for it, the former payer's confirmation does (the account must be deactivated).

### The date of a cost against employment (PEOPLE-14, EXP-04, EXP-09)

* One function, `expense_date_problem` (row 117). A date inside a recorded employment period is fine. A scheduled or effective exit that is not cancelled or closed by a rehire limits dates to its last day **even while processing is overdue** and the account is still active. A proposed, cancelled or rehire-closed exit limits nothing. A date in the gap before a rehire is refused. The submission date does not matter: an earlier cost may be reported late.
* Checked at save, preview and import (`expense_job_problem`), at Submit, at every forward stage (trigger `expense_date_guard`), at direct payment, and on payroll lines, run progress and run files (row 118). So an approved correction of the last day also stops an item already in the process. Return, Reject, Withdraw and Finance reopening stay open; the draft, receipt, reason and history are kept.
* After sending, only a date **known** to be outside employment blocks. A person marked as left with no recorded last day still cannot have a new cost saved or sent, but money already cleared stays payable.
* Already paid or sent history is never changed. Finance sees **Check the date** on a cleared item, and the report and claim position say the date is outside employment.
* Stranded delegated expense (EXP-34). All of these must hold when the decision is made: waiting for the payer's confirmation; the date outside employment on the recorded facts (`expense_date_problem`, known facts only); no exit correction pending; the payer cannot confirm (`expense_offline_payer`); whoever entered it has a deactivated account or an ended employment whose last day has passed (`expense_user_gone`); no live direct payment and no payroll line. A missing last day, a proposed correction or a sign-in problem does not qualify. While whoever entered it can act, they return or withdraw it as before. If no independent Finance person exists, the item says so and waits for a System Administrator to give the company's Finance role to another person. A paid item keeps its flag while the mismatch exists (there is no dismiss). Saving a draft without changing its date succeeds; Submit refuses.
* Limits: spreadsheet import does not offer former employees, so their rows are held and are entered on the form. A PM may enter for them only on a job that PM leads (the existing short-notice rule); Finance within its company.


## 6. Limits and open points

* No amount threshold sends a cost to a founder. Without an approved budget to cover it, every project cost goes to one.
* A project's checker sees the receipt only when the cost is not split.
* A job can be chosen for a date the person was on its team, booked or on its site crew (company calendar); the job's manager and Finance may enter it for other dates. Otherwise use "The job is not listed".
* A committed payment is corrected by reversal or a new entry, and later evidence is reviewed; the sent run is never changed.
* Owner check after installation, with fictional people only: enter a cost for a person who has left, record the confirmation, have a different Finance person clear it and record the direct reimbursement; confirm the account stays deactivated.
* No retention period has been decided, so nothing is removed by age: unused files and unfinished imports stay until their owner removes them. In Microsoft-only file mode an unused upload is listed by its stored reference, not its original name.
* Removing an unused file that the store refuses to delete leaves it in place; it is listed again.
* A claim that has not been converted keeps two decimals in the older claim columns; the expense itself keeps the receipt's exact amount and is what screens and reports show. No company currently pays in a three-decimal currency.
* The patched final-expenses save function and the widened check stay if Round B's web build is withdrawn; both are harmless to the older build.
* "A separate purchase" is not stored on the line: it is remembered, for that line and payer, while the page is open and asked again after a reload. The screen requires the answer; the database accepts an unlinked line, which counts it as its own spend and has Finance asked about it at clearance.
* Not verified: removal of an unused upload in Microsoft-only file mode (built on the same removal call as other private files, not run); hosted database, Production, real phones, a hosted scheduler.
