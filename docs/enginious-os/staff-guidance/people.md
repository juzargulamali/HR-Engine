# Staff guidance: People & HR

Approved, staff-facing guidance. JARVIS answers "how do I" questions from the topics below that are marked `published` (see [README](./README.md)).

## Ask for leave and see your balance
- id: people-leave
- area: people
- status: published
- keywords: leave; request leave; annual leave; holiday request; time off; leave balance; sick leave; new leave request; day off
- links: My Leave -> /leave; New leave request -> /leave/new
- screens: /leave; /leave/new

Your own leave balances and requests are on the My Leave page, and a new request starts from there. The Recovery Leave figure is the number of days you can actually use now; a Recovery day past its expiry date is not counted, even if it has not yet been removed from the list. JARVIS cannot read or change leave: use the screens.

1. Open My Leave.
2. Press the button for a new request and fill it in.
3. Under a request's status, "Awaiting approval." means it is with an approver now. "Not confirmed with an approver yet." means the page could not confirm that: refresh, and ask HR if it stays that way.

## Clock in and out
- id: people-clock
- area: people
- status: published
- keywords: clock in; clock out; attendance; check in; check-in; check out; timesheet; working hours
- links: My Attendance Clock -> /attendance-clock; My Attendance -> /attendance
- screens: /attendance-clock; /attendance

Your own clock in and clock out are on My Attendance Clock; your own attendance record is on My Attendance.

1. Open My Attendance Clock to clock in or out.
2. Open My Attendance to see your record.
3. If either page says "Could not load", it is a loading problem, not an empty record or a status of Not clocked in: press Try again before clocking in or out. The clock page says the same when you have an open session whose current work mode it cannot find; if Try again does not clear it, ask HR to check today's session.

## Expense claims
- id: people-claims
- area: people
- status: published
- keywords: expense; expenses; reimbursement; reimbursements; claim; claims; receipt; expense claim; refund
- links: My Reimbursements -> /reimbursements
- screens: /reimbursements

Your own expense claims are on the My Reimbursements page, and each claim opens for its details.

1. Open My Reimbursements and choose a claim, or start a new one there.
2. Add at least one expense before you press Submit for approval. An empty claim is not sent: the page says "Add an expense before submitting." and the claim stays a draft you can keep editing.
3. Under a submitted claim, "Awaiting approval." means it is with an approver now. Cancel claim withdraws a claim that is still waiting for a decision. It leaves the approver's list straight away and cannot be approved afterwards. A claim that was already approved or rejected cannot be cancelled.
4. If the page says "We couldn't confirm the change. Refresh to check the status.", the connection dropped before the answer came back. Refresh the page and read the claim's status before pressing anything again. The same message can appear when you submit or cancel a timesheet.

## Getting access to a module
- id: people-access
- area: people
- status: published
- keywords: access; no access; permission; can't see; cannot see; give me access; who can give access; module access; grant access; why can't i; not allowed
- links: People & Access -> /people-access
- screens: /people-access

Access to a module (Sales, Projects, Inventory and so on) is given by the people who manage People & Access: a System Administrator, an HR Admin, or a module access manager. If a screen says you do not have access, ask one of them. JARVIS cannot change anyone's access.

1. Open People & Access if you manage access, or ask the person who does.

## Add a department and give it to someone
- id: people-add-department
- area: people
- status: published
- keywords: department; add department; create department; new department; department list empty; no departments; assign department; change department; job and department; reporting manager
- links: People & Access -> /people-access
- screens: /people-access

An HR Admin adds departments for their own company in People & Access, on a person's Job & department tab. A new department joins that company's list and is selected for the person on screen; it is given to them only when Save job details is pressed. A name already used in the company is refused. If the screen says departments could not be loaded, reload the page; that is not the same as having none. Departments cannot be renamed or removed here yet.

1. Open People & Access and choose an employee of your company.
2. Open the Job & department tab.
3. Under Add a department, type the name and press Add department.
4. Check the Department list shows it selected, then press Save job details.
5. For the next person, choose the department from the list and press Save job details.

## Make someone an Operations Manager, or stop it
- id: people-operations-manager-access
- area: people
- status: published
- keywords: operations manager access; make someone operations manager; who can open operations; remove operations manager; take away operations access; operations manager profile
- links: People & Access -> /people-access
- screens: /people-access

Operations Manager is given per company, inside a person's Projects access, by a Projects founder or someone who manages Projects access. It opens Operations for that company, lets the person assign Project Managers, read every project of the company and use its project chats. It gives nothing in Sales, Finance, HR or the warehouse, and they cannot manage a project or its tasks.

1. Open People & Access, find the person and open their Projects access; check Access for company.
2. Under Working profile choose Operations Manager.
3. Read Review before saving, then press Save changes. They see Operations on their next page.
4. To stop it, choose another profile such as Project directory viewer, review and press Save changes.
5. It ends on their next page: Operations and the company's project chats close for them.

## Add an employee
- id: people-add-employee
- area: people
- status: published
- keywords: add employee; new employee; create employee; new hire; add a person; onboard employee; onboarding; hire; employee number; add staff
- links: Employees -> /employees; Add employee -> /employees/new
- screens: /employees/new

An HR Admin adds an employee from the Employees list. Choose the company first: its country and currency are used for the new person, so you never type them. You enter the name and hire date once; the employee number is given automatically when you save (the next in one series shared by every company, such as E007, and it stays with the person). You may add the contract and salary now or later. Leave balances are confirmed afterwards, on the Leave tab. Pressing twice never creates a second person.

1. Open Employees and press Add employee.
2. Choose the company, then fill in the name and hire date. Do not look for an employee number field: it is assigned when you save.
3. Add the job, department, manager, contract and salary if you have them; leave the rest for later. Leave balances are confirmed after the person is added.
4. Press the button at the bottom. The Onboarding page for that person opens (see Finish onboarding a new employee below).

## Finish a new employee's remaining steps
- id: people-employee-remaining-steps
- area: people
- status: published
- keywords: finish onboarding; remaining steps; what is left; incomplete employee; resume onboarding; continue adding employee; contract missing; salary missing; opening balances; confirm leave balances; needs attention; what is missing for employee
- links: Employees -> /employees
- screens: /employees/[id]

A new employee's profile lists what is still to do: contract, salary, documents, Confirm leave balances (it stays on the list until it is done, but it never stops you adding or setting up the person) and the account invitation. The list is worked out from what is already saved, so you can leave at any point and come back, on any device, to the same person. The Employees list flags the same people under Needs attention.

1. Open Employees, find the person by name or employee number, and open them. Rows marked Needs attention are the ones with steps left.
2. On the Overview, press the button beside a step. The form opens with the person and company already filled in.
3. Save it; the step is marked done when you return to the Overview.
4. A step that does not apply to this person says Not applicable.

## Confirm an employee's leave balances
- id: people-confirm-leave-balances
- area: people
- status: published
- keywords: confirm leave balances; confirm balances; opening balance; opening leave balance; leave days remaining; annual leave days left; recovery days left; leave balance pending; balance needs review; correct leave balance; new starter leave; fresh start; imported balance; unclassified recovery
- links: Employees -> /employees
- screens: /employees; /employees/[id]

An HR Admin confirms, once per person, the Annual Leave balance left and the Recovery Leave days spendable, in two separate groups on one card. Employees shows Pending, Confirmed or Needs review under Leave balances, with a filter. Adding an employee never waits for it.

1. From Employees, filter Leave balances to Pending or Needs review and press the status beside the person (or, for a new hire, press Confirm leave balances on their Onboarding page, or open their Leave tab). The status word is a link to that person's card, which sits under the balance summary and shows Annual and Recovery separately with the one that is next. Beside each box, before you type, it shows what the records show. For Annual Leave, type the balance left after leave already taken and before approved future leave: the days credited minus the days already used. Approved leave for later dates is not taken off. It shows that figure as the OS figure to compare, then Already reserved for future approved leave, Available now, and Pending requests (separate, not reserved, not counted). Example: 30 credited, 8 used, 5 approved for later: type 22, available now is 17, and confirming 22 posts nothing. Type another amount and the card shows the exact signed difference that would post. If the records hold no history for the person, the starting figure is unknown: the card suggests no number, so check your own records. Recovery Leave shows the days spendable. The date starts at the one the system suggests: today in the person's own calendar, or the joining date for a first-time confirmation; an earlier date is accepted only when it can be rebuilt reliably. If the balances for a date cannot be loaded, the card says so and shows no figures for that date until you retry.
2. Type the figures, up to 400 days. An empty box leaves that kind unconfirmed; 0 confirms zero. Confirm 0 and 0 for a new starter appears only while a fresh start is allowed: never after a confirmation was saved, and it never fills a Recovery zero when the person already has Recovery history. If Recovery is higher than the spendable days, give each extra part with its earned or expiry date, adding up exactly (an expired part cannot be added, and the earned date cannot be after the expiry date), or tick that you have no dates and the days stay unclassified for review. A lower Recovery figure is accepted only when it comes off one credit; otherwise the form says what is possible for those days. Some Recovery days have no reduction action in OS: leave the figure and tell the owner.
3. Press Preview: the balance in the records, your figure, the exact difference, the date and the balance afterwards. What you previewed is exactly what is saved: if you change the date, a figure or the dates, or the result changes, the preview is discarded and you preview again (a preview also expires after 15 minutes). For dated Recovery parts it shows each part's earned and expiry date as the system works them out (an earned date alone takes its expiry from the Recovery window rule); if any part's date, amount or expired state is different when you save, nothing is saved and you preview again. Days already reserved are not subtracted again, and a match posts nothing. Do not approve a real request to test it.
4. Give a reason when asked (always for a correction), tick the box and press Confirm. To correct a saved confirmation, open the same card (it says Correct a confirmed balance), type the corrected figures, preview and give a reason. Saving stores a baseline; it does not switch any job on. The card shows, in the system's own words, what each job would do next and whether it is on: some people never confirmed may still be accrued once the owner switches the monthly job on, others are held. JARVIS cannot confirm or change balances: use the screens.
5. Recovery days without dates show a section on the same card. Enter each part's earned or expiry date and press Preview classification: it shows each part, the spendable Recovery days before and after, and what the later expiry run records. A part that has already expired is not spendable and you must tick that part yourself; nothing is ticked for you. Give the reason and press Classify these days. It happens once and never adds days twice. If the connection drops while saving, press the same button again: a save that already went through comes back as Already saved with the saved figures and posts nothing more; if the card says the request was already used for different figures, open the Leave card to check what was saved before trying again. Annual Leave confirmation stays available meanwhile.

## Change someone's job title or pay
- id: people-change-job-or-pay
- area: people
- status: published
- keywords: change salary; raise; pay rise; salary increase; promotion; change job title; new job title; schedule a salary change; change pay; effective date; pay history; scheduled change
- links: Employees -> /employees
- screens: /employees/[id]

A job title and pay change is made in one form on the person's Employment tab, and the Compensation tab's Change salary button opens the same form. You choose the date it takes effect. A date of today or earlier, by the employee's own country calendar, applies now; a later date is scheduled and changes nothing until that day. The job title and pay are saved together or not at all, and allowances you do not edit are kept.

1. Open the person and go to the Employment tab, or press Change salary on the Compensation tab.
2. Enter the new job title and/or the new pay, and the date it takes effect.
3. Read the line beside the button, which says what will happen on save, then save.
4. Check the Current terms, Scheduled changes and History lists. After the date, the change should be in Current terms.
5. If the pay you entered was a mistake, do not record a raise: use Correct pay record (see Correct a mistaken pay record below). If a scheduled change says Held for review, pay was changed after it was scheduled and nothing was applied: read the reason, cancel it (HR Admin) and record the change again from the current pay. If it is still under Scheduled changes after its date with no such label, tell your System Administrator.

## Add or renew a document
- id: people-renew-document
- area: people
- status: published
- keywords: add document; renew document; passport expired; visa expiring; document expiry; emirates id; iqama; labor card; upload document; renew passport; expired document; identity document
- links: Employees -> /employees
- screens: /employees/[id]

All documents are added in one form on the person's Documents tab. The type you choose decides what is asked: an identity document needs its number, a visa or labor card needs a file and an expiry date. To renew, press Renew beside the expired or expiring document: the form opens with the person and type filled in and the earlier number copied, and the earlier document stays in the history.

1. Open the person and go to the Documents tab.
2. Press Add document (or Renew beside an existing one) and choose the type.
3. Fill in what the type asks for and attach the file if it is required. A file can be a PDF, JPEG, PNG or WebP of up to 10 MB; the form refuses another type or a bigger file beside the field before anything is sent.
4. Save. Identity documents are visible only to the person and their HR Admin. If saving fails, read the message under the file field and press the button again: it never creates a second document.
5. If an identity document shows No file attached, an HR Admin presses Attach file on that row and chooses the scan. It is added to the same document; the number and dates do not change, and a document that already has a file cannot be replaced this way.

## Find someone's account and module access
- id: people-find-access-record
- area: people
- status: published
- keywords: invite employee; employee login; account invitation; no login; link account; give module access; employee access; where do I give access; people and access from profile
- links: People & Access -> /people-access; Employees -> /employees
- screens: /people-access

Employment details and access are kept apart: saving an employee never changes an invitation or what they can open. From the person's profile, the Account, HR roles and module access card opens People & Access on that person, and says which company and modules a change would affect. Only a System Administrator sends invitations; an HR Admin links an account that already exists.

1. Open the employee's profile and find Account, HR roles and module access on the Overview.
2. Press Open People & Access. The person is already chosen.
3. Read the company and module named on the screen before changing anything, then save there.

## Work through the HR Alerts queue
- id: people-hr-alerts-queue
- area: people
- status: published
- keywords: alerts; hr alerts; hr queue; needs action; due soon; acknowledged; mark as seen; probation due; contract ending; document expiring; document expired; expiry; renew passport; attendance exception
- links: Alerts -> /alerts
- screens: /alerts

Alerts is the HR work queue: contracts ending, probation reviews, document expiries, attendance exceptions, Recovery Leave alerts and AI suggestions waiting for a decision, in three groups: Needs action, Due soon and Acknowledged. Each row names the employee and company, what is wrong, its date and who acts next, with one button that opens the exact record. Mark as seen only records that you looked; the item stays until the record itself is fixed.

1. Open Alerts and narrow it by company or type if you need to.
2. Press the button on a row. It opens the exact record: the renewal form, the Employment tab, or the register on that day.
3. Fix the record there (renew the document, record the contract change, correct the attendance day), then use the link at the top of the page to return to the same company and filters.
4. If it cannot be fixed yet, an HR Admin presses Mark as seen. The item moves to Acknowledged and stays listed, with its link, until the record is fixed.

## Review an attendance day that needs review
- id: people-attendance-review
- area: people
- status: published
- keywords: attendance register; resolve; open session; forgot to clock out; never clocked out; work on leave; needs review; no record; rest day; absent; attendance exception; recovery window; verify recovery window; clock records differ; manual entry differs
- links: Attendance register -> /attendance
- screens: /attendance; /employees/[id]

The attendance register leads with Needs review: days where a manual entry and the clock records differ, a recovery window waits for HR to verify it, or an HR alert is open. A day with nothing recorded says No record on a working day and Rest day on a weekly rest day or public holiday. It says Absent only when the day was recorded as absent. Clock status (Clocked in, Clocked out, Not started) is a separate fact.

1. Open the Attendance register, or the Attendance tab on the person's profile.
2. Choose Open this day on a Needs review row. The register opens on that company and date with the person's row open.
3. Read the sessions behind the day and use Edit to correct the original record.
4. Reload the page. A corrected day leaves Needs review, and leaves Alerts too.

## Resolve a clock-in that was never closed
- id: people-attendance-resolve-open
- area: people
- status: published
- keywords: resolve; open session; forgot to clock out; never clocked out; still clocked in; missed clock out; close session; overnight
- links: Attendance register -> /attendance; Alerts -> /alerts
- screens: /attendance; /alerts

A register row whose clock-in started on an earlier day shows "Since 14 Dec, 9 AM · Open 4d 2h" and Resolve, even if it was only last night (for example 11:50 PM, seen after midnight). A clock that started today shows only "since 09:00". Resolve opens that session on the same screen.

1. Choose Resolve (or Resolve the open session on its Alerts row).
2. The finish date starts on the original day; for overnight work pick the next day. Enter the actual finish time and a reason. Forgot to clock out fills the reason.
3. Choose Close session, then Done. Later dates with no work, record or leave may be offered: choosing one opens Add missing attendance with that date already selected and the times blank. Enter times only if the person really worked that day. If the clock was closed exactly at midnight, the next day is offered too. Once saved, the optional dates refresh and the Resolve panel says the session is now closed.

## Recorded work on approved leave
- id: people-attendance-work-on-leave
- area: people
- status: published
- keywords: work on leave; worked on annual leave; recovery leave overlap; recorded work leave day; leave review cue
- links: Attendance register -> /attendance
- screens: /attendance

A row can say "Recorded work (8h 10m) on approved Annual Leave" (or Recovery Leave) in Needs review. Hours count on each day they fall on; a clock still open is "Open clock", never counted; half days are not flagged. HR Admin can open Review (next topic). A reviewed row shows "Reviewed: kept (no leave restored)", "Reviewed: restored half a day" or "Reviewed: restored one day" and leaves Needs review for that reason; if the status cannot load, the row says so and stays.

## Review work done on approved leave
- id: people-attendance-review-work-on-leave
- area: people
- status: published
- keywords: review work on leave; restore leave; restore half day; restore one day; keep leave charge; worked on approved leave; give back annual leave; leave day review
- links: Attendance register -> /attendance
- screens: /attendance

Only an HR Admin of the person's company can do this. On a register row that says work was recorded on approved leave, choose Review. The panel shows the original charge, how it was paid for, the time recorded on that day and, for information only, any related Recovery Leave window (that time is not proof of an earned credit). Nothing is ever refunded automatically from clocked hours.

1. Choose Review and read the facts.
2. If the day can be changed, choose Keep (no leave given back), Restore half (0.5 day) or Restore one day, and enter the reason. The reason is required and kept in the audit history.
3. Choose Continue, read the sentence, then Confirm. If the day's records changed after you opened it, reload and review again. A decision cannot be changed. Saving the same choice twice records it once. The person is not notified. The row then says Reviewed (kept, restored half a day or restored one day); it stays in Needs review only if a Recovery window for that day still waits for HR to verify it, which is a separate check.
4. If the panel says "Review only", no change can be made there. This covers Recovery Leave, half days, any public holiday (even one that was charged), days paid from more than one source, work that may already be covered by Recovery credit (a window with no credit, request or entitlement does not count), an open clock, overlapping or edited records and requests already adjusted. The panel gives each reason in plain words. Speak to the person and use HR's normal adjustment process.
5. If the panel says it could not load, try again; do not assume nothing is there.

## Finish onboarding a new employee
- id: people-onboarding
- area: people
- status: published
- keywords: onboarding; invite employee; send invitation; give access; hr role; assign role; employee role; reporting manager role; module access; review access; resume onboarding; new hire access; who can finish; employee login
- links: Employees -> /employees
- screens: /employees/[id]/onboarding; /employees/[id]

Onboarding is one page for one person, opened when you add an employee. It lists six steps: Add employee, Complete profile, Invite, HR roles, Module access and Review. Each says if it is done, blocked or waiting, who can finish it and what to do next. An HR Admin of the employee's company can invite the login and give the Employee and Reporting Manager roles. You can leave and come back: nothing is repeated.

1. Open the employee's Onboarding page and read the next action at the top.
2. Enter the work email in the plan and press Invite and link. An existing account is linked; no second invitation is sent.
3. Choose the roles (Employee, Reporting Manager, or both) and the module access, and save the plan. Saving gives no access by itself.
4. Open Review, tick the confirmation and apply what you are allowed to apply. HR Admin, Finance, CEO, CTO and System Administrator roles, and module access, are shown with who can apply them.
5. Come back any time: the employee, invitation, roles and access already given are reused.

## Correct a mistaken pay record
- id: people-correct-pay
- area: people
- status: published
- keywords: correct pay record; wrong salary; salary entered by mistake; joining date salary; fix opening salary; correct effective date; pay history correction; mistaken pay
- links: Employees -> /employees
- screens: /employees/[id]

Use Correct pay record on the Compensation tab's history when an entry was wrong, for example the current salary entered with the joining date. Use Update pay for real raises, promotions and scheduled changes. The correction changes that entry in place; the original values stay in the audit trail with your reason and the date. HR Admin or Finance of the employee's company can correct a record.

1. Open the person's Compensation tab and find the entry in the history.
2. Press Correct pay record on that entry and change the amount, the allowances or the effective date.
3. Read the old and new values, the pay in force today before and after, and any warnings, then enter the reason (5 to 500 characters).
4. Save. If a scheduled pay change is based on the entry, cancel it first; the page says so.
5. If the page says an approved payroll run or a final settlement is affected, tell Finance: nothing in payroll was changed and it needs a review.

## A payroll run says it is on hold
- id: people-payroll-hold
- area: people
- status: published
- keywords: payroll on hold; payroll hold; leave encashment; days amount pending; cannot submit payroll; cannot approve payroll; cannot mark as sent; re-check for new lines; payroll run cannot be approved
- links: Payroll -> /payroll
- screens: /payroll/[id]; /approvals

A payroll run is held when it has a leave-encashment line, which is a number of days and not money yet, or when an eligible leave-encashment entry for the month has no line on the run. A held run cannot be submitted, approved at either step or marked as sent. The page and the Approvals screen say which case it is. JARVIS cannot change payroll: use the screens.

1. Open the run. Days of leave encashment are shown as "N days - amount pending" and are left out of every money total; the totals say "partial". Re-checking does not turn those days into money.
2. If the message says a leave entry was added after the run was generated and the run is a draft, press Re-check for new lines. It adds the missing line once. Pressing it again adds nothing.
3. If the run is already submitted or approved, Re-check is not offered. While it still waits for approval, reject it so that Finance can start again; the leave entry is picked up by the next run for that month. An approved run cannot be rejected from the app: ask the administrator.
4. The automatic leave-encashment line has no Delete. Do not delete lines or a whole run to clear a hold: the next run regenerates the line and holds again. Rejecting or deleting only restarts the run. The money value of leave encashment needs a separate rule that has not been agreed, so ask the owner.
5. A run that was already marked as sent stays as history, with its original sent date. Days on it are a quantity, not a payment, and this page does not confirm that anything was paid.

## A payroll run is submitted but no approver has it
- id: people-payroll-not-with-approver
- area: people
- status: published
- keywords: payroll submitted nobody approving; payroll stuck submitted; send for approval; payroll not in approvals; payroll run not with approver; approver cannot see payroll run
- links: Payroll -> /payroll
- screens: /payroll/[id]

Rarely, a payroll run shows as submitted but was never sent to an approver, because the connection dropped while it was being submitted. Finance can send it from the run's own page.

1. Open Payroll and open the run. If it was never sent to an approver, the page says "Ready to send for approval." and shows Send for approval (the line goes away while the send is in progress).
2. Press Send for approval once. The run goes to the first approver; its lines and amounts are not changed.
3. If the page says "We couldn't confirm the change. Refresh to check the status.", refresh before pressing anything again. Once the run is with an approver the button is no longer shown.
4. The button is not shown for a run that already has an approval decision, an authorisation or a sent date. Ask the administrator about such a run. While a run is on hold for leave encashment the button is shown but cannot be pressed, and the page gives the hold as the one reason.

## Things a leaver has not handed back
- id: people-leaver-asset-returns
- area: people
- status: published
- keywords: leaver; outstanding returns; laptop return; final settlement; settlement rate; handed back
- links: Employees -> /employees
- screens: /assets; /employees/[id]

A laptop, phone or card issued to one person is tracked on the Assets page, which is separate from stock and project equipment. A leaver's profile shows what has not been handed back.

1. Open the Assets page: the Outstanding returns card lists people who have left, or are leaving, and still hold something. Open the person's profile to see the same list as a banner.
2. Press Return when it is handed back. The page reports the result only after it is saved; a refusal is shown as a refusal.
3. In the final settlement, loans and cash advances stay in the currency they were entered in. If any claim, loan or advance is in a currency other than the salary currency, the page lists each with its own currency and shows "Total not available" instead of one combined total.
4. The leave-encashment daily rate shows who saved it and when; a later rate replaces it and both stay in the audit history.
