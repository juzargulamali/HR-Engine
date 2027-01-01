# Staff guidance (approved, staff-facing): the shared knowledge JARVIS answers from

These files are part of the Enginious Map. They are the **only** Enginious OS knowledge JARVIS gives to staff: plain words, the screens people click, no code paths, SQL, migration names or permission internals (a test keeps it that way, and checks every link against the app's real pages).

| File | Area |
|---|---|
| [`sales.md`](./sales.md) | Sales & CRM (the first module with detailed guidance and live JARVIS actions), including Events & Exhibitions and Outreach; plus one topic, Open the enquiries still awaiting a first response (Batch 4 R3, local only) |
| [`people.md`](./people.md) | People & HR: where to find it, plus six topics for the employee directory and profile (add an employee, finish the remaining steps, confirm an employee's leave balances, change job title or pay, add or renew a document, find an employee's account and module access); and, from HR Batch 1 (local only, not merged), fifteen topics: what a leave request will use and advance leave, Recovery Leave days and the limit per break, a manager confirming work on approved leave, the second reviewer for a balance change, ending employment, a scheduled exit, correcting an exit date, rehire and the access review, "Your access has ended", an HR or Finance person's own correction request, HR roles for one or all companies, reporting manager rules, payroll review and submit, the payroll reconciliation file, and the final settlement statement; and, after the HR Batch 1 correction round, two more: leave requests waiting for HR (naming a reviewer, agreeing to an advance, deciding a Recovery exception) and Recovery Leave credits (last usable date, hold, release and extend); and, on 2026-12-24 (local only), the payroll topics rewritten for the new roles (HR prepares and submits, Finance checks, the CEO or CTO approves), the leave review topic rewritten for the months shown and Refresh the months, and one new topic, checking or approving a payroll run; and, in the correction of 2026-12-24 (local only), one more new topic, Leave pay differences (HR confirms the leave record, Finance verifies and carries its figure, the locked line, withdrawing a wrong figure, a month on hold), with one step changed in each of the leave review, payroll prepare, payroll check and reconciliation file topics; and, in the closeout of 2026-12-24 (local only), one more new topic, If you disagree with a leave pay difference or a pay correction (owner decision: HR or Finance takes it to the CEO or CTO), and the Leave pay differences topic now says HR and Finance on one correction are two different people; and, in the Batch 4 R3 correction (local only), one more topic, Change a manual attendance entry, with leave booked across or after a last day, the rehire hold and the required rejection reason added to the existing leave, exit, rehire and settlement topics; and one topic on which company Attendance, Payroll and Letters open (Batch 4 R3, local only) |
| [`projects.md`](./projects.md) | Projects & Tasks and Operations: 70 topics by role and screen (the office board: adding, revoking, reading and changing what it shows; Operations Overview, project health labels and Upcoming Work for Operations Managers, the equipment booking review, finished projects' chats under Archived, My Work, the Work page, the Project Plan and its Excel import, tasks, blockers, review, timeline, site bookings, files, people, feedback and scope, equipment, handovers, completion, project chat). Guidance only: JARVIS reads no Projects record and has no Projects action |
| [`inventory.md`](./inventory.md) | Inventory, 12 topics: where to find it, Today in the warehouse, one equipment job (prepare, pick, send, receive and inspect), sending and receiving a transfer, receiving a new delivery, giving equipment and receiving it back, finding where a unit is and whether it is available, History, Setup, and labels and scanning |
| [`general.md`](./general.md) | My Day (with the Operations card for Operations Managers), approvals, JARVIS itself |

## Format of a topic

```
## Title people would recognise
- id: lower-case-with-hyphens        (never reuse or change an id)
- area: sales | projects | inventory | people | finance | general
- status: published | draft          (only published topics reach JARVIS)
- keywords: phrase one; phrase two   (the words people really type)
- links: Label -> /path; Label -> /path   (real screens only)
- screens: /path; /path/[id]             (the screens this topic is the guide FOR, as the app's routes; a record's own page is written with [id])

One or two sentences of summary.

1. The clicks, in order.
```

## How guidance is approved and published (no retraining)

1. Someone suggests a correction: in JARVIS, "Suggest a correction" under a guidance answer (stored for review, see `../modules/jarvis.md` section 13), or directly as a pull request.
2. A reviewer checks it against the screens and the module reference, edits the topic here (or adds one as `draft`).
3. Run `npm run build:jarvis-knowledge`. It writes `apps/web/src/lib/jarvis/knowledge/published.generated.ts` from the `published` topics.
4. Open a pull request with both files. The web tests fail if the generated file does not match these files, so an unpublished edit cannot merge half-done.
5. After review and merge, the normal deployment makes it live. JARVIS reads the generated file: nothing is retrained and no suggestion becomes shared knowledge before this.

**How a topic is found.** JARVIS matches a question to these topics by meaning (the title, the keywords, the summary and the menu's name for the topic's screens all count), and uses `screens` to answer "What can I do here?" for the page the person is on. Write the title and keywords in the words people use; list every screen the topic explains. A screen with no topic gets an honest "no approved guidance yet".

Personal preferences ("What JARVIS remembers") are separate: they are per person, stored in the database, and never become shared knowledge.
