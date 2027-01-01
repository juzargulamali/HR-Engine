# People & HR: workflows

**Status.** Written for **People & HR Phase 1** on branch `feat/people-hr-phase1`: a draft pull request, **not merged**, hosted migration `20270115000100` **applied by the owner (owner-confirmed, not seen by Claude)**, Production not deployed from this branch. Required CI: first run recorded on the pull request (not part of this file). Verified locally on the isolated stack only (20 of 20 steps passed (run before the migration was renamed and the cron route added to the proxy list; the rename changes no behaviour)); nothing hosted, no real phone.

**Status, HR Batch 1 (sections 14 to 22, at the end of this file).** Local only on branch `claude/session-c-hr-batch-1` (base `main` `9f080284`): not pushed, no pull request, not merged, required CI not run, not applied to any hosted database, not deployed. No workflow there was driven in a browser (`Unverified`).

The module's shared facts, roles, database and enforcement are in [`people-hr.md`](./people-hr.md). Every screen and part is in [`people-hr-coverage-index.md`](./people-hr-coverage-index.md), every data-changing action in [`people-hr-action-catalogue.md`](./people-hr-action-catalogue.md). This file is each workflow, step by step, with what the screen fills in so nothing is typed twice.

Evidence labels: `Flow` = `apps/web/os-shell-checks/people-hr-phase1-flow.mjs` (seed `seed/people-hr.sh`), driven signed in at 390 px; `RLS` = `packages/rls-tests/test/people-hr-phase1.rls.test.ts`; `Code` = unit or component tests only.

## 1. What every workflow shares

| Fact | How it works | Evidence |
|---|---|---|
| The employee and company are never retyped | Every setup step, flag and renewal link carries the employee in the address (`/employees/<id>?tab=…`) and the form names them at the top ("For Name · Company"). The company comes from the employee record on the server, never from the form | `Flow` |
| Where a link lands | `tab` picks the tab; `step` the setup step (`contract`, `pay`, `documents`, `opening-balances`, `account`, `job`); `add` a document type; `renew=1&docId=` a renewal; `change=salary` or `job` the lead of the change form | `Flow`; `Code` (`focus.test`) |
| Leave and resume | Nothing is held in the browser. What remains is worked out from the saved records each time the profile opens, on any device | `Flow` (leave midway, resume the same record) |
| A repeated click or a retry | Create: the same form id reaches the same employee. Documents: the one-time submission id returns the row already made. Opening balances: a second post is refused. Job and pay: one transaction, so a retry after "Nothing was saved" is safe and after "Saved" is a visible duplicate the person can see in History | `Flow`; `RLS` |
| What a person who cannot see a part is told | The part is not drawn. A step or flag whose records the viewer cannot read is hidden, never "to do" | `Flow` (line manager, employee) |
| A failed read | The page says "Could not load …" with a retry link; it never draws an empty list | `Code` (`failed-reads-hr-lists.test.tsx`) |
| Optional help | Explanations sit under the existing circled **i** (`InfoHint`): Needs attention, Date of birth, Opening balances, Account and access. They are optional; the effect of saving is also written beside each action | `Code` |
| Phone layout | Stacked rows (the list's `Table stack`), inputs 44 px high, one primary action per step, header that wraps, no horizontal scroll at 390 px | `Flow` (checked on the directory, where a 5 px overflow was found and fixed; the forms were read at 390 px in the screenshots, not measured) |

## 2. Find a person (directory)

1. Open **Employees** (`/employees`). HR Admins see everyone they administer.
2. Type a name or an employee number. Several words narrow it (each word may match the first name, last name or number).
3. Use **Company** (when you administer more than one) and **Status**.
4. Press a flag under **Needs attention** to land on the exact tab or form, or press the name to open the profile.
5. The profile's back link returns to the same search, filters and page.

Evidence: `Flow` (number search, name search, filters survive a trip to a profile and back; Add employee visible at phone width).

## 3. Add an employee

Route `/employees/new`, action `createEmployee`. HR Admin of the company only; the company list is filtered the same way.

| Step | What the screen does | What is not retyped |
|---|---|---|
| 1. Choose the company | Nothing else is asked yet ("Choose the company first. Its country and currency are used for this employee.") | Country, currency |
| 2. Defaults appear | The company's country and currency are shown. A company with no country asks for the employee's country in place; a company with no default currency says so and asks for one only if pay is entered | Country, currency |
| 3. Identity and job | First and last name, hire date (required); date of birth, job title, department (the company's list), manager (search by name or number). **No employee number is typed**: the form says it is assigned automatically when you save: the lowest free number from a pool of numbers of old test accounts first, then the one series shared by every company | Company, country, employee number |
| 4. Contract and pay (optional) | Contract type ("Add later" is the empty choice); the start is the hire date unless changed; basic salary, others, currency (the company's) | Hire date, currency |
| 5. Opening balances (optional) | Annual leave days, comp days earned to date; a note under the circled i says they are for a mid-year hire or a transfer and are recorded once | Hire date |
| 6. Save | The profile **Overview** opens ("Employee created. Finish setup below.") with the checklist | |

**Prefilled by company (fixtures; fictional data):**

| Company | Country used | Currency suggested | Document types offered first |
|---|---|---|---|
| Enginious Local AE | United Arab Emirates (AE) | AED | Emirates ID, Visa, Labor card |
| Enginious Local SA | Saudi Arabia (SA) | SAR | Iqama, Visa |
| Enginious Local PL | Poland (PL) | PLN | PESEL (no expiry date asked) |
| Enginious Local NC | AE | none on record: asked in place | as AE |

**When something goes wrong:**

* *The employee number could not be assigned* — not expected (the database skips every reserved number, in every company); if two saves ever raced for one, nothing was saved and sending again takes the next number.
* *Correcting or entering a number by hand* (an HR Admin or the owner through the database; no screen edits a number) — a number reserved for another employee, in any company, is refused with "Employee number E002 is reserved for another employee (current, removed or former), in this or another company." and nothing is saved. Restoring or rehiring the same record keeps its number; an ignored test record brought back onto a number now held by someone else is refused the same way.
* *Sent twice, or retried after a lost answer* — the same record opens; nothing else is written.
* *Contract, pay or balances could not be saved after the person was created* — the profile opens on the first step still to do with a sentence naming what was not saved ("contract", "pay", "balances"); the person exists once.
* *No access* — "You cannot add employees to this company."

Evidence: `Flow` (company first, three countries, a missing currency, a double click creates one record, Saudi and Polish records saved with their company's country and currency); `Code` (`new-employee-form.test.tsx`, `employeeOnboarding` tests).

## 4. Resume setup on the profile

Open the person (from the directory flag, the link in an earlier message, or search). The **Setup** card on the Overview lists the steps; each has one button. The step is Done when its record exists; Optional never counts as unfinished; a leaver or removed record says Not applicable.

| Step | Button | The form opens with | Saving |
|---|---|---|---|
| Contract | Add contract | Employment tab, employee and company named, start date = hire date | Adds contract version 1 |
| Compensation | Add salary | the one change form with pay first, effective date = hire date, currency = the company's | Records the first salary; no job title needed |
| Documents | Add document | Documents tab, Add document open, type list led by the employee's country | See section 6 |
| Opening balances (optional) | Record opening balances | Leave tab, form with the person named | Section 7 |
| Account invitation | Open People & Access or Link an account | the person already chosen | Section 9 |

Evidence: `Flow` (each step opened and completed in turn; the checklist after them shows only the account step to do); `Code` (`setup.test`, `profile-pieces.test.tsx`).

## 5. Change a job title or pay

Employment tab → **Change job or pay**, or Compensation → **Change salary** (the same form, pay first).

1. The top of the form names the person and company and shows the **current** job title and pay.
2. Enter the new title and/or pay. Leave blank what is not changing. Enter the **date it takes effect**.
3. Read the sentence beside the button: "Applied now" (today or earlier) or "Scheduled: nothing changes until <date>".
4. Save. Title and pay are saved together or not at all. The answer says "Saved" with the effect, or "Nothing was saved" with the reason.
5. Check **Current terms**, **Scheduled changes** and **History**.

Rules: a date before the hire date is refused; "Nothing changed" is refused; Finance can change pay only, dated today or earlier; scheduling and the job title are HR Admin's. The date that counts as "today" is the employee's own country's calendar day, decided by the database. Allowances you did not edit (housing, transport and the rest) are kept; only Others is edited. A scheduled change is put in force by the daily job on its date; until then payroll and every reader keep the current pay. If pay changed after the change was scheduled, the job does **not** apply it: the row is marked **Held for review** with the reason, and an HR Admin cancels it and records the change again from the current pay. The job is registered in `apps/web/vercel.json` (the Production Root Directory) and its route is public-with-secret; whether the hosted scheduler runs it is the owner's decision (see `people-hr.md` 4.5): after the date has passed, check **Current terms** and tell the database owner if the change is still under Scheduled changes without a *Held* label (the staff guidance says: tell your System Administrator).

Evidence: `Flow` (a change dated today applied, one dated later scheduled and nothing moved, before the hire date refused; Change salary shortcut; Finance pay-only); `RLS` (the transaction, the refusals, the daily applier); `Code` (`changes.test`, `change-employment-form.test.tsx`).

## 6. Add or renew a document

Documents tab → **Add document**, or **Renew** beside a document that has an expiry date, or a setup step or a flag.

1. Choose the type (the employee's country's usual ones first). The fields change with the type: an identity document asks for its number (file optional); a Visa or Labor card requires a file and an expiry date; a Certificate or Other document requires a file; PESEL asks for no expiry date.
2. For a **renewal** the type is chosen and locked, the earlier number is copied, and the form says so. The earlier document stays in the history.
3. Save. Identity documents are visible only to the person and their HR Admin; View / Download opens a five-minute link.

Errors are written beside the field ("Attach the Visa file.", "Enter the Passport expiry date."). The daily job still moves an employee document valid → expiring soon → expired; the list says each state in words.

Evidence: `Flow` (documents step, type decides fields, a Visa needs its file, renewal keeps the earlier document); `Code` (`document-types.test`, `add-document-form.test.tsx`, `documents-list`).

## 7. Confirm leave balances (was Record opening balances; draft PR, number pending; not merged)

HR Admin of the employee's company only. Reference: [`people-hr.md`](./people-hr.md) section 21; owner activation of the jobs: `docs/leave-automation-activation.md`. Evidence: `Code` (component, action and route tests with labelled mocks); `RLS` (`leave_balance_confirmation.rls.test.ts`, `leave_automation_batches.rls.test.ts`, `lv_cron_automation.rls.test.ts`, fictional data); browser flow: local production build; `apps/web/os-shell-checks/leave-balance-confirmation-flow.mjs` 14 of 14 steps passed (onboarding Confirm 0 and 0 at 390 px touch; profile confirm and superseding correction at 1280 px desktop and at 390 px touch; persistence after refresh; Leave card; directory filter; Approvals loads). The older `people-hr-phase1-flow.mjs` was patched for the retired opening-balances step but 9 of its 20 steps still failed on this run (several unrelated to balances; Unverified whether they also fail on main), so it is not a pass (the older `people-hr-phase1-flow.mjs` still drives the deleted form and is out of date).

1. **Find who is waiting.** Employees, Leave balances filter Pending (or Needs review). Each row shows Pending / Confirmed / Needs review; the indicator opens the person's Leave tab with the card open. There is no confirm-everyone button.
2. **A new starter.** Add employee (the form has no balance fields; it says balances are confirmed afterwards). On the profile, Leave tab, **Confirm leave balances**: press **Confirm 0 and 0 for a new starter**, press Preview, tick the box, press **Confirm leave balances**. The entitlement due on the joining date under the country's policy is granted by the confirmation itself; nothing accrues before the hire date.
3. **An existing person.** Type the **Annual Leave days remaining** and **Recovery Leave days remaining** the person has through the date shown (today in their own calendar by default). Blank means not confirmed; 0 confirms zero. For an earlier date the form only goes on when it can be rebuilt reliably; otherwise it says to confirm today's figure. If the Recovery figure is above what is spendable now, give each part's earned or expiry date (they must add up exactly) or tick "I have no dates".
4. **Preview.** Shows current amount, your figure, the exact signed difference, the date and the balance afterwards, the days already deducted for approved future leave (not subtracted again), pending requests (not counted), exceptions and what automation does next. Do not approve a real leave request to test this.
5. **Confirm.** Give a reason when asked (always for a correction), tick the box, press **Confirm leave balances**. If something changed meanwhile the form says so and reloads the latest balances, keeping your figures: preview and confirm again.
6. **Correct a mistake.** Open the same card and confirm the right figure with a reason; the earlier confirmation is kept under Earlier confirmations and only the new difference is posted.
7. **Unclassified Recovery days.** When dates are found, **Classify these days** (once per credit; the balance does not change).

Stop and ask: a refusal from the database is shown in words; do not retry with different numbers to get past it. A reduction the form cannot match to one credit goes through the Recovery credit reduction approval.

## 8. Insurance, loans and performance

* **Insurance & Loans.** Active records with a review sentence (Active / expires in N days / expired, and who renews: an HR Admin). The add forms are the existing ones, now headed "For <employee> · <company>".
* **Performance.** Open goals, appraisal states and a **who acts next** list: ratings the reporting manager still owes, drafts the manager or an HR Admin submits, appraisals waiting for the employee to acknowledge. The existing goal and appraisal forms are unchanged.

Evidence: `Code` (`performanceNextSteps`, `policyReview`, form context tests). Not re-run in the browser flow.

## 9. Account invitation and access (People & Access)

1. On the Overview, the card **Account, HR roles and module access** says which company and modules a change there affects and whether a login is linked.
2. **Open People & Access** lands on this person (`?person=u:<userId>` with a login, `e:<employeeId>` without).
3. A System Administrator invites; an HR Admin links an account that exists (the Link an account control on the Overview). Changes to access are made, confirmed and named (company and module) in People & Access.
4. Saving employment details never changes an invitation or a grant, and the reverse.

Evidence: `Flow` (card text, link target, the Sales, Projects, Operations, Inventory, Finance and HR grants unchanged after employment saves).

## 10. Remove or restore a person

On the profile, **Remove** or **Restore** (HR Admin of the company). Removed records appear in the directory only under **Show deleted** and every setup step reads Not applicable. Removal is made on the profile, not from a row of the list.

## 10a. Work through the HR queue (Phase 2)

1. **Open Alerts** (`/alerts`). The queue has Needs action, Due soon and Acknowledged. Narrow it by company, type or name; the filters are in the address.
2. **Press the one button on a row.** It opens the exact record with the person and company already chosen: the renewal form for that document (number prefilled), the Employment tab for a contract or probation, the register on that company and date with the person's row open for an attendance exception, the review screen for an AI suggestion.
3. **Fix the original record there.** Renew the document; record the contract change; correct the attendance day with Edit in the register, or verify the recovery window. Nothing is edited in the queue.
4. **Go back** with the Alerts link at the top of the record: the same company, type and view are restored. A fixed item is gone from Alerts, the profile's Next actions and My Day on the next load.
5. **If it cannot be fixed yet**, an HR Admin presses **Mark as seen** (optional note). The item moves to Acknowledged and stays, with its link and a line saying it is still open, until the record is fixed. A renewal that changes the date makes it a new item.
6. **If someone else must act**, the row says who ("HR Admin of <company>"); a CEO or CTO sees the row and has no Mark as seen.
7. **If a part could not be read**, the page names it and offers Try again. It never says nothing needs attention after a failed read.

**Attendance register.** Open `/attendance`. It leads with Needs review. A day with nothing recorded says No record on a working day and Rest day on a rest day or public holiday; Absent only when recorded as absent; live clock status is its own column. **Profile tabs.** Leave leads with balances and Pending requests (each linking to its row in Approvals for someone who can decide); Attendance leads with Needs review and the days concerned.

## 10b. Onboarding a new employee end to end (PR #108, merged as `18fb95d`)

1. **Add employee** (HR Admin of the company). You land on `/employees/<id>/onboarding`.
2. **Complete profile**, then **Invite**: an HR Admin of the employee's company (or an unrestricted System Administrator) invites and links the login in one step; an existing account for the address is linked, never invited twice.
3. **HR roles**: the same HR Admin gives **Employee** and **Reporting Manager** (either or both) for that company. HR Admin, Finance, CEO, CTO and System Administrator stay with an unrestricted System Administrator; each line says who can apply it.
4. **Module access**: record the plan (it grants nothing). A founder or access manager of the module applies it; the review shows the exact grant pending and who can apply it.
5. **Review and apply**: tick the confirmation. Each item is applied by someone allowed to; the rest show who must. Retry any time: the employee, invitation, roles and grants already made are reused, and nobody repeats a step.

Evidence: `onboarding.test.ts`, `onboarding-plan.rls.test.ts`, `onboarding-delegation.rls.test.ts`, `employees/[id]/onboarding/page.test.tsx`.

## 10c. Attach a file, and upload sizes

Document, insurance and receipt files go from the browser straight to private storage: PDF, JPEG, PNG or WebP, up to 10 MB. An identity document saved without a scan shows **Attach file**; the scan is added to the same row. Evidence: `hrUploads.test.ts`, `employeeDocuments.test.ts`, `attach-identity-file.test.tsx`, `people-hr-uploads.rls.test.ts`.

## 10d. Correct a mistaken pay record

Compensation tab → history → **Correct pay record** → old and new values, reason → save. Original kept in audit; impacted approved payroll runs or final settlements are flagged, never changed. Update pay is unchanged. Evidence: `people-hr-pay-correction.rls.test.ts`, `payCorrection.test.ts`.

## 10e. One-time pre-launch cleanup (owner only; PR #108, merged as `18fb95d`; run once on the night of 16 to 17 November 2026, no rerun needed)

Run once before go-live, by the owner, in the Production SQL editor; never automatic and never a migration. (1) `prelaunch_cleanup_00_audit_readonly.sql`: set the cutoff, read the counts by company, type and status, and note the **E. TOTAL** row. (2) `prelaunch_cleanup_05_impact_readonly.sql`: information on approved requests that touched a balance, comp-off credit, attendance record or payroll export; they are left untouched. (3) `prelaunch_cleanup_10_cleanup.sql`: set the cutoff, type the audit's total as the EXPECTED TOTAL, and your own user id; run. (4) `prelaunch_cleanup_20_verify_readonly.sql`: every row OK. It cancels outstanding leave applications and Recovery Leave / comp-off requests, closes their pending approval steps and acknowledges the related alerts and attendance exceptions (they stay visible under Acknowledged). **Approved requests, balances, attendance history and payroll are never changed; there is no reversal option.** Evidence: `prelaunch-cleanup.rls.test.ts`.

## 11. Staff guidance written for these workflows

Five published topics in [`../staff-guidance/people.md`](../staff-guidance/people.md): add an employee; finish a new employee's remaining steps; change someone's job title or pay; add or renew a document; find someone's account and module access. They use the screens' own words and carry no record data. *(That count is Phase 1's. Later changes added more; the HR Batch 1 topics, local and not merged, are listed in `people-hr-coverage-index.md` section 10 and in `jarvis.md` section 18.5.)*

## 12. Real-phone checklist for HR (for the owner's own phone; not run by Claude)

On a phone, signed in as an HR Admin of one company, with **fictional** people only. **Preview shares Production data**: the steps marked WRITES create real rows. Do them with a clearly fictional name and remove the person afterwards (Remove on the profile).

1. Open **Employees**. Search by an employee number, then by a name. *Add employee* is visible without scrolling sideways.
2. Open a person, then press back: the search and filters are as you left them.
3. **WRITES** Press *Add employee*. Nothing but the company is asked. Choose a company: its country and currency appear. Fill name, number, hire date only. Press save **twice quickly**: one person, and their profile opens with the list of what is left.
4. Leave the page (open Employees, then come back through the *Needs attention* flag on the new person). The same person, the same list.
5. **WRITES** Press *Add contract*: the person and company are named, the start is the hire date. Save: the step is Done.
6. **WRITES** Press *Add salary*: date is the hire date, currency the company's. Save: Done.
7. **WRITES** Press *Add document*: the type list leads with your country's. Pick Visa: it asks for a file and an expiry date beside the fields. Add a photo as the file. Then *Renew* it: the type is locked and the earlier one stays listed.
8. **WRITES** Change job or pay: enter a new pay with a date next month: it says *Scheduled* and the current pay does not change.
9. Open the person as yourself on a second device: the same list. Open *People & Access* from the card: the person is chosen and the company and module are named.
10. Check nothing needs sideways scrolling, every button can be pressed with a thumb, and the circled **i** opens its text on touch and with the keyboard.
11. Remove the fictional person.

## 13. Stop and ask

* A person who cannot see Compensation or Documents is **not** shown a "to do" for them; ask an HR Admin.
* *History (the first Phase 1 text, superseded):* "There is no screen to cancel or edit a scheduled change in Phase 1". A scheduled or held change can now be cancelled by an HR Admin on the Employment tab (`people.employment.cancel` in the action catalogue, section 1; `people-hr.md` section 11 item 6); it still cannot be edited in place.
* Anything about invitations, resets or module access: People & Access, by a System Administrator or the people who manage it.

## HR Batch 1 workflows (sections 14 to 22; LOCAL ONLY: branch `claude/session-c-hr-batch-1` on `main` `9f080284`; not pushed, no pull request, not merged, required CI not run, not applied to any hosted database, not deployed)

Reference: [`people-hr.md`](./people-hr.md) section 22 (screens, functions, who is permitted and where it is enforced). Actions: [`people-hr-action-catalogue.md`](./people-hr-action-catalogue.md) section 7. Evidence labels in these sections: `DB` = a database test on a disposable PostgreSQL with fictional data (file named); `Code` = unit or component test; **no step below was driven in a browser or on a phone by the builders (`Unverified`)**. Section 17 was re-read against the correction round (code at `6ed339af`, 2026-12-23).

## 14. End someone's employment, cancel a scheduled exit, apply an overdue one

1. HR Admin of the company opens the person, Overview, card **End of employment**, and presses **End employment**. (Nobody does this for their own record; the profile edit form no longer has a Terminated option or a termination date.)
2. Enter **Last day of employment**, **Access to the system ends** (date and time in the company time zone; it starts at the end of the last day) and the reason.
3. Press **Review the impact** and read **What this will do**: when employment ends, when access ends, Recovery Leave that will be forfeited, the Annual Leave balance, open leave requests, direct reports, outstanding assets, and anything that would stop the account being deactivated.
4. Confirm. A last day of today or earlier ends employment now. A later last day is **Scheduled**: status, leave and pay stay as they are until the day after the last day, by the employee's own country calendar.
5. To stop a scheduled exit: **Cancel the scheduled exit**, give the reason, **Yes, cancel the scheduled exit**. Employment continues; the record stays in the history as cancelled.
6. A due exit is applied by the existing daily run if the host schedules it (`Unverified`, owner decision), by HR pressing **Apply now** (shown with **Overdue** or **Access cutoff overdue**), and, for access, on the person's own next page load. Each applies once.
7. Afterwards work through **Next steps** on the card: account and roles (People & Access), assets, leave booked after the last day, the Final settlement card, and for Poland the Annual Leave true-up.

Evidence: `DB` `hr_employment_exit.rls.test.ts`; `Code` `employmentExit.test.ts`, `exit.test.ts`, `employment-exit-section.test.tsx`, `employees.dob.test.ts` ("ending employment is not part of the profile save"), `employment-changes/route.test.ts`, `layout.test.tsx`.

## 15. Correct a recorded exit date (two people)

1. HR Admin opens the leaver, card **End of employment**, **Correct exit date**.
2. Enter **Corrected last day** (a day that has already passed) and **Reason and evidence**; press **Review the impact**; tick that you have read it; **Send for review**.
3. A **different** HR Admin, the CEO or the CTO of the company opens the same card and approves or rejects (a note is needed to reject). The preparer cannot decide it and can **Withdraw the correction**.
4. The recorded day changes only on approval. The original day stays on the correction and in the audit trail. With one HR Admin and no CEO or CTO the correction stays waiting.
5. Rehire and a new correction are offered again once the waiting correction is decided or withdrawn.

Evidence: `DB` `hr_employment_exit.rls.test.ts` (preparer, employee and other company refused; approval and rejection).

## 16. Rehire, and the access review

1. HR Admin opens the leaver, **Rehire this person**, enters **New start date** and the reason, **Confirm the rehire**. The same person record is used; the earlier period is kept in the history.
2. Nothing is given back: Recovery Leave forfeited at the earlier exit is not restored, nothing is forfeited twice, and the account stays inactive.
3. If Annual Leave remained from the earlier period it reads "payment not tracked: HR and Finance to reconcile." and a new Annual Leave request is refused until HR records **What HR and Finance agreed** (**Record the reconciliation**), which needs a balance confirmation dated on or after the new start. *`Unverified`: confirming a rehired person's balance through the existing confirmation function was not exercised.*
4. A System Administrator opens the person in People & Access, reviews the Roles and Module access tabs (nothing held before was restored or removed automatically), types **What you reviewed and decided** and presses **Record access review**.
5. Only then can the account be reactivated (**Reactivate account**). Before step 1 reactivation is refused: HR records the rehire first.
6. Pay, contract and manager for the new period are recorded on the Employment and Compensation tabs as usual.

Evidence: `DB` `hr_employment_exit.rls.test.ts`; `Code` `account-status-controls.test.tsx`.

## 17. Ask for leave: the preview, advance leave, Recovery days

1. The employee opens My Leave, starts a new request, chooses the type and dates.
2. **What this request uses** shows the days charged, the day back at work, the balance now, what is waiting and booked, what is left, whether HR has confirmed the balance (else "Provisional"), any shortfall and who decides first. Recovery Leave is charged on scheduled workdays only.
3. If no public holidays are entered for a year the count needs, the form names the year, says HR Admin enters them and sends nothing.
4. If the request needs more Annual Leave than is left, the form shows the figures and a tick to ask for the days as advance leave; at most 10 days may be outstanding at one time, and above that the request cannot be sent. The form says the manager and HR must both agree. HR's agreement is a stored step: the request cannot be given final approval until an HR Admin of the employee's company (never the requester) agrees on Approvals, under **Leave requests waiting for HR** (**Agree to the advance** / **Decline the advance**; a note is needed to decline). After a decline the request can only be rejected or cancelled.
5. A refused or failed submit keeps everything typed. The approver sees the same advance, shortfall and provisional lines on Approvals.
6. A Recovery break of more than three scheduled workdays alone, or more than ten Recovery days joined to Annual Leave, needs an exception. The form shows the days in the break, the usual limit and the field **Reason for the exception**; Submit stays disabled until a reason is typed, and the reason is sent with the same request. An HR Admin of the company decides it on Approvals (**Approve the exception** / **Decline the exception**, with a reason); the reviewer's approval is refused until HR has approved it. **Not built:** one request cannot carry both an advance and a Recovery exception; the form's action refuses it and sends nothing.
7. Who decides. Ordinary staff go to their manager. A CEO or CTO for all companies has their own ordinary leave processed when it is sent; a CEO or CTO of one company or country waits with an all-companies CEO or CTO, and with none available the request is kept and marked for HR. When a person's manager changes, their leave requests waiting with the former manager move to the new manager in the same change; if the new manager cannot act, the request is left with nobody and marked for HR.
8. A request whose reviewer cannot act: an HR Admin of the company opens Approvals, **Leave requests waiting for HR**, chooses a **Reviewer**, types **Why a reviewer is being named** and presses **Name reviewer**. HR cannot do this for their own request and cannot name themselves or the requester. The named person decides that one request and gains nothing else.
9. While a request waits, My Leave (for the employee) and Approvals (for the reviewer) say what it waits for: reassignment, HR's agreement to the advance, or HR's decision on the Recovery exception.
10. Recovery credits: My Leave lists the person's credits with each last usable date. On the profile's Leave tab an HR Admin of the company (never for their own credits) can **Put on hold**, **Release the hold** and **Extend** a credit, each with a reason.
10a. (row 97) **Provisional Annual Leave.** A request that the days on record cover is sent and reviewed as before, but the final approval and the deduction wait for HR's current confirmation of the Annual balance. The reviewer's screen says: Next, HR confirms this Annual Leave balance, then you can approve; it is provisional (no shortfall or advance wording). HR sees it under Approvals with a link to **Confirm leave balances**; the employee's My Leave says it is waiting for HR. Once HR confirms, the same step approves and the days come off once (19 confirmed minus 5 is 14). A genuine shortfall keeps the earlier rules. Reference 22.13.
11. Not built: a notice to HR or to the other executive about an executive's leave; moving waiting claims or timesheets when a manager changes.

Evidence: `DB` `hr_leave_requests_trusted_boundary.rls.test.ts`, `hr_leave_routing_checks.rls.test.ts` (24 tests), `hr_recovery_integrity.rls.test.ts`; `Code` `requestPreview.test.ts`, `leave-request-form.test.tsx`, `waiting.test.ts`, `leave-hr-controls.test.tsx`, `recovery-credits-card.test.tsx`, `leave/page.test.tsx`, `approvals/page.test.tsx`. Steps 4 and 6 to 10 were not driven in a browser (`Unverified`).

## 18. Change a leave balance (two HR Admins), and return unused days

**Changed by Round A (row 114, local proposal, not installed):** once row 114 is installed, one HR Admin prepares the change. A change that adds days can be applied by the same HR Admin; one that takes days away, or whose effect is unknown, waits for the employee's confirmation or an independent review. The steps below describe the database without row 114.

1. HR Admin opens the person's Leave tab, the Confirm leave balances card, types the figures and previews.
2. If a typed figure differs from the records, the button is **Send to a second reviewer**; a reason and a reference are required. Nothing is posted.
3. A different HR Admin of the same company opens the card (badge **Waiting for a second reviewer**), presses **Use these figures**, reads the preview and presses **Approve and confirm**. It posts once. The preparer can **Withdraw**.
4. To return days of a leave that has started: **Return unused days** on that request (days, reason, reference); a different HR Admin **Approve**s or **Reject**s with a note. The same time is never returned twice.
5. Nobody prepares, confirms or reviews their own balance. A company with one HR Admin cannot change a balance until a second exists.

Evidence: `DB` `hr_leave_balance_change_review.rls.test.ts`; `Code` `leaveBalanceReview.test.ts`, `confirm-leave-balances-review.test.tsx`, `aiDrafts.refusal.test.ts`.

## 19. Work during approved leave

1. The work is recorded by the clock as before; the register row says recorded work on approved leave (section 10a and `people-hr.md` 20.1).
2. The person's manager opens Approvals, **Work recorded on approved leave**, chooses **No work to count**, **Half a day** or **The whole day**, writes what the work was and presses **Confirm (cannot be changed afterwards)**.
3. HR Admin opens **Review** on the register row; the panel shows "Manager's confirmation: …". HR keeps the charge or restores at most what the manager confirmed, with a reason. HR cannot review work on their own leave.
4. A later cancellation of the rest of the booking, or **Return unused days**, can only return what is left.
5. With no manager on record nobody can confirm, and HR can only Keep (open owner decision).

Evidence: `DB` `hr_recovery_integrity.rls.test.ts` (the half-day example end to end), `leave_day_review*.rls.test.ts`; `Code` `work-on-leave-confirmations.test.tsx`, `leaveDayReview.test.ts`.

## 20. An HR or Finance person's own correction

1. The person opens their own record, Employment tab, **A correction to your own record**, **Ask for a correction**; fills what it is about, which record, recorded now, should be, the effective date and the reason; reads the effect; sends. They cannot post it themselves on any screen.
2. Their current reporting manager (read when the decision is made) opens Approvals, **Corrections to a colleague's own record**, and approves or declines with a note.
3. If there is no usable manager, another HR Admin of the company presses **Name reviewer** and chooses a manager or executive of the company; that HR Admin does not decide it.
4. After approval a different authorised person makes the correction with the usual tool (HR Admin, or Finance for a pay case) and presses **Mark as corrected** with where it was made.
5. The requester can **Withdraw request** while it waits and sees status, who is responsible and the next step on their own record.

Evidence: `DB` `hr_personal_adjustments.rls.test.ts`; `Code` `personalCorrections.test.ts`, `personal-correction-request.test.tsx`, `personal-corrections-section.test.tsx`.

## 21. Payroll: prepare, submit to Finance, check, approve, reconcile (rewritten 2026-12-24 for the payroll roles; reference 22.11)

1. **HR Admin** opens Payroll; with more than one company, chooses the **Company**. Under **Start a new run for {company}** presses **Generate lines**. Finance, the CEO and the CTO cannot start a run and are told an HR Admin does.
2. HR checks the roster, joining and leaving dates, leave and changes on the run, presses **Re-check for new lines** after records change, then **Submit to Finance**. Open Finance review cases do not stop the submission: they go to Finance with the run. If nobody eligible in Finance can check it, nothing is sent, the draft is kept and the message says who arranges cover.
3. **Finance** opens the run from Approvals (**Payroll runs**, **Open the run to decide**) or from Payroll. **Needs Finance review** lists each person the rules could not decide, with why and the basis. For each, Finance chooses **Pay this amount as salary on this run** (with the amount) or **No salary line on this run**, gives the reason and presses **Record the decision**. Another Finance person decides a Finance person's own case.
4. **Not given a salary line on this run** lists everyone excluded, with the reason.
5. Finance presses **Checked: forward to the CEO or CTO** (one press, no second Finance signature), or **Return with a reason**. The forward is refused while a case is open or a leave request for that month still waits for a Finance review. Finance never checks a run it prepared or submitted, or one that changes its own pay: the page says who else can.
6. The **CEO and the CTO** both see the run in Approvals. Either presses **Approve this payroll run** once, or **Return with a reason**. The first decision is the decision; the other sees who decided and when. If the figures changed after the Finance check the run can only be returned.
7. A returned run pays nothing. HR presses **Prepare a replacement**; the replacement is linked to the returned run and needs a new check and a new approval.
8. After approval Finance has the payment made outside the app and presses **Mark as sent**; the person is recorded. Sent is not paid.
8a. (row 97) An approved, unsent run held by a known or uncertain leave pay difference: HR and Finance settle first. If Finance still wants to send the unchanged approved amounts, Finance presses **Request an exception to send as approved** with a reason; either founder (the CEO or CTO for all companies and all countries; a CEO or CTO limited to one company or one country cannot) presses **Approve the exception** once, or **Decline** with a reason. The difference stays open for reconciliation; nothing is paid, deducted or corrected by it. If no founder can decide, the hold stays and the page says so. If another independent difference holds the run after an exception was approved, the earlier approval stays as decided and covers only what it named: the page lists the new difference as a new hold, export and Mark as sent stay blocked, and Finance presses **Request an exception to send as approved** again for it. Reference 22.13.
9. On an approved or sent run, **Download reconciliation file (CSV)** (row 97: Finance of the company and the founders only; HR sees a note and the download history is shown only to those who may download). Each download is a numbered version. It is not a bank file and does not show that anyone was paid. A correction after the lock is a hand-entered line with a reason on a later run.

Evidence: `DB` `payroll_roles_workflow.rls.test.ts`, `hr_payroll_claims_r96b.rls.test.ts`, `payroll_single_finance_holder.rls.test.ts`; `Code` `payroll/page.test.tsx`, `payroll/[id]/page.test.tsx`, `run-decision.test.tsx`, `payroll-decide.test.ts`, `reconciliation/route.test.ts`, `reconciliation-csv.test.ts`, `payroll-review-decision.test.ts`, `payroll-submit.test.ts`. Browser: see the handoff of 2026-12-24 (local stack only).

### 21a. A late leave request and payroll (Q12; reference 22.11)

1. Leave asked for in advance follows its ordinary path. A month whose payroll is still a draft asks nothing extra: HR re-checks the draft.
2. When a month's payroll has left draft, Approvals shows Finance the request under **Leave requests that also need your agreement** with the months and where each month's payroll stands. **Agree** or **Decline** (a note is needed to decline) covers exactly the months listed.
3. If payroll changed after the page was opened, the decision is refused with "Payroll changed. Review the updated months before deciding." Press **Refresh the months**, read the list again, then decide. Months already agreed on unchanged facts are not asked again.
4. For a month already sent, Finance says what it found. A pay difference is carried to the next payroll only with Finance's own amount, currency and reason, after Finance has confirmed the month was paid and HR has agreed; otherwise choose **to reconcile outside the app**. Nothing is resent or deducted automatically.
5. The reviewer's final approval is refused until every outstanding review is agreed; leave days are deducted once, at that approval.

Evidence: `DB` `hr_leave_review_bound_decision.rls.test.ts`, `hr_leave_review_at_final_effect.rls.test.ts`, `hr_leave_second_review.rls.test.ts`; `Code` `leaveHr.second-review.test.ts`, `leave-second-review-section.test.tsx`, `waiting.second-review.test.ts`.

### 21b. A pay difference from late leave: classify, verify, carry, correct (correction of 2026-12-24; reference 22.12; where step 4 of 21a differs, this is current)

1. **Finance states a finding for every month** in the leave review. Not sent: the figures stand, a known difference, or not known yet. Sent: no pay difference, to reconcile (payment not confirmed), or underpaid / to recover with its own figure after confirming the month was paid. Nothing is chosen for Finance.
2. **A figure is carried only after HR has classified the leave.** If an HR Admin already agreed to the request as it is recorded, that is reused. If not, the figure is kept as a proposal and an HR Admin (not the employee, not the Finance recorder) opens Approvals, **Leave pay differences**, and presses **Confirm: recorded correctly** or **Dispute**. HR sees the leave, not the amount. Finance then settles the finding and the figure is carried.
3. **The next draft shows the correction once**, locked: no Edit or Delete, with **Source and correction**. A draft generated before the figure became due says a correction is due and cannot be submitted until HR presses **Re-check for new lines**.
4. **A wrong figure is withdrawn, never edited.** Finance (not the person concerned) presses **Withdraw this figure** with the reason. On a draft the line goes; on a run with Finance or the executive the run must be returned and prepared again; on an approved run it is refused and the correction is entered by hand on the next payroll.
5. **A known or unresolved difference in a month not yet sent holds that month only.** Finance returns the run and HR prepares it again. While the leave is still waiting for its final approval, Approvals asks Finance about it again for the new run (the review is bound to the run it was shown); answering that the figures stand replaces the earlier difference. For leave already approved, Finance settles the finding as **The run was prepared again and now shows this leave**. Then Finance checks the run. For an approved, unsent run Finance settles the finding or releases the run as approved with a reason; the difference then stays open until it is reconciled after payment.

6. **Two different people (closeout of 2026-12-24).** On one correction the HR Admin who confirms the leave and the Finance person who proposes or verifies the figure are never the same person, in either order, also when an earlier HR agreement is reused. A person holding both roles who has acted on one side is told that a colleague completes the other side; the item stays in the colleague's list.
7. **A disagreement (owner decision).** The employee raises it with HR or Finance. HR checks the facts, Finance checks the calculation. If the employee still disagrees or it is beyond their authority, HR or Finance takes it to the CEO or the CTO. The employee does not escalate to an executive themselves. Nothing in the app routes this.

Evidence: `DB` `payroll_carried_corrections.rls.test.ts`; `Code` `leave-pay-differences-section.test.tsx`, `leavePayFindings.test.ts`, `payroll-carried-line.test.ts`, `payroll/[id]/page.test.tsx`.

## 22. Final settlement statement (three different people)

1. HR Admin first records the validated methods for the company and country on the card (**Record validation**); until then exit leave pay and the end-of-service benefit are withheld, never shown as zero.
2. HR Admin reads **Withheld until resolved** and **For HR to reconcile**, then **Confirm dates and balances**, **Confirm and save version** (version 1).
3. Finance, a different person, reads **For Finance to check** and the claim groups, then **Record Finance check**.
4. A CEO or CTO of the company, different from both, ticks the sentence and presses **Approve as liability**. Refused while any item is withheld.
5. If anything the statement depends on changes afterwards, the card says the version no longer matches; review is reopened and saving makes a new version. Earlier versions stay under **Saved versions**.
6. Approval records an amount owed. Payment is not tracked in OS; a claim on a sent payroll run is not proof of payment and is never added again.

Evidence: `DB` `hr_final_settlement_statement.rls.test.ts`, `hr_final_settlement_owner_pack.rls.test.ts`; `Code` `final-settlement-section.test.tsx`; domain `exitLeaveReconciliation.test.ts`, `finalSettlement.test.ts`.

## 23. Batch 4 R3 corrections: leave across the last day, register corrections, rejection reason (local only; rows 105 and 106; not applied hosted, not deployed)

### 23.1 Annual Leave booked across or after a last day (`supabase/migrations/20270126001700_hr_exit_leave_reconciliation.sql`)
* **Which bookings:** annual requests (waiting or approved) that end after the last day of the employment period they were sent in: the termination date of a leaver, or the earlier period's last day after a rehire unless that period is already reconciled (`_hr_exit_leave_rows`).
* **Screen:** profile, Compensation tab, card Leave across or after the last day (`exit-leave-section.tsx`), also after a rehire; absent when there is nothing to show. HR Admin, Finance, CEO and CTO of the company read it (never the person); it shows days and reasons, no pay figure.
* **Record** (`exit_leave_record`, HR Admin): days actually taken, 0 up to what the booking covers through the last day under the country's counting rule (`leave_expected_total_days`), half days allowed, with a reason of 5 to 1000 characters. Posts nothing. The form sends the record and review state it was showing, checked under the locks: a late retry or an older tab is refused ("recorded or checked again after this page was opened") and changes nothing; an identical repeat returns the stored record; correcting after a reload is allowed and needs a new check. History is never edited or deleted.
* **Check** (`exit_leave_finance_check`, Finance, a different person): refused if the record, last day or booking changed. Posts the difference once as a `reversal` entry with `reference_type = 'exit_leave_split'` linked to the original deduction (negative if a later last day re-takes days). The leave request is not changed. Repeating a check answers "already checked" only while it still stands (same record still verified, or the period since reconciled); otherwise it says what it depends on has changed.
* **Held while open:** the settlement's exit leave figure and total (with or without a validated method), saving does not release them and approval is refused; Annual balance confirmation; reconciliation of an earlier period; a rehire holds Annual Leave even at a zero balance. A request sent before a rehire cannot be approved after it, and earlier-period bookings are not counted as reserved or pending.
* **Stays held (status "Held: it cannot be settled here yet", with the next step):** any part of the booking was paid from Recovery Leave, whether it crosses the last day or follows it (owner decision); it was deducted in more than one piece (approval cannot create this; owner decision); the leave policy or confirmed holiday calendar needed to count it is missing (HR puts it in place). A record already checked is held again if one of these appears later.
* **Dates after a rehire:** a request sent in the earlier period covers nothing after that period's last day (`leave_requests.employment_ended_on`; one rule: `leave_effective_range`). The request keeps its dates and history. The register, work-on-leave and recovery readers, exit impact, both overlap checks, New leave request and My Leave use the effective dates; released bookings offer no cancel or change. Two live requests sharing an effective date are still refused by the database.
* **Rehires already on record at install:** a zero earlier balance with an open booking is put on the same Annual Leave hold.
* **Limits:** pay, payment status and any recovery of days taken in advance are not decided here; other kinds of leave are not covered.

### 23.2 Annual Leave hold on New leave request
`my_annual_leave_hold()` (yes or no about the signed-in person). While held the form shows "HR and Finance need to review your previous leave balance before you can request Annual Leave. Please contact HR.", offers no balance, advance or retry for Annual Leave, keeps what was typed and cannot be sent; a failed read of the hold is said separately (`leave-request-form.tsx`).

### 23.3 Manual daily entry: reason and history (`20270126001800_attendance_register_history_and_leave_rejection_reason.sql`)
* Attendance, manual daily entry (`?manual=1`), HR Admin of the company. Only rows that differ are sent (`record_attendance_register`). Each entry that needs a reason has its own reason box (3 to 500 characters): a change to a typed or imported entry, or a first entry recording absence, leave or part of a day. With two or more empty, **Use for these entries** copies one typed reason into the named empty ones only; nothing else shares a reason. The whole save is refused, naming the person and focusing their box, if any sent row's reason is invalid. A change to a clock-derived day is recorded without asking.
* History (`audit_log`, `attendance_register_correction`): old and new values, actor, time, reason, Recovery effect; written by a trigger in the same transaction on every signed-in path that leaves the day `manual`. Read on the same screen (Corrections for this date) and on Audit Log by HR Admin. Clock corrections keep their own history.
* If the stored entries cannot be read, manual entry is withheld.

### 23.4 Rejecting a leave request
A new rejection needs a reason of 3 to 500 characters, enforced by a trigger on `approvals` and on the Approvals screen; the employee sees it on My Leave. Earlier decisions are unchanged. Leave-change requests (cancel, amend, return) and other request types are not affected.

**Proof and gaps:** `packages/rls-tests/test/hr_exit_leave_reconciliation.rls.test.ts`, `attendance_register_history_and_rejection_reason.rls.test.ts`, web component tests, and a local browser run on 2026-12-27 with fictional people. `Unverified`: hosted database, Production, Poland working-day case in the browser (database test only), real phone, screen reader.

## 24. Employee lifecycle (row 108, `20270126002000_hr_employment_lifecycle.sql`; LOCAL only; not applied hosted, not deployed)

Every action below is a database function that rechecks the caller, the current state and (for case steps) the page's revision number. A step taken from an out-of-date page is refused and keeps what was typed; an identical retry changes nothing. Screens: `app/(app)/employment/` (page and `case-card.tsx`), `components/hr/lifecycle-form.tsx`, `lib/actions/lifecycle.ts`.

### 24.1 Contract terms
* `employment_contracts.probation_choice` (none, 3, 4, 5, 6, custom) and `notice_confirmed`. Month choices store the end date: the day before the same date that many months on. Nothing is inferred for existing contracts: they read **not recorded** / **not confirmed** until HR enters them (Add employee, the contract form). Add employee refuses notice or probation typed without a contract type.

### 24.2 Resignation
* The person sends it on **Resignation & cases** (`/employment`): proposed last day; reason and letter reference optional. HR records one received outside the system from the profile's Overview card: date received, channel, where the evidence is kept, proposed day.
* HR of the company and the **direct** manager are told, with no detail. The direct manager, a cover HR records on the case (**Manager cover**: named colleague, last day it applies, reason; ends by itself, or HR ends it) or HR may accept, decline (reason) or propose another day (reason). Higher managers have no access. With no eligible manager HR handles it and the case says so. The reporting-line helper used elsewhere is unchanged.
* Every active CEO and CTO **for all companies** also gets one information-only notification (name, company, proposed day; no reason, evidence, link or task), once per person per case. It grants no access. They read it on **Approvals**, card **Resignations recorded**, with **Mark as read** (`approvals/resignation-notices.tsx`; a failed read says so). Termination notifications are unchanged.
* HR confirms the arrangements (notice start, last day worked, last day employed, access cutoff, notice days, basis, instructions, handover items with owner and due date). Each save is a new version. The employee must **Accept & confirm** the arrangements shown (notice start, last day worked, last day employed, access time, notice days, instructions, handover items, owners and due dates), even when the last day is the one proposed, or **Request clarification** (silence and clarification are not agreement). A new version that changes any of these needs a fresh answer; a change to the internal basis or marking handover done does not. For someone who cannot sign in, HR records **written agreement** with where it is kept. The resignation itself stays valid throughout.
* A saved access time is kept by later edits; changing the last day asks for the time again, and a checkbox returns it to the end of the last day.
* Withdrawal is a request; HR accepts or declines. Accepting cancels a scheduled exit once.
* HR puts the end of employment on the record (**Put the end of employment on the record**); this calls the existing scheduling, so impact, cutoff, cancel, apply now and correction work as before.

### 24.3 Termination (confidential)
* HR, a company CEO or CTO opens it from the profile (never their own). HR confirms the arrangements and sends it to a **CEO or CTO for all companies** who is not the subject, the initiator or the HR reviewer. A country or company CEO/CTO cannot decide. With no eligible founder the case stays private and pending.
* Changing the arrangements returns it to HR and voids the decision. Nothing is visible to the employee until HR records the formal communication; then only the approved message and arrangements. The employee may acknowledge (receipt, not agreement), agree, ask for clarification or refuse; HR may record refusal, no response or delivery outside the system. A refusal does not block the exit.

### 24.3a Contract renewal and expiry
* A contract end date passing changes nothing. The Employment tab asks for a decision from 60 days before the end (and after it); the existing HR queue item stays.
* **Renewal:** HR adds a new contract version (now with an end date field). Same employment period: service, balances, pay and access carry on. A probation left as **Not recorded yet** is carried over; month choices that would restart or extend it are refused, and so is "No probation" while it is still running. After employment has ended a renewal is refused (use Rehire).
* **Non-renewal:** only an HR Admin, never their own, only the latest version of a fixed-term contract with an end date: **Record that it will not be renewed** with the decision. This opens a case (kind non-renewal) recording contract, version, end date, actor and reason. No founder approval and no resignation. HR confirms arrangements ending exactly on that date (notice, handover, access time), records how it was communicated (the person sees nothing before that), then puts the end on the record; Finance clears settlement as for any exit. Ending earlier is a termination case. Confirming after the date has passed is allowed and keeps the decision date (open decision).
* A newer version or a changed end date stops a not-yet-effective exit that rested on the old one, flags the case and tells HR, who closes it or starts again. An exit already effective is not reversed.

### 24.4 No other way to end employment
* A trigger on `employment_exits` requires a ready case with the same last day **and the same access time as the approved arrangements**, so the profile's older **End employment**, an older web build, the old RPC and a profile edit are refused with the reason. Exits scheduled before row 108 keep running, can be cancelled, applied and corrected. A fixed-term contract that is not renewed uses 24.3a.
* A resignation and a termination for one person can both be open; neither is scheduled until HR closes one. The person is not told of the termination.

### 24.5 Early return from leave
1. The person (**My Leave → I came back early**), their manager or HR (**Early returns from leave** card, which also lists clock-ins on days still booked as leave) reports the first day actually back, half day where applicable, and what it is based on. Clock-in is allowed and returns nothing. Poland half day: the report goes to HR (**Early returns from leave**) to work out the hours and record them in the company's own hours record; no date is changed and nothing is credited. A booking sent before a rehire is not reported here: HR records it on the leave-across-a-last-day record.
2. The manager confirms on Approvals. 3. An HR Admin who did not confirm it verifies on My Leave (also listed in Alerts). Declining keeps everything.
* Verifying returns only the unused tail to the sources it was taken from (last taken, first returned), once. Original dates and days stay; `returned_last_day` and `employment_ended_on` make every reader stop at the last day counted, and the freed days can be booked again. A half-day return stores `returned_half`, so the day counts as half in the register, overlap review, manager work review, payroll facts, Recovery limits and My Leave; reporting the same half again returns nothing.
* Example (7 days booked as 2 Recovery then 5 Annual): taking 3 returns 4 Annual; taking 1 returns 5 Annual and 1 Recovery, which keeps its original expiry.

### 24.6 Leave across a last day
* Row 105's record now covers Annual, Recovery and mixed bookings. Where Recovery Leave was used HR may say how many of the days not taken were Recovery; blank takes Annual first. Recovery days not taken are recorded and **not returned**. A different Finance person checks the exact version.

### 24.7 Rehire
* Same employee, new period, Annual and Recovery both start at zero, no probation. The old Annual figure stays on the earlier period (`separated_annual_days`), shown as **payment not tracked** until HR and Finance record an outcome; recording it moves no balance and it does not block new leave. A person rehired before row 108 whose figure is still mixed in: HR presses **Separate the earlier balance**, one period at a time, oldest first (nothing moves at install). Each period takes only what stood before its own rehire; later entries are never absorbed. Where a balance confirmation or change review was entered after that rehire the figure is uncertain: HR agrees it with Finance and enters the days.
* **Separate the earlier balance** (profile, HR Admin): a reason, and days only when asked (blank means worked out from the records; 0 is a figure). The action always sends all four inputs of `lc_state_old_balance`, including the Annual balance the page showed; if that could not load the form is withheld with a retry, and a changed balance asks for a refresh.
* **Back-out:** `hrb4_108_90_rollback.sql` refuses while rows 109 to 111 are installed.
* **One order, one owner (2026-12-28).** The profile offers the oldest period not yet separated or reconciled, the same one `lc_separate_old_balance` accepts, so a period that ended with no Annual Leave is separated first (it keeps whatever it has, possibly nothing). A booking is closed only by the reconciliation of **its own** period: a later reconciled period neither hides it from HR (`_hr_exit_leave_rows`) nor answers a Finance retry (`exit_leave_finance_check`). Where a later period is already reconciled, Finance's check keeps the returned days on the booking's period (balance unchanged), the latest reconciled period does not hold the new balance confirmation, and separating the older period asks HR for the number of its days still in the current balance (0 if none). HR alone decides this figure; no Finance step (row 110, 2026-12-28).

### 24.8 Late leave changes and payroll
* If an early return or an exit record changes a month whose run has left draft, a review opens showing person, month, run state and change. The run cannot be approved or marked sent until Finance of the company classifies it on **Payroll** (never their own): **no effect on pay** (Annual or Recovery Leave only), **the pay is different** or **cannot tell yet** (unsent month), or **to be reconciled** (sent month).
* Anything but no effect becomes a finding in the existing leave pay difference flow (Approvals): an unsent month stays held until it is prepared again or a CEO or CTO approves sending the unchanged figures as an exception; a sent month's difference is carried once to a later run after HR's classification. No amount is calculated, nothing is paid or deducted automatically.
