# Staff guidance: Projects & Tasks

Approved, staff-facing guidance. JARVIS answers "how do I" questions from the topics below that are marked `published` (see [README](./README.md)).

## Projects and tasks
- id: projects-where
- area: projects
- status: published
- keywords: project; projects; task; tasks; my work; my tasks; milestone; project calendar; project plan; handovers; new project
- links: My Work -> /projects/work; Projects -> /projects; Project calendar -> /projects/calendar
- screens: /projects; /projects/work; /projects/calendar

Your own tasks are under My Work; the Projects page lists the projects you can see. A project opens on the Tracker for the people who manage it and on Work for everyone else. Tracker, Work, Timeline, Equipment and Files are the tabs; Team and Feedback & changes are in the project header, and the rest is under Manage project. The project's conversation is its group in Chat. JARVIS cannot read or change projects yet: use the screens.

1. Open My Work for your tasks, the reviews waiting for you and the blockers you can clear.
2. Open Projects for the directory and choose a project. It opens on Work.
3. Read What needs doing at the top of Work: it lists what needs you and what is waiting on someone else.

## My tasks in projects: My Work
- id: projects-my-work
- area: projects
- status: published
- keywords: my work; my tasks; waiting for my review; review queue; blockers; blocked task; who can unblock; sent for review; overdue task; start a task; submit for review; mark done
- links: My Work -> /projects/work
- screens: /projects/work

My Work keeps three things apart: My tasks, Waiting for my review and Blockers I can help clear. Work you sent for review is listed as waiting on someone else. A task that depends on an unfinished task shows "Waiting on <task>" until that task is done; it never blocks you. A task opens in a panel beside the list.

1. Open My Work and choose My tasks, Waiting for my review or Blockers I can help clear.
2. Open a task. The top says where it stands, when it is due, what blocks it and who can unblock it.
3. Use the main button: Start, Send for review or Mark done on your own task; Accept and complete or Request changes on a review.
4. Add a comment on the task if something needs saying about that task.
5. Close the panel to return to the same list.

## A project's Work page
- id: projects-work-page
- area: projects
- status: published
- keywords: work page; what needs doing; next action; needs you; waiting on someone else; delivery summary; next milestone; site booking; equipment draft; import failed; waiting for warehouse; recent activity; project manager
- links: Projects -> /projects
- screens: /projects/[id]/work

Work is where a project starts. What needs doing is first: under Needs you are blockers you can clear, reviews, your overdue tasks and, for the Project Manager, overdue milestones and equipment decisions; under Waiting on someone else is everything that is another person's step. Each line shows its owner and due date, or says that none is recorded. The Project Manager also gets a delivery summary: next milestone, next site booking and equipment.

1. Open the project. Work is the first tab.
2. Read Needs you and open a line to go to that task or record.
3. For equipment, the Project Manager opens Equipment to review a draft and submit it; nothing is submitted for you.
4. If the line says Import failed, press Import the handover equipment to try again, or open Equipment.
5. Use Recent activity and Go to for the timeline, files, dependencies and site bookings. Project details shows, from the accepted handover, the agency, the notes for the Project Manager and, for the Project Manager and Operations, the site contact.

## Project chat
- id: projects-chat
- area: projects
- status: published
- keywords: project chat; project discussion; discussion tab; message the project team; chat group; mention; unread messages; reply to the team; discussion moved to chat
- links: Projects -> /projects
- screens: /projects/[id]/work; /projects/[id]/discussion

Each project has one group in Chat, named by the project's reference and name. It replaces the Discussion tab: the earlier messages are in the group. Everyone on the project's team is in it, and so are the company's Operations Managers, shown with Operations beside their name; nobody else sees it; the project says so. Type @ to mention a team member: they see a red marker on the Chat button. A finished project's conversation can be read but not added to. Comments about one task stay on that task.

1. Press the Chat button at the corner of any page and choose the project under Projects.
2. Or open the project and press Chat in its header.
3. Write your message; type @ and choose a name to mention someone.
4. An old Discussion link opens the same group. A completed or archived project's group is under Archived.

## Work on a task's files in English and Arabic
- id: projects-working-files
- area: projects
- status: published
- keywords: working files; english folder; arabic folder; submit for review; protected copy; verified; evidence; file changed; reselect; large file stays in microsoft; open working folder; files from sales; later change from sales
- links: My Work -> /projects/work
- screens: /projects/[id]/work/tasks/[taskId]

Files from Sales (Project Files, Tracker and Work) lists the drawings and brief Sales handed over, with their language. A later drawing shows beside the accepted one with Review this change; until then everyone keeps the accepted file. Only the newest reviewed change is current, in any review order. Your task shows what is needed, the one language that applies and the accepted inputs.

1. From My Work open your task and press Open working folder (English folder or Arabic folder when both apply); it opens the folder in Microsoft under your own sign-in in one click. Hardware-only tasks have no folder.
2. Save your export in that folder in Microsoft or the synced Windows folder; a saved file is never submitted by itself.
3. Come back to the task tab: the list refreshes once by itself (press Refresh list if you do not see your file), then press Submit for review next to the file you want reviewed, once.
4. If it says the file changed, select the latest version. Wait for Verified: a reviewer cannot approve a file whose protected copy cannot be checked.
5. Approving an output approves only the submitted file named on the screen, never a finished video. Files over the size limit and video stay in Microsoft for now. If no folder is ready, ask the Project Manager to press Prepare working folder.

## Upload, open and submit task files kept in Microsoft
- id: projects-microsoft-files
- area: projects
- status: published
- keywords: upload file; open file; download file; check again; copying; submit again; submit for approval; supported file types; large file phone onedrive; file stays in microsoft; file changed; name already exists; file from sales opens
- links: My Work -> /projects/work; Handovers -> /projects/handovers
- screens: /projects/[id]/work/tasks/[taskId]

When your company keeps files in Microsoft, the task shows Upload file instead of the older steps; Submit an output points you to it. Files go straight to Microsoft and nothing is copied into the app. Video, audio, images, design, 3D, CAD, documents and archives are accepted; programs and macro files are not, and archives are not checked for harmful content. If a type is refused, ask the owner to add it. A file from Sales opens through Enginious OS, never a SharePoint link.

1. Press Upload file under the language and choose one or more files. They upload one after another with progress and a Cancel button. A name already in the folder is never overwritten: upload it as "name (2)" or open the one there. If the screen says the upload could not be confirmed, nothing was recorded and nothing was sent again: look in the folder, and if your file is there press This is my file (select the file you uploaded); if it is not, upload it again. The app only records an upload on its own when it can prove it was you, in this folder, and the file is unchanged since it finished; otherwise it never guesses, and you choose the file yourself with This is my file: the screen then lists the files found in the folder, nothing is recorded until you press This is my file, and Check again only looks at the folder (it does not upload again; if the folder could not be read completely it says so and does not say the file is missing). On a phone, for a very large file, use the OneDrive app to save it into the task's folder, then press Refresh.
2. Press Open to look at a file or Download to save it. The address is made at that moment and is not kept; an address already opened may keep working until it expires, and a file that is no longer the recorded version is not opened.
3. Press Submit for approval next to the file. The reviewer sees a protected copy, never your working file. While it is being made the row says Copying: wait, then press Check again (it only looks, and works after a reload). The row never says Submitted until the copy is finished. After about ten minutes the button becomes Submit again, which starts a fresh copy.
4. If the file changes while it copies, or before approval, the screen says it changed: submit the latest version. If it says protected submission is not available yet, the owner has not confirmed the Protected folder or the check has expired: tell your Project Manager.
5. Anyone with access to the SharePoint site can also add or see files in the working folder directly in Microsoft; the app controls only what it shows and what can be submitted. A Sales file you open from Files from Sales shows as changed if Sales edits it: ask Sales to clear the current version. On the delivery plan, a project kept in Microsoft does not offer Upload here: a note says so and links to Your files for this task, where you upload the file (it goes straight to the project's Microsoft folder); then press Choose an existing file to attach it; it appears there as "Microsoft: name" (not confirmed on the live system yet). A Microsoft file can be attached as a reference or as installation evidence only, not as a workshop photo, and only if you are in the Microsoft file pilot for this project; people on the project who are not in the pilot do not see Microsoft attachments on the plan. The plan opens the exact version recorded; if the file was edited in Microsoft since, it is not opened. Submitted outputs, protected copies and restricted files are never offered. A line that belongs to no task has no link: upload in a task's folder first. If the screen says it could not check where files are kept, no upload is offered; reload to try again; if the list of files could not be loaded it says so.

## Accept a Sales handover
- id: projects-handover
- area: projects
- status: published
- keywords: handover; accept handover; ask sales a question; clarification; delivery brief; project manager; assign project manager; new project from sales; handovers waiting
- links: Handovers -> /projects/handovers; My Work -> /projects/work
- screens: /projects/handovers

When Sales wins a job, the handover comes to Projects. Handovers waiting on you are listed first, the longest wait at the top, however many older finished ones there are. My Day opens the exact brief. The brief starts with the agreed scope, the site and dates with the agency, the equipment, the dependencies and risks, the site contact Sales chose, and any question you already asked Sales.

1. Open the handover from My Day, or open Handovers.
2. Read the brief.
3. Press Accept handover to create the project with you as Project Manager; it opens on the project's Tracker, and Sales is told in the app.
4. Or press Ask Sales a question; the handover goes back to Sales and you are told when they resubmit. While you hold the brief you can also press Withdraw and say why; an accepted handover cannot be withdrawn.
5. Accepting twice opens the same project: a second one is never created. Under Files from Sales, open the drawings and brief Sales chose for the project and press Mark received for each one you have. Receipt is separate from accepting. If a file is missing or out of date, ask Sales a question. After you accept, everyone assigned to the project can open these files, in any department; someone only booked on a site shift cannot.

## The Projects page: every project you can open
- id: projects-list-overview
- area: projects
- status: published
- keywords: project directory; all projects; completed projects; archived projects; next milestone of a project; summary only; who is the project manager
- links: Projects -> /projects; My Work -> /projects/work
- screens: /projects

The Projects page lists every project you can see, with its Project Manager, status and key dates. Needs you at the top links to what waits for you across projects. A project you work on opens in full; any other project opens a short summary beside the list, because its plans, chat and files are for its team. The Next milestone column is filled only for projects you are part of.

1. Open Projects & Tasks, then Projects.
2. Type in the search box to find a project by name, reference or Project Manager.
3. Use Show to switch between Ongoing and Completed and archived, and Kind, Status, Company or Event edition to narrow the list. Press Clear to remove the filters.
4. Click a column heading such as Key dates or Status to sort, or choose Board to see the ongoing projects by status.
5. Click a project to open it. All projects on the project brings you back to the same list. A project with work packages shows a small count under its name, such as 1/3 work packages, with review beside it when one waits for review. Press it to open them.

## Start an internal project
- id: projects-new-internal
- area: projects
- status: published
- keywords: new internal project; create a project; add a project; internal project; accountable owner; project reference code; set code; ongoing work; showroom project; no client project
- links: Projects -> /projects; New internal project -> /projects/new
- screens: /projects/new; /projects

An internal project is for work with no client and no Sales enquiry, such as showroom technology or maintenance. Only a founder, or someone a founder allowed to assign Project Managers, can create one; everyone else does not see the button. The person you name as accountable owner becomes its Project Manager. Client projects are never created here: they start when a Project Manager accepts a Sales handover. Pressing Create project twice makes two projects, so press it once.

1. Open Projects and press New internal project.
2. Enter the Project name and choose the Accountable owner. With more than one company, choose the Company first.
3. Open Add more details if you want a Start date, End date, Ongoing work or a Brief.
4. If the form says the company has no project reference code yet, a founder sets it with Set code first.
5. Press Create project. The new project opens in Planning.

## Put a project on hold, resume it or reopen it
- id: projects-status
- area: projects
- status: published
- keywords: put a project on hold; hold a project; resume a project; review date; archive a project; reopen a project; edit project details; manage project
- links: Projects -> /projects
- screens: /projects; /projects/[id]/work

The Project Manager, a temporary project leader or a founder moves a project on, holds it or resumes it from Manage project in the project header. The Project Manager or a founder can also drag the project in the Projects card view. One step forward needs nothing more; going back or skipping a step needs a reason; a hold needs a reason and a review date. Completing has its own page, Complete project. Reopening a completed project is only for founders and people a founder allowed to reopen.

1. Open the project, press Manage project and choose Change status. Or on Projects choose Board and use Move to on the card.
2. Choose where it moves under Move to, fill in the Reason, or Why is it on hold? and Review date, and press Save status.
3. To bring a held project back, choose Resume: it returns to the stage it was held from.
4. To change the name, dates, location or priority, choose Manage project, then Edit details, and press Save details.
5. To reopen a completed project, choose Manage project, then Reopen project, say why, and press Reopen.

## The project calendar
- id: projects-calendar
- area: projects
- status: published
- keywords: project calendar; my calendar; company calendar; task deadlines; review requests; milestones; site bookings; month view; week view; agenda; time zone; project dates; project spans
- links: Calendar -> /projects/calendar; My Work -> /projects/work
- screens: /projects/calendar

Calendar has two views. My calendar shows your own task deadlines, the reviews waiting for you, the milestones of projects you are on and the site bookings made for you. Company calendar shows only each project's reference, name, status and start and end dates, never its tasks or bookings. Nothing can be changed here: click an entry to open the project and change it there. Deadlines are plain dates; timed site bookings show the site's own time first.

1. Open Projects & Tasks, then Calendar.
2. Choose My calendar or Company calendar.
3. The calendar opens on the week. Choose Month, Week or Agenda, and use the arrows or Today to move through time.
4. On a phone, open the Filters line first. On My calendar, tick what to show under Show only (the chosen ones are filled in), choose a zone under Show times in, and press Apply.
5. Click an entry to open its project. Press Back to Calendar there to return to the same date, view and filters. A site activity reads the same in Month, Week and Agenda as on the Site schedule: Started only after the Project Manager recorded the start, Finished once it is marked done.

## Add a task to a project
- id: projects-add-task
- area: projects
- status: published
- keywords: add task; new task; create a task; assign a task; give someone a task; needs review; depends on; collaborators; task for myself; who can assign tasks
- links: Projects -> /projects; My Work -> /projects/work
- screens: /projects/[id]/work

Anyone on a project can add a task for themself from the project's Work page. A department head can also give tasks to the people in their team, and the Project Manager to anyone on the project. Three fields are enough: what needs doing, the assignee and the due date. The rest (department, deliverable, milestone, priority, review, dependencies, collaborators) is under Add more details. A person given a task by someone else is told.

1. Open Projects, choose the project and stay on Work.
2. Press Add task in the task list.
3. Fill in What needs doing, choose the Assignee and set Due.
4. Open Add more details only if needed. A department head or the Project Manager can tick Needs review so that someone else accepts the work.
5. Press Add task. It appears in the list as To do.

## Report or clear a blocker on a task
- id: projects-task-blocker
- area: projects
- status: published
- keywords: blocker; blocked; report a blocker; task is stuck; clear blocker; unblock; who can unblock; cannot mark done; waiting on someone; blocked task
- links: Projects -> /projects; My Work -> /projects/work
- screens: /projects/[id]/work; /projects/[id]/work/tasks/[taskId]

When something stops a task, its assignee, the department head or the Project Manager reports a blocker on the task: what is in the way and who is responsible for unblocking it. That person is told, and the Project Manager is told as well when someone else is named. A blocked task shows Blocked in the list and cannot be marked done until the blocker is cleared. The assignee, the department head, the Project Manager or the named person can clear it.

1. Open the task from the project's Work page or from My Work.
2. Press Report a blocker.
3. Write What is blocking it and check Who is responsible for unblocking it (a person is suggested; change it if someone else can clear it).
4. Press Report blocker.
5. To clear it later, open the task, press More, choose Clear blocker, add a note if useful and press Clear blocker.

## Send a task for review and review it
- id: projects-task-review
- area: projects
- status: published
- keywords: send for review; ready for review; review a task; accept and complete; request changes; withdraw from review; waiting for your review; who reviews; needs review; sent back
- links: My Work -> /projects/work; Projects -> /projects
- screens: /projects/[id]/work; /projects/[id]/work/tasks/[taskId]

A task marked Needs review is finished by someone other than the person who did it: the head of its department or the Project Manager. The assignee starts it and sends it for review; the reviewer is told and accepts it or asks for changes with a reason; the assignee is told the result. Nobody reviews their own work. A task without Needs review is simply marked done by its owner. A blocked task cannot be accepted until the blocker is cleared.

1. Assignee: open the task, press Start, and when the work is finished press Send for review.
2. Reviewer: open the project's Work page and look under Waiting for your review, or open My Work, then press Review.
3. Press Accept and complete to finish the task.
4. Or press Request changes, write what needs changing and confirm. The task returns to In progress.
5. Assignee, before a decision: open Status on the task and choose Withdraw from review to take it back.

## Change a task's due date
- id: projects-task-due-date
- area: projects
- status: published
- keywords: change due date; move a deadline; new due date; reschedule a task; why is the date changing; dependent tasks; deadline changed; overdue task; postpone a task
- links: Projects -> /projects; My Work -> /projects/work
- screens: /projects/[id]/work; /projects/[id]/work/tasks/[taskId]

The assignee, the department head or the Project Manager can change the due date of an open task. A reason is asked for and kept in the task's history with the old and new date. Nothing else is moved for you: if other tasks depend on this one and would now start before it finishes, they are listed so you can review them with their owners. When the assignee moves the date, the Project Manager and the department head are told; when one of them moves it, the assignee is told.

1. Open the project's Work page (or My Work) and find the task.
2. Press the pencil beside its due date, in the list or on the task.
3. Choose the new Due date and fill in Why is the date changing?
4. If dependent tasks are listed, read them and tick I have seen this and will review them.
5. Press Save due date.

## Milestones and deliverables
- id: projects-milestones-deliverables
- area: projects
- status: published
- keywords: milestone; add milestone; accept milestone; deliverable; add deliverable; department deliverable; change status; progress; required milestone; reopen milestone; manage milestones
- links: Projects -> /projects
- screens: /projects/[id]/work

Milestones are the points a project is accepted against; deliverables are pieces of work given to one department. The Project Manager adds and changes both. The head of the responsible department can update a deliverable's description, date and status and gives its work out as tasks. Progress counts accepted required milestones only. A milestone is accepted once its deliverables are closed, and a deliverable once its tasks are. Deferring, cancelling or reopening needs a reason.

1. Open the project's Work page and open Milestones & deliverables at the bottom (or press Manage milestones).
2. Project Manager: press Plan in the task list and choose Add milestone or Add deliverable; for a deliverable choose the Department team and the Milestone.
3. Press Edit to change one. A changed date asks why.
4. Press Change status, choose the New status, give the reason if asked and press Change status.
5. To accept, first close what belongs to it: a deliverable's tasks, a milestone's deliverables.

## The project timeline: Delivery and Site
- id: projects-timeline
- area: projects
- status: published
- keywords: timeline; project timeline; delivery timeline; site timeline; site production timeline; project plan; add timeline item; suggested stages; change a date; timeline bars; plan calendar; project calendar view
- links: Projects -> /projects; Project calendar -> /projects/calendar
- screens: /projects/[id]/plan

Timeline is the project's plan. Choose Delivery (the build) or Site (what happens on site) and show it as a List, a Calendar or a Timeline of bars; switching the view never changes a date. The Project Manager, a temporary project leader or a founder changes the plan; everyone else on the project reads it. Nothing reaches the client unless an item is ticked for the client timeline and a version is issued from Files & client plan. A finished project's plan is read-only.

1. Open the project and choose Timeline.
2. Choose Delivery or Site, then List, Calendar or Timeline.
3. On an empty plan press Create suggested stages to start from the suggestion, or press Add item.
4. In Add item fill What and choose When: Dates, Date and time at the site, or Not scheduled yet. Then press Add item.
5. Use Edit to change an item (give a reason when the dates change) or Delete to remove it. An item that a site booking uses cannot be deleted until the booking is cancelled.

## Book people on site
- id: projects-site-bookings
- area: projects
- status: published
- keywords: site booking; book someone on site; book a person; on site; double booking; overlap; conflict; check conflicts; confirm booking; tentative booking; cancel booking; travel time; preparation time; who can book
- links: Projects -> /projects; Project calendar -> /projects/calendar
- screens: /projects/[id]/plan

A site booking reserves one person at a site, in the site's own time, with preparation and travel time. The Project Manager books anyone on the project; a department head books the people of their own team. A booking starts as tentative. Confirming compares it with the person's confirmed site bookings on every project: an overlap stops it, unless a founder or someone a founder gave site-conflict authority to confirms it with a reason. The person is told when they are booked, changed or cancelled.

1. Open the project, choose Timeline, then Site.
2. Under Site bookings press Add booking. Choose Who is booked, the Site / location, the time zone of the site, Starts and Ends, then press Add booking (tentative).
3. Press Check conflicts to see the person's overlapping bookings. Projects you cannot see are only counted.
4. Press Confirm booking. If it is refused for an overlap, change the time or the person, or ask someone with site-conflict authority to use Confirm even if it overlaps (needs a reason).
5. Use Edit to change a booking (changing who, when or the travel time makes it tentative again) or Cancel booking to cancel it.

## Dependencies on others
- id: projects-dependencies
- area: projects
- status: published
- keywords: dependency; dependencies on others; waiting for; standbuilder; power and network; structure ready; site access; access permitted; confirm a dependency; not yet confirmed; expected date; responsible organisation
- links: Projects -> /projects
- screens: /projects/[id]/plan

Dependencies on others are things outside the team that must happen first: structure ready, power and network, access, the standbuilder's work. They are on the Site plan and are a record for the team only: nothing is sent to anyone. The Project Manager adds and updates them; everyone on the project can read them. A new dependency always starts as Not yet confirmed: set Confirmed or Not possible with Edit.

1. Open the project, choose Timeline, then Site.
2. Under Dependencies on others press Add dependency.
3. Fill What are you waiting for, choose the Kind, and add the Expected date and the Responsible organisation. Then press Add dependency.
4. When the other party confirms, press Edit, set Confirmation to Confirmed and press Save dependency.
5. Tick Offer this on the client timeline only if the client should see it in the next issued version.

## Files and the client plan
- id: projects-files-client-plan
- area: projects
- status: published
- keywords: project files; upload a file; add a link; documents; completion evidence; restricted file; remove a file; client timeline; client plan; issue the timeline; issue a new version; download pdf; record as sent; client acceptance; outdated timeline; out of date
- links: Projects -> /projects
- screens: /projects/[id]/documents

Files & client plan holds the project's files and links and the client timeline. Anyone on the project can add and open files and links, and remove what they added; the Project Manager can remove any, and alone sees files marked Restricted. The client timeline shows only what was ticked for the client. Issuing freezes a numbered version and sends nothing; sent and accepted are recorded separately by the Project Manager. If the plan changes later, the latest version is marked Outdated until a new one is issued.

1. Open the project and choose the Files tab.
2. To add a file choose Upload a file, pick the file, choose What is it and press Upload file. For a link choose Add a link and press Add link.
3. Project Manager: tick what the client sees (individual tasks only one by one), check What would be issued now, then press Issue this timeline (later, Issue a new version).
4. Press Download PDF and send it to the client yourself. Then press Record as sent and say how and to whom.
5. When the client agrees, press Record client acceptance and give the date and who accepted.

## Add or remove people on a project
- id: projects-people-access
- area: projects
- status: published
- keywords: add someone to a project; remove from project; project members; people and access; department team; department head; temporary leader; acting project manager; change project manager; who is on the project; sales link; project team
- links: Projects -> /projects; My Work -> /projects/work
- screens: /projects/[id]/people

People & access lists everyone on a project, their role and their department team. The Project Manager, a temporary leader or a founder adds and removes people. Only people who already have Projects access can be added. A removed person loses the project's details, files, notices and Chat group straight away. The Project Manager and a department head cannot be removed until someone else takes that role.

1. Open the project and press Team in the project header.
2. To add someone, choose them under Add a person, pick a department if you want one, and press Add to project.
3. To remove someone, press Remove on their row, choose who takes over their open tasks if asked, and press Remove.
4. For a department, press Add department team, name it and choose its head; use Department on a row to move a person.
5. The Project Manager or a founder can hand over while away: under Temporary project leadership choose a member and a last day, then press Appoint. End now stops it early.

## Feedback and scope changes on a project
- id: projects-feedback-scope
- area: projects
- status: published
- keywords: project feedback; add feedback; correction; scope change; propose a scope change; approve scope; reject scope change; decide scope; withdraw proposal; change request; extra work
- links: Projects -> /projects; My Day -> /
- screens: /projects/[id]/changes; /projects/scope-decisions/[scopeChangeId]

Feedback & changes keeps what was asked for after the job was agreed, and every change to the agreed scope. The Project Manager adds feedback as a correction or as a proposed change. Something outside the agreed scope needs a scope change proposal, and only a person with scope approval can approve or reject it, with a reason. Approving replaces the current scope; the original stays on record. No date or cost moves by itself, and a chat message never approves anything.

1. Open the project and press Feedback & changes in the project header.
2. Project Manager: press Record feedback, say who gave it, what was asked and whether it is a correction or a proposed change, then Save feedback.
3. The person responsible presses Update on the entry to set its status and say how it was resolved, declined or deferred.
4. Project Manager: press Propose a scope change, write the whole scope as it would read and the effect on dates, then Record proposal.
5. Scope approver: open the proposal from My Day or on this page, press Decide, choose Approve or Reject, give the reason and press Record decision.

## Complete a project
- id: projects-complete
- area: projects
- status: published
- keywords: complete project; close a project; finish project; completion; client confirmation; completion evidence; unfinished tasks; cancel or defer; completion note; signed handover; equipment still out
- links: Projects -> /projects
- screens: /projects/[id]/complete

Only the Project Manager, a temporary leader or a founder can complete a project. Nothing is marked done for you: every unfinished task, deliverable, milestone, piece of client feedback and upcoming site booking needs your decision and a reason. A client project also needs the client's confirmation. Completing does not return equipment: anything still out stays outstanding until the warehouse records its return. If the page says something could not load, press Retry; what you typed is kept.

1. Open the project, press Manage project and choose Complete project.
2. Under Unfinished work choose Cancel, Defer, Resolve or Decline for each item and write the reason. Apply to all sets a whole group at once.
3. For a client project choose the Kind of confirmation (E-mail reference, Signed handover or Uploaded confirmation), the date the client confirmed and who confirmed.
4. Write the completion note.
5. Press Complete project. The list under Before you can complete the project shows anything still missing.

## Project history and reopening a project
- id: projects-history-reopen
- area: projects
- status: published
- keywords: project history; change log; who changed the date; sales handover snapshot; completion record; reopen project; reopen a completed project; closed too early; what was agreed; history tab
- links: Projects -> /projects
- screens: /projects/[id]/history

History shows three things: the Sales handover as it was accepted, every completion with its evidence and the decisions taken, and the change log of dates, status, the Project Manager and people (the latest 100 changes). It is read-only. A founder, or someone a founder allowed to reopen projects, can reopen a finished project with a reason. The earlier completion stays in History, and anything cancelled or deferred at completion stays that way until the Project Manager reinstates it.

1. Open the project, press Manage project and choose History.
2. Read Sales handover for what was agreed, Completion and reopening for each completion, and Change log for who changed what and why.
3. To reopen a finished project, press Manage project and choose Reopen project. It is offered only to the people who may reopen.
4. Write why it is being reopened and press Reopen. The project returns to In progress.
5. The Project Manager then reinstates the cancelled or deferred items that still matter.

## Name the Project Manager for a handover
- id: projects-assign-project-manager
- area: projects
- status: published
- keywords: assign project manager; name the project manager; change project manager; who assigns the PM; handover waiting for a project manager; founder; PM assignment; choose a PM; handover submitted by sales
- links: Handovers -> /projects/handovers; Projects -> /projects
- screens: /projects/handovers

When Sales submits a handover, a founder, an Operations Manager, or someone a founder gave PM assignment to, names the Project Manager. Those handovers are listed under Waiting for a Project Manager to be named, the longest wait first. Only people with Projects access in that company can be chosen. The person you name is told, and then accepts the handover or asks Sales a question. You can change the Project Manager until the handover is accepted.

1. Open Handovers under Projects, or open the handover from My Day.
2. Read the brief: agreed scope, site and dates, equipment, dependencies and risks.
3. Choose a person under Project Manager and press Assign Project Manager.
4. To name someone else later, press Change Project Manager. On a live project it is under Team (People & access) and asks for a reason; both Project Managers are told.
5. If the person is not in the list, a founder gives them Projects access first.

## The Equipment tab of a project
- id: projects-equipment-request
- area: projects
- status: published
- keywords: equipment for a project; project equipment tab; equipment draft; imported from the sales handover; technology template; substitute; still out
- links: Projects -> /projects; My Work -> /projects/work
- screens: /projects/[id]/equipment

The Project Manager asks the warehouse for equipment on the project's Equipment tab. A project that came from Sales starts with a draft marked Imported from the Sales handover. A request is a Draft until you press Send to Warehouse; sending sets nothing aside; the warehouse does that next. Availability check from Sales shows what the warehouse found before the job was won, and says when the project has changed since. Equipment by site run shows each run with its request.

1. Open the project, then Equipment. Open the draft, or press New equipment request and Create draft.
2. Tick the site runs the request serves. Press Use these dates to take the suggested Leaves warehouse and Due back, or type them, then press Save the dates and site runs.
3. Use Add an item or Add from a technology template; change a line under More.
4. Press Send to Warehouse. If something is missing, the page says what.
5. Afterwards watch Reserved and Not covered yet; use Accept or decline for a proposed substitute, and Need to buy or rent for a shortage.

## Dispatch and return notes on a project
- id: projects-equipment-notes
- area: projects
- status: published
- keywords: dispatch note; return checklist; return note; acknowledge; confirm this list; report a difference; dispatch waiting for you; returned please confirm; equipment still out; download PDF; equipment not returned; finished project equipment
- links: Projects -> /projects; My Work -> /projects/work
- screens: /projects/[id]/equipment

Where your company uses dispatch notes, each time the warehouse sends equipment to a project or receives it back, a numbered note appears under Dispatch & return notes on the Equipment tab. The Project Manager acknowledges it or reports a difference; nothing waits for the answer and no equipment moves because of it. Equipment still out lists what has not come back. Completing a project does not return equipment: only the warehouse records a return.

1. Open the note from My Day, or open the project, then Equipment.
2. Read the lines. Press Acknowledge for a dispatch, or Confirm this list for a return.
3. If something differs, press Report a difference, tick the lines, choose what is different and press Send to the warehouse.
4. The warehouse answers it. Withdraw the report takes your report back.
5. Use Download PDF or Open to print for a copy of the note.

## From a won job to a finished project: who does what
- id: projects-won-job-to-finished
- area: projects
- status: published
- keywords: who does what; won job; handover to project; project workflow; next step; sales to projects; warehouse; dispatch; returns; complete project; start to finish; whose turn
- links: Handovers -> /projects/handovers; Projects -> /projects; My Work -> /projects/work; Requests -> /inventory/requests
- screens: /projects/handovers; /projects/[id]/work; /projects/[id]/equipment

A won job passes from Sales to a founder or Operations Manager, to the Project Manager, to the warehouse and back. Sales submits the handover. A founder or Operations Manager names the Project Manager, who accepts it: that creates the project and opens its Tracker (the Work page is one click away). The Project Manager adds the team, plans the tasks and submits the equipment request. The warehouse reserves, sends out and later records what came back. Completing the project does not return equipment.

1. Sales: confirm the enquiry as won, then prepare and submit the handover.
2. Founder or Operations Manager: open Handovers and press Assign Project Manager.
3. Project Manager: press Accept handover (it opens the Tracker, where you press Bring in accepted technologies, or Add technology / activation when the handover is a brief with no list of technologies), add people under Team in the project header, and add tasks on Work. Everyone added is in the project's Chat.
4. Project Manager: on Equipment, check the draft, tick its site runs and press Send to Warehouse; acknowledge the dispatch note when it comes.
5. Project Manager: use Manage project, Complete project when the work is done. Warehouse: record the returns; the Project Manager confirms the return list.

## The Tracker of a project
- id: projects-delivery-plan
- area: projects
- status: published
- keywords: tracker; project tracker; one row per activation; project plan; delivery plan; plan the project; break a technology into requirements; technologies and activations; requirements; summary of what needs attention; next site date; delegate a section; accountable owner; start from a sequence; bring in accepted technologies; raise a correction
- links: Projects -> /projects
- screens: /projects/[id]/delivery

The Tracker (called the Project Plan until December 2026) is where the Project Manager breaks each technology of an accepted job into what it needs, gives each piece an owner and dates, and sees what holds up delivery. Everyone on the project can read it. Sections: Hardware, Content, Apps, Engineering & integration, Site work; a simple job may use only Hardware and Site work.

1. Open the project and choose the Tracker tab (the project opens there for the people who manage it; also the card on Work, and where Accept handover takes you). Each activation is one row: owner, ready-by date, Hardware, Content, other work and the next action; each status is a short phrase with a thin bar (hover it for the full count, for example "0 of 2 finished · 1 draft"). Open a row to see its requirements; search, or choose Mine or Needs attention, to narrow the list.
2. Read the Needs attention line at the top. It keeps the critical items (open blockers, late or overdue work, an activation whose ready-by date has passed) and the next action in view; press it to open the next site date and every item, most urgent first. On a phone the line is short; press it to read the whole next step, and press Details under the project name to see the reference, Team, Feedback & changes, Chat and Manage project. Each item opens its row. Equipment that was only partly sent reads "Sent 1 of 5, 4 outstanding", never as delivered, and a requirement that was cancelled or deferred is shown as such, never as finished. A completed or archived project shows its history first and prompts only for equipment still out.
3. Project Manager: accepting a handover does not add anything to the plan. Press Bring in accepted technologies in the highlighted Next step panel at the top to add what the handover accepted (a manual step; pressing it again never duplicates or overwrites your edits), or press Add technology / activation with a quantity, an accountable owner and a ready-by date. On a plan with nothing in it yet (for example a handover that is a brief only), Add technology / activation and the Excel menu are in the middle of the page.
4. Open a technology and press Add requirement, or Start from a sequence (Moodboard, Storyboard, First draft and so on, each waiting for the one before; rename, add or remove steps, give each an owner and dates).
5. Use Who defines each section to hand a section to Engineering, Content, Programming or the Site Lead. Anyone can press Correction if something is wrong.

## Hardware and releasing the plan
- id: projects-plan-hardware-and-release
- area: projects
- status: published
- keywords: release the plan; release work to the teams; hardware in the plan; supply route; manual hardware line; needs stock match; specification pending; needs sourcing; rent; buy; client supplied; review and send to warehouse; draft equipment request
- links: Projects -> /projects
- screens: /projects/[id]/delivery

Release gives the work to the teams: each work requirement becomes one task for its owner, and each hardware line matched to Inventory goes on the project's draft equipment request. Releasing again, or at the same time, never creates anything twice.

1. Hardware: choose how it is supplied: From stock, Buy, Rent or Client supplied. For From stock choose the stock item. If it is not there yet, save the line: it stays in the plan as Needs stock match or Specification pending while everything else is released.
2. Bought, rented or client-supplied hardware is followed in the plan with its owner and expected date and is never sent to the warehouse.
3. Project Manager: press Release plan. Read what it will create first, then confirm.
4. Press Review and send to Warehouse on a hardware line to open the draft request, and submit it on the Equipment tab.
5. Later, press Match to stock on that line, choose the stock item and release again: it is added once, and its description and quantity are not typed again.

## Two plan lines for one handover requirement: Same requirement
- id: projects-plan-same-requirement
- area: projects
- status: published
- keywords: same requirement; doubled equipment; duplicate equipment line; twelve instead of six; ambiguous hardware; could not pair; handover and plan both list it; release did not guess
- links: Projects -> /projects
- screens: /projects/[id]/delivery

When the handover already asked for an item and the plan has more than one hardware line that could be the same requirement, the release does not guess. It keeps every line, says which lines it could not pair, and releases each as its own requirement, so nothing is lost and nothing is merged by itself.

1. Open the project's Delivery plan as the Project Manager or a founder and read which hardware lines were not paired.
2. On the plan line that really is the handover's requirement, press Same requirement.
3. Read both lines and the quantity you will end up with, then confirm. If someone changed the plan or the request after you opened the page, nothing is changed and the page asks you to refresh and read both lines again. Pressing Same requirement twice for the same pair is harmless.
4. The duplicate request line is cancelled and kept in the history, never deleted. If the warehouse already has the request, this step cannot change its quantity.

## Follow the Project Plan after release
- id: projects-plan-after-release
- area: projects
- status: published
- keywords: timeline of the plan; breakdown and timeline; milestone n of m complete; ready for mockup; propose change to released work; task update pending; resolve task update; late dependency; unscheduled work
- links: Projects -> /projects; My Work -> /projects/work
- screens: /projects/[id]/delivery

After release the task is the record: the person doing it updates it once in My Work, and the Tracker, its Timeline and the milestone show the same status. Dates and owners change by proposal.

1. Press Timeline beside Breakdown to see the same work with dates across; work with no dates is listed under the chart and a late predecessor is shown against the work that waits for it.
2. A milestone shows how many of its tasks are complete and which are outstanding. All tasks complete means ready to confirm; confirming the milestone is a separate step on Work.
3. To change something released, press Edit, then Propose change. The Project Manager approves or rejects it.
4. When a new owner, date or milestone is approved, or an old one is cleared, the task is updated to match. If the task cannot take it, the requirement says Task update pending.
5. Project Manager: press Resolve, then Retry the update, or Keep the task as it is.

## Fill the Tracker from Excel
- id: projects-delivery-plan-excel
- area: projects
- status: published
- keywords: project plan excel; delivery plan excel; download template; import excel; export excel; project plan workbook; deliverables sheet; breakdown sheet; reimport the plan
- links: Projects -> /projects
- screens: /projects/[id]/delivery/import

You can prepare the plan in Excel (the Excel menu on the Tracker). Download template gives a workbook with a Deliverables sheet and an optional Breakdown sheet; a simple job needs only Deliverables. Export Excel gives the current plan with its IDs, so you can edit and import it again without making duplicates. Importing shows a preview first and changes nothing until you confirm; it never releases anything. Planned start dates, supply routes, details, milestones and waits-for are set on screen, not in the workbook.

1. On the Tracker open the Excel menu and press Download template, or Export Excel to edit the current plan (Export Excel is offered once the plan has at least one row).
2. Fill one row per technology. Keep the ID columns as they are; leave them empty for new rows.
3. Press Import Excel and upload the file. Read the preview: Add, Update, Unchanged, Needs attention.
4. Answer anything under Needs attention, such as a name that matches two people, then press Import.
5. Back on the Tracker, the Project Manager presses Release plan when the work should go to the teams.

## The closeout report of a project
- id: projects-closeout-report
- area: projects
- status: published
- keywords: closeout report; generate closeout report; project closeout; review data to be sent; facts-only draft; approve the report; download the closeout report; lessons for the next project; client sign-off not recorded
- links: Projects -> /projects
- screens: /projects/[id]/closeout

The closeout report is an internal report about one project, prepared by its Project Manager from the project's own records. You first see exactly what would be used; written text such as scope wording and client words is left out unless you tick it. Writing with the AI model sends only that reviewed content to Anthropic; a facts-only draft sends nothing. The report always states recorded facts such as client sign-off and equipment still out. Nothing goes to the client, and the project is not completed by it.

1. Open the project, press Manage project and choose Closeout report.
2. Read Review data to be sent. Tick only the written text you want included.
3. Press Send to Anthropic and write the draft, or Write a facts-only draft.
4. Check each paragraph against its sources, edit it, then press Save edits.
5. Press Approve version, then Download PDF on the approved version.

## Operations: Upcoming Work
- id: operations-upcoming-work
- area: projects
- status: published
- keywords: upcoming work; flagged enquiries; operations planning; provisional project manager; capacity conflict; ask sales to confirm; next step with; tentative job; plan a job before it is won; next unresolved item; expected decision; tentative dates
- links: Upcoming Work -> /operations/upcoming; Overview -> /operations
- screens: /operations/upcoming

Upcoming Work is for Operations Managers. It lists the enquiries Sales flagged for one company. Each card is headed by the event and venue and shows four things: the dates (installation, show and dismantling, marked tentative until confirmed), the expected decision, the provisional Project Manager and the next unresolved item. Press More for teams, equipment, risk and questions. It never shows prices, quotes or Sales notes. Nothing is booked until the enquiry is won and its handover is accepted.

1. Open Operations, then Upcoming Work. Choose the company if you have more than one.
2. Use the search, Stage and Next step with to narrow the list.
3. Press Plan on an enquiry. Choose a Provisional Project Manager, set Operational risk, tick Capacity conflict if it clashes, or write under Ask Sales to confirm.
4. Press Save planning. Sales reads it on the enquiry; no separate notice is sent.
5. Once the handover is submitted, press Assign a Project Manager.

## Operations Overview: what needs you first
- id: operations-overview-decisions
- area: projects
- status: published
- keywords: operations overview; booked twice; crew overlap; double booked; needs my decision; handover stalled; installation at risk; blocker not resolved; summary cards; delivery timeline; next installations; equipment issues; partly dispatched; event edition; delivery by week; equipment lines ready; team pressure
- links: Overview -> /operations; Handovers -> /projects/handovers
- screens: /operations

The Overview is for Operations Managers. Four cards at the top give the counts and open their lists: Needs my decision, Installations in the next 14 days, Equipment issues and Upcoming Sales work. Needs my decision names who each item is with, since when and why, with one button. Beside it is the delivery timeline for the next 30 days; enquiry dates are marked Tentative until won. Below are delivery by week, equipment issues, equipment by site run and project health. Operations changes no task, booking or stock.

1. Open Operations, then Overview. Choose the company if you have more than one.
2. Press a card at the top to jump to its list.
3. Start with Needs my decision. For Project Manager not assigned press Assign a Project Manager, choose the person and press Assign Project Manager. They accept it; you cannot accept for them.
4. For other items press the button on the item and speak to the person named under With.
5. Under Next installations read the label, the event edition and how many equipment lines are ready. Under Equipment issues, Partly dispatched shows how many lines have gone out; press the project to open its Equipment tab. Decisions assigned to me and follow-ups (with the person each waits on) come first, then Next on site. Each dated site activity appears once, with a link to its row on the Site schedule; a date from the project header is labelled, and a date from Sales before handover is labelled tentative. A date that has passed reads start unconfirmed until the Project Manager records the start. Press a request code to open that equipment request and its next action. Under Team pressure read who is booked on two confirmed site assignments that overlap: both assignments are listed with their times at each site and a link to each. An assignment in a company you do not manage shows its time only.

## Project health labels in Operations
- id: operations-project-health
- area: projects
- status: published
- keywords: project health; health label; on track; needs attention; at risk; not enough information; how the label is decided; is a project at risk; why is a project at risk
- links: Overview -> /operations
- screens: /operations

Each live project on the Operations Overview has one label, taken from the records. At risk: it starts within 14 days or is under way and has a shortage, an unsent equipment list, a blocked or overdue task, an overdue milestone or unreleased Delivery plan lines; or equipment is overdue back. Needs attention: a blocked or overdue task or a shortage further ahead, no Project Manager, or a booking to review. Not enough information: no date recorded. On track: dates recorded and nothing against it. It is not a score.

1. Open Operations, then Overview, and scroll to Project health.
2. Read the reasons under the label. Each one opens the screen where it is dealt with.
3. Open the ⓘ beside Project health to read how the label is decided.
4. The label follows the records. To change it, speak to the Project Manager or the warehouse named on the item.

## After a date change: mark as reviewed
- id: projects-equipment-booking-review
- area: projects
- status: published
- keywords: project date changed; installation date brought forward; mark as reviewed; date change review; reviewed after a date change
- links: Projects -> /projects
- screens: /projects/[id]/equipment

When a project's installation or event dates change after its list was sent to the warehouse, Review equipment booking appears on the project's Equipment tab, on its Work page and, for the warehouse, on the same list in Inventory. It shows what the date was and is, and who changed it. Nothing is moved for you: the warehouse changes the dates itself, where clashes are checked. If the date is changed back, the review closes by itself.

1. Project Manager: open the project, then Equipment, and read Review equipment booking.
2. Agree with the warehouse whether the dates must move.
3. Warehouse: press the Open request link in the review and change the planning dates there if needed.
4. Project Manager or warehouse: add a note if useful and press Mark as reviewed.
5. Mark as reviewed only records that someone looked. It moves nothing.

## Archived conversations in Chat
- id: projects-chat-archived
- area: projects
- status: published
- keywords: archived chats; archived project chat; old project conversation; where did the project chat go; chat missing after archive; archived section in chat; completed project chat; finished project chat; chat gone after completing a project
- links: Projects -> /projects
- screens: /projects

When a project is completed or archived, its group moves in Chat to a closed section called Archived, below Sales and Projects, with the number of groups beside it. Nothing is lost: the messages can be read but not added to, and unread messages still count on the heading. A link to the conversation still opens it. If the project is reopened or restored, its group returns to Projects. The project itself is not changed by this.

1. Press the Chat button at the corner of any page.
2. Scroll to Archived at the bottom of the list and press it to open the section.
3. Choose the project to read its conversation.
4. Or type the project's name or reference in the search box, if you have one: it finds finished groups too.

## Add several requirements at once and put them in order
- id: projects-plan-quick-add-and-order
- area: projects
- status: published
- keywords: quick add; add several requirements; paste a list; reorder requirements
- links: Projects -> /projects
- screens: /projects/[id]/delivery

Quick add saves a whole list of requirements for one technology in one go, and saving it again never adds a row twice. Rows can be put in order by dragging or with the arrow buttons; the order is saved.

1. Open the activation's row on the Tracker and press Quick add. Choose the section if you are offered more than one.
2. Type the rows, or press Paste a list, put one requirement on each line (a quantity can follow a tab, or be written like Batak unit x 4), and press Put these in the rows below. Add an owner and dates to any row.
3. Press Add rows. Rows that are already in the plan are left as they are and the message says so. If a row is refused, nothing is added and the message names the row.
4. To change the order, drag the grip at the start of a row, or press the up or down arrow beside it (Tab to the button, then Enter). The order is saved as you go and is the same for everyone.
5. Only the Project Manager, or the person a section is delegated to, sees these controls for that section.

## Say what a task must produce
- id: projects-task-expected-output
- area: projects
- status: published
- keywords: expected output; what a task must produce; required output; deliverable on a task
- links: Projects -> /projects
- screens: /projects/[id]/work

A task can name the thing it must produce, for example a moodboard, and say whether it is required. A required output stops the task being sent for review or finished until it is added.

1. Open the task from the project's Work page.
2. Press Set expected output (or Edit expected output). Type the name, a quantity if there is more than one, and tick Required if the task cannot be finished without it.
3. The person doing the task sees what is expected and what is missing right beside their action.
4. Only the Project Manager, or the head of the task's team, can set or change this.

## Hand in a version of a task's output
- id: projects-task-submit-output
- area: projects
- status: published
- keywords: submit output; add a version; attach a file to a task; version 2; hand in work
- links: Projects -> /projects
- screens: /projects/[id]/work

Each time you hand work in, it becomes a new version. Earlier versions and the feedback on them stay available.

1. Open your task and press Submit output (or Submit version 2, and so on).
2. Choose Upload a file, Choose a project file, or Add a link, and add a note for the reviewer if you like.
3. A link to a document that can change later is marked so; add a snapshot or a link to one exact version if the reviewer needs it.
4. Press the submit button once. Pressing it again by mistake does not make a second version.
5. A file marked as restricted can only be chosen by the Project Manager.

## Review one version of a task's output
- id: projects-task-review-output
- area: projects
- status: published
- keywords: review output; approve a version; request changes on a version; changes requested
- links: Projects -> /projects
- screens: /projects/[id]/work

Your decision applies to the one version you are looking at. If a newer version arrives while your screen is open, you are told and nothing is approved by mistake.

1. Open the task and press Review.
2. Choose Approve, or Request changes and write what needs changing.
3. If you are told a newer version exists, reload and review that one.
4. The time it was handed in and the time it was approved appear separately, in the project's time zone.
5. You cannot review your own work.

## Deliverables view and register export
- id: projects-deliverables-register
- area: projects
- status: published
- keywords: deliverables view; register of outputs; export deliverables; missing outputs
- links: Projects -> /projects
- screens: /projects/[id]/delivery

The Deliverables view on the Tracker gathers the expected outputs of a project, grouped by activation, with the current version, status and times.

1. Open the project, go to Tracker, then Deliverables.
2. Use Missing, Awaiting review, Changes requested or Approved to narrow the list.
3. Open a row's Version history to see earlier versions and decisions.
4. Press Export register (CSV) for a spreadsheet. It holds only what you can see on the screen: a restricted file appears as restricted.

## Plan the installation and dismantling on site
- id: projects-site-schedule
- area: projects
- status: published
- keywords: site schedule; installation and dismantling; second installation; tentative or confirmed; run on site
- links: Projects -> /projects
- screens: /projects/[id]/plan

The Site schedule is what happens at the venue. It is separate from the Tracker's work schedule, which is the tasks. A plan with gaps still saves, and the gaps are listed with a link to fix each.

1. Open the project, go to Tracker, then press Site schedule in the Views menu.
2. Press Add activity, or Quick add to enter several runs in one go (for example installation 11 Nov, the live days 12 to 13 Nov, dismantling).
3. Give each run an owner, a place, the date or time window and its time zone, and mark it Tentative or Confirmed.
4. Changing the date of a Confirmed run asks you for a reason. Only the Project Manager can add or change site activities.

## Add crew and shipments to the site schedule
- id: projects-site-crew-shipments
- area: projects
- status: published
- keywords: site crew; standby crew; shipment arrival; equipment arriving late
- links: Projects -> /projects
- screens: /projects/[id]/plan

Each run can have a crew by role. A shipment records when it leaves, when it should arrive and when it comes back, and warns you if it arrives after the installation it is for.

1. On the Site schedule press Assign crew on a run and add people as installation, standby, backup or dismantling.
2. Press Add shipment, enter each leg with its own time zone, and say which installation it supports.
3. If the shipment is linked to an equipment request, its reservation, dispatch and return state comes from Inventory. Change that in Inventory, not here.
4. A red warning means the shipment arrives after the installation starts.
5. Under each run, Still missing from the briefing lists what the crew still lacks (see the crew card topic).

## Make the crew card complete: venue, date, call time and readiness
- id: projects-crew-card-briefing
- area: projects
- status: published
- keywords: crew card; call time; use the activity start; project date; which run; hardware ready; not applicable; not recorded; my site assignment is empty; venue missing; briefing
- links: Projects -> /projects; My site assignments -> /site-assignments
- screens: /projects/[id]/plan; /site-assignments

The crew card says where, when and what is ready, from the project's own records, so nothing is typed twice. The venue is the activity's own, else the project's, and says so. The date is the activity's own, else the project's installation or event date, only when the project has exactly one activity of that kind; with several runs nothing is guessed. A call time is personal: until the Project Manager sets it, the card says Not set yet.

1. Project Manager: open the Tracker, then Site schedule, and read Still missing from the briefing under each run.
2. If it says to choose which run a project date belongs to, press This run on the right one. Only that run gets the date.
3. Press Crew (or Set call times), and beside a person's call time press Use the activity start. It needs a start time on the activity.
4. Press Brief to set Hardware, Content and App by hand. Leave Not recorded to use the Tracker; choose Not applicable when it does not apply.
5. Anyone assigned opens My site assignments to read their card. Not applicable and Not recorded mean different things.

## The ⓘ help buttons
- id: projects-help-buttons
- area: projects
- status: published
- keywords: info button; help icon; ⓘ; explanation; where did the explanation go; hover help; more about
- links: Projects -> /projects; Operations -> /operations
- screens: /projects; /operations

Longer explanations, examples and rules sit behind a small ⓘ next to the heading or field they explain. Warnings, errors, what blocks you, who acts next and what submitting, approving or publishing will do stay on the page.

1. Move the pointer over the ⓘ, or tab to it, or tap it on a phone.
2. Read the note. Press Escape, move away or tap elsewhere to close it.

## What is next on site and what needs attention
- id: projects-work-overview
- area: projects
- status: published
- keywords: work overview; next on site; needs attention; recent changes on a project; recent activity on a project; handover brief; sales enquiry of a project
- links: Projects -> /projects
- screens: /projects/[id]/work

The top of a project's Work page lists the next thing happening on site and what is missing or waiting, with who can act on it. The latest changes are in one Recent activity list beside the tasks.

1. Open the project's Work page.
2. Next on site gives the next activity with its time, place, owner and whether it is confirmed.
3. Needs attention lists missing outputs, changes requested, reviews waiting, gaps in the site plan and late shipments. Press a line to go to the record that fixes it.
4. Recent activity lists the latest changes to dates, status and people together with new output versions, review decisions and site changes, newest first. Full history opens History.

## Choose the project teams and their leads
- id: projects-team-setup
- area: projects
- status: published
- keywords: project team; project teams; team lead; lead needed; manage team; programming lead; content team; engineering team; installation team; add custom team; who leads
- links: Projects -> /projects
- screens: /projects/[id]/work

A new project's Work page opens with Set up your project team. Choose teams from Content, Programming, Engineering and Site / Installation, or Add custom team, and pick a lead for each. You can save before every lead is known: that team is flagged Lead needed. A lead new to the project is added to it, so you confirm that first. Saving twice never duplicates a team or replaces a lead. Site / Installation never enrols technicians. Manage team reopens it.

1. Open the project's Work page and press Set up your project team.
2. Tick the teams you need, or press Add custom team and type a name.
3. Choose a lead for each team, or leave it for later.
4. Read which people will be added to the project and tick the confirmation.
5. Press save. Press Manage team on Work to name a missing lead later.

## Assign technicians who are not on the project
- id: projects-site-only-technicians
- area: projects
- status: published
- keywords: site only technician; my site assignments; call time; crew instructions; technician assignment; installation crew; readiness; hardware ready; content ready; app ready
- links: My site assignments -> /site-assignments; Projects -> /projects
- screens: /projects/[id]/plan; /site-assignments

The Project Manager can put a company employee on an installation activity without adding them to the project; they are labelled site-only. In Assign crew choose the role, call time and instructions; Brief records hardware, content and app readiness. A site-only technician sees only their own assignment under My site assignments: activity, role, venue, call time and instructions. They cannot open Project Chat, tasks, files or exports. Access ends when they are removed, or the activity or project ends.

1. Open the Tracker and choose Site schedule in the Views menu.
2. Press Assign crew on the activity and choose people, roles, call times and instructions.
3. Press Brief to record Hardware, Content and App readiness.
4. Read the warning if a person is already committed at that time, or give the reason for the override.
5. Technicians open My site assignments to read their own assignment.

## Output the Project Manager hands in: Operations review
- id: projects-operations-review
- area: projects
- status: published
- keywords: operations review; awaiting operations review; needs an operations reviewer; assign reviewer; operations manager review; project manager output; review of my own output
- links: Projects -> /projects; Operations -> /operations
- screens: /projects/[id]/work; /operations

When the Project Manager hands in a version of a task's output, even on someone else's task, an Operations Manager reviews it, not the team lead. It says Awaiting Operations review with the reviewer's name. The person who handed it in and the task's assignee can never approve it, even with the Operations role. With no eligible reviewer it says Needs an Operations reviewer, and the Project Manager or an Operations Manager presses Assign reviewer. Each new version gets its own review.

1. Open the task from the link on Operations or My Day.
2. Check the version number and read the evidence within the files you may open.
3. Press Approve this version or Request changes.
4. If the version says Needs an Operations reviewer, press Assign reviewer and choose an Operations Manager.
5. A version the Project Manager handed in before this rule, still waiting for the team, shows Send to Operations review for the Project Manager and Operations. Press it: nothing is uploaded again. A restricted file must be made unrestricted first.

## The Work schedule chart
- id: projects-work-schedule
- area: projects
- status: published
- keywords: work schedule; timeline renamed; project plan chart; day view; week view; today marker; chart scroll; chart tooltip; schedule bars
- links: Projects -> /projects
- screens: /projects/[id]/delivery

The Tracker view once called Timeline is now Work schedule: each activation and requirement as a bar by its dates. Installation, dismantling, crew and shipments stay under Site schedule. A week fits a normal desktop window; nine or thirty days scroll sideways inside the chart while the page stays still. Names and the date header stay pinned, Today is marked and rows print exact dates. Choose Day or Week, press Today, and hover, focus or tap a bar for details. Bars are read only.

1. Open the project and choose Tracker, then Work schedule.
2. Scroll the chart sideways, or press Today. On a phone the chart scrolls inside itself and the page stays still.
3. Choose Day or Week.
4. Hover, focus or tap a bar for its details.

## Work packages and the Work page summary
- id: projects-work-summary
- area: projects
- status: published
- keywords: work packages; milestones summary; task outputs summary; deliverables renamed; activation removed; feedback link
- links: Projects -> /projects
- screens: /projects/[id]/work; /projects/[id]/changes

Work lists the real task outputs with their review state and a link to each version, and shows milestone progress: accepted of total, next, overdue. With no milestones the Project Manager sees a small Add milestone button; tasks never need one. The older team-level deliverables are now Work packages, in a collapsed section that appears only when some exist. Feedback linked to a removed activation says Activation removed.

1. Open the project's Work page and read Milestones and Task outputs.
2. Press a count to open the matching Deliverables list.
3. Open the collapsed Work packages section, when it is there, to see what each team was given.

## Say whether work on site has started
- id: projects-site-started
- area: projects
- status: published
- keywords: record started; clear start record; installation started; date passed; start unconfirmed; tentative date; project header date; no date; choose which run; site phase
- links: Projects -> /projects
- screens: /projects/[id]/plan; /site-assignments

Every screen words a site activity the same way. A date from the project header reads Tentative, from the project header: a suggestion. A passed date with no recorded start reads Scheduled installation date passed, start unconfirmed. Started appears only when the Project Manager recorded it; a passed date never means the work began.

1. Project Manager: open the Tracker, then Site schedule, and find the activity.
2. When the crew actually begin, press Record started, add a note if useful, and press Record that work began.
3. If it was recorded by mistake, press Clear start record. The activity goes back to its schedule wording.
4. Technicians, Work, Calendar and Operations all read the same wording from that one record.

## Preview a crew briefing before the crew read it
- id: projects-preview-briefing
- area: projects
- status: published
- keywords: preview briefing; as the technician sees it; crew briefing; missing date; missing venue; call time; provisional date passed; phone view
- links: Projects -> /projects
- screens: /projects/[id]/plan; /site-assignments

Preview briefing lets the Project Manager read exactly what one crew member will read, in a phone-sized frame: reporting status, call time, venue and the named contact first, then instructions and readiness. Anything missing is listed with a shortcut. The call time belongs to each person and is not the activity start.

1. Open the Tracker, then Site schedule, and press Preview briefing beside Crew on the activity.
2. Choose the crew member at the top of the preview.
3. Use the shortcuts to add the date, the venue or a call time, then press Refresh in the preview.
4. Readiness appears for this run and, on its own line, as Project-wide readiness from the Tracker. A finished task alone never marks an output approved or equipment ready.

## What crew are told when a date, venue or call time changes
- id: projects-crew-change-notices
- area: projects
- status: published
- keywords: crew notice; date changed; venue changed; call time changed; changed briefing; notification; site assignment changed
- links: My site assignments -> /site-assignments
- screens: /site-assignments

When a confirmed activity moves to another date or venue, or a person's own call time or its zone changes, the people assigned get one notice with the previous and new values and a link to their briefing. The same happens when the project's own venue, dates or zone change under an activity that uses them. Only affected assignments are told. My Day shows the change on On site next, and opening the briefing does not mark the notice read.

1. Open the notice, My Day (On site next) or My site assignments.
2. Find the card with Changed: the field, the old value and the new value.
3. Check call time, venue and the named contact, and ask the contact if anything is unclear.

## See who a review is waiting on
- id: projects-review-waiting
- area: projects
- status: published
- keywords: waiting on someone else; needs you; outputs awaiting approval; tasks in review; operations review; reviewer; changes requested; do next; waiting for my review; exact version
- links: My Work -> /projects/work; Projects -> /projects
- screens: /projects/work; /projects/[id]/work; /projects/[id]/delivery

On a project's Work page, Needs you, Waiting on someone else and Next on site come first. An output waiting for Operations review names its reviewer (or Operations) and links the exact version. The person who submitted or owns the work cannot review it. Counters read Tasks in review and Outputs awaiting approval.

1. Open the project's Work page and read the three blocks at the top.
2. Press the version link on a line to open that exact version.
3. Reviewers: open My Work, press Waiting for my review, open the version and decide.
4. After changes are requested, the assignee finds it under Changes requested and Do next in My Work, with the earlier feedback beside the new version.

## Choose what the client sees on the timeline
- id: projects-client-timeline-choice
- area: projects
- status: published
- keywords: client timeline; choose what the client sees; client facing; issue preview; issued versions; milestones; project files; tasks on the client timeline; show a task to the client; title the client sees
- links: Projects -> /projects
- screens: /projects/[id]/documents

Files and client plan reads in three steps: Choose what the client sees, Preview, and Issued versions. Tick the milestones and timeline activities for the next issued client timeline. The Project Manager can also add individual tasks, one by one; of a task the client sees only the title you give it, its dates and its status in plain words. Issued versions are frozen: changing the ticks never alters one already issued.

1. Open the project's Files and client plan.
2. Tick or untick items under Choose what the client sees and press Save what the client sees.
3. Under Individual tasks tick each task the client should see, check or reword Title the client sees, and press Save the chosen tasks.
4. Read the Preview: it is exactly what would be issued. Then issue a version when it is right. If something changed after you opened the page, nothing is issued and you are asked to check the Preview again.
5. Open any earlier issued version from the list; it stays as it was issued.

## Add an office TV display
- id: projects-office-board-add-display
- area: projects
- status: published
- keywords: office screen; office tv; operations screen; add a display; tv sign-in; display password; wall screen; operations tv
- links: Office board -> /operations/office-board; Operations Overview -> /operations
- screens: /operations

The office screen is a read-only screen for the office TV. It needs its own sign-in, made by an Operations Manager (or a founder) for one company. The sign-in can open the screen and nothing else.

1. Open Operations, then Office board, and choose the company.
2. Press Add a display. Enter a name such as Office TV, an e-mail address that nobody else uses for signing in, and the office time zone.
3. Press Create display. The e-mail and a long password appear once. Copy the password now: it cannot be looked up later, and it must not be pasted into chat or a ticket.
4. On the TV's browser, open the app's sign-in page and sign in with that e-mail and password. It goes straight to the screen. Bookmark the screen and set the browser to open it when it starts.
5. Back on Office board, the display is listed as Active with the time it was last seen.

## Take an office TV display out of service
- id: projects-office-board-revoke-display
- area: projects
- status: published
- keywords: revoke display; office screen; office tv lost; stop the tv; display password reset; remove tv sign-in; operations tv
- links: Office board -> /operations/office-board
- screens: /operations

Revoking a display stops it at once. The screen clears on the TV within about a minute and says why. A revoked display cannot be switched back on.

1. Open Operations, then Office board, and go to the display's row.
2. Press Revoke and confirm. The row now reads Revoked.
3. If the page says the sign-in could not be blocked, press Retry sign-in block. The screen is already refused in the meantime.
4. For a new password, or a new TV, revoke the old display and add a new one: there is no password reset for a display.

## Read the office TV screen
- id: projects-office-board-read
- area: projects
- status: published
- keywords: office tv; operations tv; wall screen; next on site; who is going; what could hold it up; crew missing; call time pending; shipment arrival after setup; start unconfirmed; stale
- links: Operations Overview -> /operations; Projects -> /projects
- screens: /operations

The office screen answers three questions at a glance: what is happening on site next, who is going, and what could hold it up. It only reads what the team already recorded; nothing on it can be changed.

1. The dark column on the left, Next on site, covers installation, event and dismantle days and key shipments in date order: the date and time first, then the venue and who is going, then what could hold it up. It stays in place while the projects rotate.
2. The light table, Active projects, has a row for each project with its next runs (Run 1, Run 2 and so on), the venue and the people going, and the most important blocker. A project with nothing booked says No scheduled site work. Handovers waiting for a Project Manager to accept sit in a small group underneath.
3. Amber with words means attention: Crew missing (nobody is assigned to the run), Call time pending (someone has no call time), Shipment arrival after setup (the equipment arrives after setup starts), Start unconfirmed (the date passed and nobody recorded that work began), Not ready, Readiness not recorded. Teal marks the next activity. Started appears only when the Project Manager recorded the start.
4. Last updated gives the time the screen was read. If it could not refresh, a Stale bar keeps the last good screen and says as of when. If the sign-in ends or is revoked, the screen clears and says why.
5. On a phone the same information is a vertical agenda with project cards, and it scrolls at your own pace; the pages do not rotate.

## Change something that appears on the office TV screen
- id: projects-office-board-change
- area: projects
- status: published
- keywords: office screen; update the screen; change a date; crew assignment; equipment request; refresh; tv not updated
- links: Projects -> /projects; Operations Overview -> /operations
- screens: /operations

Nothing is typed into the screen. A Project Manager changes the date, the crew or the equipment request once, in the place they already use, and the screen picks it up on its next refresh, within about a minute.

1. Open the project and its Site schedule. Change the date or time with Edit, or press Crew to assign people and set each call time.
2. To record that work began, press Record started on the activity. Until then a passed date reads Start unconfirmed.
3. For equipment, open the project's Equipment tab and progress the request there. The screen reports the request's own state.
4. Wait about a minute. Last updated on the screen advances and the change appears under the same run.
5. If it does not appear, make sure that the screen is not marked Stale, and that the change was saved on the project.

## Build a project fast on the Tracker: group technologies, paste rows and use the Sheet
- id: projects-tracker-fast-entry
- area: projects
- status: published
- keywords: group technologies under one activation; accepted handover technologies; paste from Excel; paste rows from a spreadsheet; the Sheet; edit many requirements at once; fill down; filter Arabic; filter hardware; copy structure of an activation
- links: Projects -> /projects
- screens: /projects/[id]/delivery

The Project Manager can turn an accepted handover into a plan quickly and check it in the Tracker or in the Sheet, which is the same plan drawn as a spreadsheet. Nothing is released by any of these steps.

1. Open the project's Tracker. In Accepted handover (one line once the plan has activations: press Review or group technologies to open it), tick the technologies that belong to one screen or activation, choose New activation (type its name) or an existing one, press Review grouping and check the list, then press Confirm grouping. Pressing it again changes nothing. Technologies already grouped no longer appear in Bring in accepted technologies.
2. Open an activation and press Quick add, then Paste from a spreadsheet. Paste cells copied from Excel or Google Sheets (a header row with Requirement, Quantity, Section, Supply, Notes, Language, Assigned to, Start and Needed by is read when present; otherwise choose each column). Press Preview: it shows how many are new, already in the plan, repeated, unusable or not allowed, and adds nothing. Press Confirm to add only the new ones; pasting the same list again adds nothing.
3. To edit many requirements together, open Views and choose Sheet. Choose a tab (Hardware, Content, Apps, Engineering & integration, Site work), change cells, then press Save once. If someone else changed the same cell first, your change is kept and shown beside theirs so you can choose. A requirement that is already released is read-only there; use Correction on the Tracker for that. You can only change the sections you are allowed to edit.
4. Use the chips Hardware, Arabic and Client inputs in either view to see the same activations or rows. On a phone the Sheet is a list of cards, each with its own edit action. Press Copy structure on an activation to start another with the same requirements as drafts (no dates, owners, files or tasks are copied).
5. If a list says it could not load, it is a loading problem, not an empty plan: reload, and tell an administrator if it keeps happening.

## Track Arabic and English content, client inputs and files on the Tracker
- id: projects-tracker-languages-inputs-files
- area: projects
- status: published
- keywords: Arabic version of a video; English and Arabic content; arabic revision; client inputs; missing asset from the agency; request an input; record what was received; reopen an input; attach photo to a requirement; workshop photo; installation evidence; mark verified on the device
- links: Projects -> /projects
- screens: /projects/[id]/delivery

Each language of a piece of content is its own requirement, so asking for an Arabic revision never changes the approved English version. The same activation also keeps what you are waiting for from the client or an agency, and the photos that prove the work.

1. Open an activation and look at Languages. Each requirement shows five answers: received, produced, submitted, approved and verified. Use Set language to mark a requirement English or Arabic. A language an activation does not need can be marked not applicable.
2. When Arabic needs a change after English was approved, ask for the revision on the Arabic requirement only. Its own version history shows the change request; the English approval stays as it was.
3. Press Mark verified (device test) after the content was played on the real device. Verified is kept apart from approved; only the Project Manager withdraws it, and when a newer version replaces the approved one you verify the new version on a device again. For something you are waiting for (a logo, a script, an access letter), open Views, choose Client inputs and press Request input: say what is needed, who provides it (client, agency or internal), the format, the follow-up owner and the deadline. The card says what is missing and who acts next.
4. When it arrives, press Record received (choose the file, or write a note), then Decide: accept it, reject it with a reason, ask a question, or Reopen: ask for it again. It stays one record with its whole history. If someone else saved the same input first, your save is not made: what you typed stays on screen, so press Show the saved version, compare, then press I have checked it, let me save.
5. To attach evidence such as a fabrication photo, use Choose an existing file or Upload here on the activation, the requirement or the input, and pick its role. Opening a file checks your access first; a file you may not open is never named to you. Only the Project Manager and the delegate of the section can change these; others on the project can read them, and a finished project is read-only.

## The project's job folder
- id: projects-job-folder
- area: projects
- status: published
- keywords: job folder; project folder; microsoft folder; prepare job folder; project folder not ready; try again folder; prepare folders; activation folders; folder renamed; folder moved; folder missing; project section folders
- links: Project Tracker -> /projects
- screens: /projects/[id]/delivery; /projects/[id]/documents; /projects/[id]/work

When job folders are on, accepting the handover adds a Project folder to the same Microsoft job folder the enquiry already has: sections 00 Brief to 10 Completion. Projects that already had a working folder keep it unchanged. The app cannot stop anyone changing things directly in Microsoft.

1. Open the project's Tracker, Documents or Work page and find Job folder. Being prepared means Microsoft has not confirmed the folder yet: the handover is not undone. The Project Manager presses Try again after the time shown. If it says "This record has no job folder yet" (or the Project folder is not set up), the Project Manager presses Prepare job folder: it makes or completes the one job folder with separate Sales and Project folders, and pressing it twice makes nothing new.
2. On the Tracker the Project Manager presses Prepare folders on a confirmed activation to make only its relevant folders (English and Arabic only where the language applies). Existing folders are never overwritten; one that no longer fits the plan is kept and listed. Uploads still go to the task's own folder.
3. Needs a manager's review means the folder was renamed, moved, not found, refused or unreadable (a different sentence for each). File actions on this job pause; nothing was changed. The Project Manager or a founder presses Review this folder.
4. Open folder appears only when who can open the folder has been confirmed (the owner approved the audience and the app has just read it). Otherwise the page says a direct address is not given, or that direct folder access has not been confirmed: nothing was changed or granted; use the files listed on the page.
5. If the panel says the job folder could not load, or "could not be checked just now", the app could not tell whether this project uses a job folder: nothing was created or changed. Refresh and try again.

## Who is responsible for each required project file
- id: projects-required-files
- area: projects
- status: published
- keywords: required project files; who is responsible for the file; file due date; files that need attention; my work files; not applicable file; confirmed missing; ask for exception; what this does; extension; marketing review; hand files to marketing
- links: Project Tracker -> /projects; My Work -> /projects/work
- screens: /projects/[id]/documents; /projects/[id]/delivery; /projects/work

When file accountability is on, Required project files lists each file the project needs with a responsible person, a due date, a stage and a status. My Work shows Files that need attention for you. It sends no notification, and it does not read e-mail or WhatsApp.

1. Open the project's Documents or Tracker page. The Project Manager presses Add the standard list, then Owner and date to choose an active project member and a due date, and Attach file to link a project file.
2. Status is Pending, Waiting for the client, Received, Not applicable or Missing (only after a person confirms). What Microsoft shows is a separate File check: Changed, Not found or Not checked. Press Check files now to refresh it.
3. The Project Manager (or a manager who is not responsible for it) uses Record outcome with a reason. The person responsible uses Ask for an exception instead; a manager who is neither the requester nor the person responsible decides it. Nothing approves itself. Before you ask or decide, "What this does" is shown: an exception to go ahead without a file leaves it shown as Missing and it still blocks completion until the owner decides otherwise. If that text cannot be shown the exception is not offered.
4. The Project Manager can press Hand files to marketing review to give chosen cleared files to a named project member. No notice is sent.
5. If the screen says the item was changed by someone else, it has refreshed: look again. The list says "Showing N of M, most urgent first"; press Show more for the next page. Files that need attention counts only project files and links each one to its Job folder when that is ready.

## Moving a finished project's folder to Completed Projects
- id: projects-complete-and-move-folder
- area: projects
- status: published
- keywords: move to completed projects; completed projects folder; complete with open files; readiness to move; delivery documentation readiness; return after reopen; move folder back; open files before completing
- links: Project Tracker -> /projects
- screens: /projects/[id]/complete

Completing a project and moving its folder are separate steps. After the project is completed, the Complete page shows Delivery, Documentation and Readiness to move as three separate answers. The move changes the Microsoft folder only: it is not a backup and not an archive.

1. Open the project's Complete page. Read each answer. One that could not load says so; it is never shown as done.
2. Anything still outstanding is listed in plain words (open file work, files still required). The Documentation line starts with Blocked, Not yet checked or Clear, and the move uses the same answer. Blocked means a required file is genuinely missing, not received, changed after it was received, or an exception is waiting for a manager. A required file marked Missing, even one accepted as missing by an exception, still blocks the move for now. Not yet checked means nothing is known to be missing but some received files were not checked in Microsoft, or could not be opened or read: it is not the same as Missing, and you then confirm the documents yourself after looking. An upload that has started and not finished, from any window, also holds the move back.
3. Press Move to Completed Projects, tick each confirmation (nobody is editing a file from a synced computer, linked media was checked, who can open the folder) and press Confirm and move. It goes to Completed Projects under the year of completion.
4. If it says the move is not confirmed, press Check and retry: it checks where the folder really is first and never moves twice. A folder that was moved or renamed outside the app needs a manager's review. A move is refused when who can open the folders could not be established ("Current access to the folders could not be established, so nothing was moved"), or when the audience is not the one the owner approved. Nothing is changed or granted and the folder is not moved: ask the owner to review who can see these folders.
5. After a reopen, the same panel offers the move back to Projects in Progress with the same confirmations.

## A newer working file exists while you review
- id: projects-review-newer-working-file
- area: projects
- status: published
- keywords: newer working file; reviewing submitted copy; working file changed after submission; review newer revision; approve submitted version; file changed after submit
- links: Project Tracker -> /projects
- screens: /projects/[id]/work/tasks/[taskId]; /projects/[id]/delivery

While you review a submitted version of a Protected output, a note appears if a newer working file was seen after it was submitted. Ordinary submissions show no note. It is information only: you are reviewing the submitted copy, it has not changed, and your decision applies to that copy.

1. Open the task or the Tracker and look at the version awaiting your decision. A note says Working has a newer observed revision and when it was seen, or that this could not be checked or is not known.
2. Decide on the submitted version as usual (approve, reject or ask a question). The note changes nothing and does not block the decision.
3. To see a fresher reading, press Check now on the files, then reload. If the newer file should be reviewed, ask for it to be submitted as a new version.

## Let a colleague from another company work on a project's files
- id: projects-files-colleagues
- area: projects
- status: published
- keywords: colleague from another company; share project files with a colleague; add someone to project files; let someone open project files; file access another company; stop someone working on files
- links: Projects -> /projects
- screens: /projects/[id]/documents; /

The project's manager can let an active colleague from any company open and add working files for this project. It gives no other access: the colleague does not see the team, tasks, budget or chat.

1. Open the project, then the Documents tab.
2. In Colleagues working on files, type at least two letters of the colleague's name under Add a colleague and press Find. The list shows each match with their company.
3. Press Add beside the right person.
4. To stop them, press Stop beside their name. They can no longer open the files from their next click. On a finished project you can still stop someone, but not add anyone.

The colleague finds the project's files on My Day under Files shared with you. They press Open to view a file, and Add from the working folder to put a file they saved there into the project. They cannot remove or restore files.

## Remove a project file and bring it back
- id: projects-files-remove-restore
- area: projects
- status: published
- keywords: remove a project file; delete a project file; restore a removed file; bring back a file; removed files; cannot remove file; file is in use
- links: Projects -> /projects
- screens: /projects/[id]/documents

Only the project's manager removes files. Press Remove on a file: the page first checks what it is used for. A file used by a plan or as completion evidence cannot be removed and the page says what uses it. A removed file is kept and appears under Removed files, where the manager can press Restore while the project is open.

1. Open the project's Documents tab and press Remove beside the file.
2. Read what the page says, then press Confirm remove, or Keep to leave it.
3. To bring a file back, press Restore under Removed files. If the file is gone or has moved in Microsoft 365, the page says so and nothing is restored.


## Choose the files a site-only technician can open
- id: projects-files-site-technician
- area: projects
- status: published
- keywords: site only technician files; which files can the technician open; site crew files; technician view only; site file access expires
- links: Projects -> /projects
- screens: /projects/[id]/plan; /site-assignments; /

A site-only technician opens only the working files the project's manager picks for that assignment. They can view them, not change or remove them. Access starts when the assignment starts (not when you press Save) and ends when it ends, or earlier if you withdraw it.

1. Open the project's Plan and find the site activity with the crew.
2. Press Files for site-only crew, tick up to 20 files for each person and press Save.
3. The technician sees the short list on My Day under Files shared with you once the assignment has started, each with the time access ends. Before the start, or if the start time is not known, nothing is shown.
4. To take a file away, untick it and save. Saving never changes when the other files end: each keeps its own end time (an ended one stays ended). If someone took a file away in another tab, your Save says the files changed since the screen was opened: reload and choose again. On a finished project you can only take files away. A file withdrawn or expired does not come back when the project is reopened.

## Share a file with someone outside the company
- id: projects-files-share-outside
- area: projects
- status: published
- keywords: share a file outside the company; send a file to a client; external sharing; end sharing; link for a client
- links: Projects -> /projects
- screens: /projects/[id]/documents

Outside sharing is off unless the company has switched it on, and only the project's manager, or a Sales employee the manager has allowed, sees it. One file goes to one named person, view only, for 7 days, as a copy of the version saved at that moment.

1. Open the project's Documents tab, choose the file under Share a file outside the company and type the person's e-mail address.
2. Press Review, read who can open what and until when, then press Share. The link is shown once: send it to that person. If that person can already view this same version, the page says so with the date it ends and sends nothing new; the link is not shown again, and the end date is not moved.
3. If the page says it could not confirm whether the file was shared, press Try again. It finishes or removes what was started and never sends a second invitation.
4. To stop sharing, press End sharing beside the entry in the history. The message says when the same person still has another link to this file, because ending one link does not end the others: end each one to stop all of their access. An entry that says the link removal is waiting has ended here, but Microsoft has not confirmed the removal yet. A file can have up to ten current shares; ended or expired ones do not count.
