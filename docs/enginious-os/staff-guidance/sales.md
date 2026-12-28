# Staff guidance: Sales & CRM

Approved, staff-facing guidance. JARVIS answers "how do I" questions from the topics below that are marked `published` (see [README](./README.md)).

## How Sales & CRM works
- id: sales-overview
- area: sales
- status: published
- keywords: sales crm; sales and crm; how does sales work; how sales works; sales module; sales process; sales overview; explain sales; what is sales; sales workflow; enquiry process; enquiry to handover; how does the crm work
- links: Enquiries -> /sales/opportunities; Follow-ups -> /sales/follow-ups; Clients & Agencies -> /sales/accounts; Reports -> /sales/reports
- screens: /sales

Sales & CRM follows each enquiry from the first message to the handover. An enquiry moves through the stages New enquiry, Qualified, Proposal preparation, Proposal sent, Quote sent and Negotiation, and ends as Won or Lost. Sending an estimate is recorded on the enquiry and is not a stage. Every open enquiry keeps one next action, so Follow-ups always shows what to do next. A won enquiry is handed over to the project team; winning it does not by itself mean the project was delivered.

1. Add the enquiry in Enquiries (title, source, agency or end client, and the next action with its date).
2. Work it from Follow-ups: log each call, email or meeting on the enquiry and plan the next step.
3. Move it to the next stage as it progresses. Proposal sent needs a proposal recorded as sent; Quote sent needs the Zoho Books quote reference. An estimate recorded as sent counts for neither.
4. Build the estimate from the enquiry when a price is needed. Prices stay in the Estimate screen. After you send it to the client, record it as sent on the Estimates tab. That records the revision and the date; the stage stays where it is.
5. Mark it Won or Lost from the enquiry page, then complete the handover for a won enquiry. Reports shows the pipeline and results for your company.

## Open the enquiries still awaiting a first response
- id: sales-awaiting-first-response
- area: sales
- status: published
- keywords: awaiting first response; no first response; not responded; unanswered enquiries; my day enquiries
- links: Enquiries -> /sales/opportunities
- screens: /sales/opportunities

My Day shows how many of your own open enquiries are still awaiting a first response, across all your companies.

1. On My Day, in the Sales pipeline card, press the line "awaiting a first response".
2. Enquiries opens showing only those: your own, open, awaiting a first response. The filters are shown above the list and can be removed.
3. An enquiry leaves the list once a first call, email or meeting is logged on it. "Nothing matches" means none is waiting now.

## See your overdue follow-ups
- id: sales-overdue-follow-ups
- area: sales
- status: published
- keywords: overdue follow-ups; overdue follow ups; overdue followups; my overdue; late follow-ups; what is overdue; overdue actions
- links: Follow-ups -> /sales/follow-ups
- screens: /sales/follow-ups

A follow-up is overdue once its due time has passed and it is still open. The Follow-ups page counts them on the Overdue card and lists them first. Due times are on the clock of the company the follow-up belongs to, with the place written after the time. In JARVIS you can also type "Show my overdue Sales follow-ups" to list your own for the selected company, or "What needs my attention today?" for everything.

1. Open Follow-ups in Sales and press the Overdue card to see only what is overdue. Show all to-do brings the whole list back.
2. Do the work, then press Complete on the row to record what happened and plan the next action.
3. If it only needs a new date, press Reschedule and choose Tomorrow, In 2 days, Next week or your own date. The new due date is shown before you save.

## Ask JARVIS about your follow-ups and enquiries
- id: sales-jarvis-lookups
- area: sales
- status: published
- keywords: what needs my attention; attention today; my priorities; follow-ups due today; upcoming follow-ups; my open enquiries; open enquiries for a client; enquiries with no activity; quiet enquiries; status of an enquiry; ask jarvis about enquiries
- links: Follow-ups -> /sales/follow-ups; Enquiries -> /sales/opportunities

In JARVIS you can ask about your Sales work for the selected company: what needs your attention today, follow-ups due today or coming up, your open enquiries (or everyone's), open enquiries for a client, agency or event, enquiries with no recorded activity, and the status of one enquiry. The answer shows whose records, the filters, the time and the exact total. It stays inside Enginious OS and never shows values or budgets.

1. Open JARVIS and choose the company at the top of the panel.
2. Type the question, for example "What needs my attention today?" or "Open enquiries for" and the client's name.
3. Refine it in a few words: "the whole company instead", "only Negotiation", "make it 30 days".
4. Open a record from its link to act on it.

## Ask JARVIS for a Sales summary
- id: sales-jarvis-summaries
- area: sales
- status: published
- keywords: summarise enquiries; summary of this month; how many enquiries; how many did we win; won and lost; win rate; which events have the most enquiries; compare with last month; what changed; summarise this enquiry; next steps for an enquiry; trends
- links: Reports -> /sales/reports; Enquiries -> /sales/opportunities

JARVIS counts enquiries for a period inside Enginious OS: created, won, lost, share won, by event, by source and recorded lost reasons. Counts only, no values. Explain & suggest sends the company, the period, the counts and the breakdown labels (lost reasons included) to Anthropic: Enginious OS writes the factual sentences and Anthropic adds suggestions. For one enquiry, the AI model summarises its notes; check it against the record. A won enquiry is not a delivered project.

1. Ask, for example, "How many enquiries did we win or lose last month?" or "Summarise this month's enquiries".
2. Change it in a few words ("show last month instead") or press Compare periods.
3. Press Explain & suggest, or ask it to "summarise", only if you want suggestions from Anthropic; a plain count stays inside Enginious OS.
4. For one enquiry, ask "Summarise" with its reference to get its facts and suggested next steps.
5. Open Reports for values and the full report.

## Draft the scope wording for an estimate with JARVIS
- id: sales-jarvis-scope-draft
- area: sales
- status: published
- keywords: estimate scope; scope of work; draft estimate lines; line descriptions; estimate wording; deliverables for an estimate; quotation scope; help with an estimate
- links: Proposals & quotes -> /sales/proposals; Enquiries -> /sales/opportunities

JARVIS can draft the scope wording for an estimate: line descriptions, quantities, what the client supplies, dependencies, exclusions and questions to ask. It is a draft to copy. It has no prices, reads no saved estimate or price, and does not create, approve or send an estimate: you enter amounts in the Estimate screen.

1. Ask "Draft the estimate scope for" and the enquiry's reference, or paste the requirements.
2. Check the draft and the questions, then press Copy.
3. Open the enquiry's estimate and paste the lines you want.
4. Enter quantities and prices there and finish the estimate as usual.

## Add an enquiry
- id: sales-add-enquiry
- area: sales
- status: published
- keywords: add enquiry; new enquiry; create enquiry; add an enquiry; create an enquiry; log an enquiry; new inquiry; add inquiry; create inquiry; quick add; enter a lead; new lead; event not listed; create event or edition; add a missing event
- links: Enquiries -> /sales/opportunities; Full new-enquiry form -> /sales/new
- screens: /sales/opportunities; /sales/new

Enquiries live in Sales. The quick form needs the company, What is the enquiry?, where it came from, an agency or an end client (or both) and the next action with its date. It starts in the company you are working in; if you have several and none can be assumed, choose one first. The line Saving to shows the company and currency before you save. If a save seems to hang, press it again: the same form never makes a second enquiry, it opens the one already saved and says so.

1. Open Enquiries in Sales.
2. Press Add enquiry and check the company.
3. Fill in What is the enquiry?, the source, the agency and/or end client, and what happens next and when. Open the full form keeps what you typed.
4. If the enquiry is for a show, choose it in Event / Exhibition: the event start and end are filled from that edition and you can still change them. Dates you typed first are kept. If the show or its edition is not listed, press Create event or edition under the field; what you have typed stays as it is.
5. Save. You return to the list you started from with the new enquiry open beside it; the full form opens the enquiry's own page.

## See and plan follow-ups
- id: sales-follow-ups
- area: sales
- status: published
- keywords: follow-up; follow up; followup; next action; to-do; todo; reminder; overdue; due today; schedule next action; add follow-up; add a follow-up; log a follow-up; dismiss handover accepted; handover accepted notice; remove handover accepted
- links: Follow-ups -> /sales/follow-ups; Enquiries -> /sales/opportunities
- screens: /sales/follow-ups

The Follow-ups page lists what you need to do next. The Overdue, Today and Upcoming cards narrow the list when pressed. Every enquiry still being worked needs one open next action, so the only one cannot be cancelled: complete it with a new one, or put the enquiry on hold. Dismiss clears a reminder. Times are on the clock of the follow-up's company (Dubai, Riyadh or Warsaw), with the place after them,. Today is that company's day. Older deadlines keep their moment: 10:00 Dubai reads 07:00 (Warsaw) in winter.

1. Open Follow-ups in Sales. Press a card to see one group, or Everyone to see the team's.
2. Press Complete to record what happened and plan the next action, or Reschedule to move the due time.
3. To add one, open the enquiry and use Add follow-up, then choose what to do, the date and who it is for.
4. A Handover accepted line is news only: Dismiss takes it off your own list and My Day. A line under Questions from Operations opens the question on the enquiry; it goes when you answer.
5. Still on Dubai time for every company: the reminder for a hold's review date, the daily reminder for an enquiry with no next action, the dates in Sales reports, and anything JARVIS saves or lists.

## Log a call, email or meeting on an enquiry
- id: sales-log-update
- area: sales
- status: published
- keywords: log a call; log call; log an email; log a meeting; add update; add an update; log activity button; main button on an enquiry; more menu; activity; record a call; note on an enquiry; meeting notes; add a note; timeline; log activity; history; comments; comment history; what happened; first response; pick up an enquiry; where does it stand
- links: Enquiries -> /sales/opportunities
- screens: /sales/opportunities/[id]

Activities are the enquiry's diary. Log one after a call, an email or a meeting; you can plan the next step in the same box. The first call, email or meeting you log is recorded as the first response. Logging only records it: nothing is sent to the client. To pick up someone else's enquiry, read the summary at the top: the next action, the one main button, what is in the way, and where it stands.

1. Open the enquiry.
2. Press Log activity at the top.
3. Choose the kind (call, email, meeting, note or client response) and write what happened. If it was one of the planned follow-ups, choose it and your words become its outcome.
4. Turn on Plan the next step if you want a follow-up created at the same time.
5. To read what happened, open Activity & history. All shows everything; People's updates shows what people wrote; System shows what the app recorded. A completed follow-up appears once.

## Edit an enquiry's details
- id: sales-edit-details
- area: sales
- status: published
- keywords: edit enquiry; edit an enquiry; change enquiry; edit details; change the title; change the location; change the dates; update enquiry; amend enquiry; change the event date
- links: Enquiries -> /sales/opportunities
- screens: /sales/opportunities/[id]

The enquiry's owner, or a Sales founder, can edit its details while it is open. Once it is Won only a founder can change the value, and a Lost enquiry cannot be edited.

1. Open the enquiry.
2. Open More at the top and choose Edit details, or use Edit details on the Scope & dates tab.
3. Change what you need and save. If someone else changed it first you will be asked to reload. Changing the dates, technologies or quantities means the equipment availability check must be repeated. A recorded check reads Availability checked, stock not reserved, with the warehouse and the dates it covered.
4. Choosing a different Event / Exhibition fills a show date that is empty; a date already on the enquiry is kept, and Use edition dates replaces it if you want. A date you empty on purpose stays empty. Create event or edition is under that field here too.

## Change an enquiry's stage
- id: sales-move-stage
- area: sales
- status: published
- keywords: change stage; move stage; change status; move to; stage; status of an enquiry; pipeline; board; qualified; negotiation; proposal sent; estimate sent; quote sent; on hold; put on hold; resume
- links: Enquiries -> /sales/opportunities; Board view -> /sales/opportunities?view=board
- screens: /sales/opportunities/[id]; /sales/pipeline

The enquiry's owner or a Sales founder moves it: one step back, or any step forward. Proposal sent needs a proposal recorded as sent, and Quote sent needs the Zoho Books quote reference. Estimate sent is no longer a stage: record an estimate as sent on the Estimates tab, and the stage stays where it is. If an enquiry still shows "Estimate sent (stage no longer used)", its owner or a founder chooses its stage with Move stage. Won, Lost and On hold have their own forms.

1. Open the enquiry (or use the Board view of Enquiries).
2. Open More at the top, choose Move to another stage and pick the stage. Put on hold, Resume and Reopen are in the same menu.
3. If the stage needs something first, the screen says what. On the Board the card stays where it was and shows a link to the tab where you record it.

## Mark an enquiry won or lost, and hand it over
- id: sales-close-handover
- area: sales
- status: published
- keywords: mark won; mark as won; won; lost; mark lost; close an enquiry; close enquiry; handover; hand over; hand-over; reopen; re-open; track a handover; handover status; project created; open project; pm asked a question
- links: Enquiries -> /sales/opportunities
- screens: /sales/opportunities/[id]

Won and Lost are closed on their own form, which asks for the evidence or the reason. After Won, the top of the enquiry shows where the delivery handover stands and who has it next. The handover page says Ready for handover or Not ready, what the project will receive and what is not copied. The project receives the agency (or that the job is direct), the site contact you choose and your notes. Prices, files and other contacts stay in Sales. JARVIS does not close, reopen or hand over enquiries.

1. Open the enquiry.
2. Open More at the top, choose Close as won or Close as lost, and fill in the form.
3. After Won, press the main button to prepare the handover. Write the scope of work: the brief cannot be submitted without it. Check the agency, and choose the Site contact from the enquiry's contacts (add the person under Contacts first if needed).
4. Submit it, or answer the Project Manager's question and resubmit. When the project exists, Open project takes you to it if you have access.
5. The chip My won: handover open on the Enquiries list finds your won enquiries whose handover is not accepted yet. Under Files for delivery on the handover page, choose the drawings and the client brief the project team needs. Upload a separately prepared technical copy first if the original carries prices. Nothing is chosen for you; tick the confirmation for each file (everyone assigned to the project can see it) and press Share with project. Priced orders, quotations and authorising emails cannot be shared this way. A changed drawing is a new file and needs a new choice; if the file it was meant to replace was withdrawn meanwhile, refresh the page and choose the file that is current now. Withdraw stops new access at once, but a file already opened or downloaded cannot be taken back.

## Find or add a client or agency
- id: sales-clients-agencies
- area: sales
- status: published
- keywords: add a client; add client; new client; add an agency; add agency; new agency; register; client or agency; clients and agencies; organisation; organization; account; duplicate client; import clients; excel import
- links: Clients & Agencies -> /sales/accounts; Import from Excel -> /sales/accounts/import
- screens: /sales/accounts; /sales/accounts/import; /sales/clients

Clients & Agencies holds every organisation. Search first so you do not add the same one twice. An organisation can be an agency, a direct client, an end client or a technology company, and an enquiry's agency and end-client boxes offer only organisations with the matching role.

1. Open Clients & Agencies and check the company named above the list: owners and enquiry figures are shown for that company. Search by name; More filters holds country, lead source and exhibition.
2. The list shows 100 accounts a page; use Next page for more.
3. If it is not there, press Add account and give its roles (and country and website if you know them).
4. To add many at once, open Import and export and choose Import from Excel. The preview says what will be created, updated and skipped before you confirm.

## See enquiries grouped by agency
- id: sales-by-agency
- area: sales
- status: published
- keywords: by agency; group by agency; enquiries by agency; agency view; which agency; direct client enquiries; agencies bidding; two agencies same event
- links: Enquiries -> /sales/opportunities
- screens: /sales/opportunities

By agency lists the enquiries on the page under the agency each came through. Enquiries with no agency are under Direct client. Two agencies bidding for the same client and event stay separate, each with its own enquiry. Job folders are named by reference, client and event, never by agency.

1. Open Enquiries and set any search or filters you want; the groups follow them.
2. Press By agency. Each group shows its enquiries with client, stage and owner.
3. If a line says Showing some of the enquiries, narrow the list or use the page links: the groups cover this page only.
4. Press Plain list to go back to the table.

## Build an estimate
- id: sales-estimates
- area: sales
- status: published
- keywords: estimate; estimates; quotation; quote; boq; price an enquiry; pricing; vat; revision; pdf of the estimate; excel of the estimate; record estimate as sent; estimate sent; sent the estimate
- links: Enquiries -> /sales/opportunities
- screens: /sales/proposals

Estimates are built on the enquiry's Estimates tab in three steps: details, items, then preview and finalise. An estimate is budgetary; official quotations go through the Zoho Books workflow. Finalising or downloading an estimate does not send it and does not record it as sent: you send it yourself, then record that here.

1. Open the enquiry and go to the Estimates tab.
2. Create an estimate and fill in the details and the items.
3. Preview, then finalise. A finalised estimate is frozen; make a revision to change it.
4. After you have sent it to the client, press Record estimate as sent on that revision and confirm the date it went out. The row then shows the sent date, when it was recorded and by whom. The enquiry's stage does not change.
5. A revision of a quotation issued before estimates replaced quotations shows the terms it carried over. Read them, then press Replace with the current estimate format and confirm. Until you do, that draft cannot be finalised or sent for approval; if you try, you are told to replace the terms carried over into the draft first. The earlier revision and its files stay as issued. If a draft changes after approval was requested, request approval again: the earlier request is withdrawn then, and the Activity tab records that once, with why and who.

## Events & Exhibitions
- id: sales-events
- area: sales
- status: published
- keywords: events and exhibitions; exhibitions; trade shows; trade fair; expo; upcoming shows; event calendar; calendar view; month view; add an event; add an edition; first edition; which shows are coming; conference
- links: Events & Exhibitions -> /sales/events; Import events -> /sales/events/import
- screens: /sales/events

Events & Exhibitions is the shared calendar of shows, one row per edition, with how many enquiries are linked to each. It opens on upcoming editions; you can filter by name, country and dates, or switch to past editions. Everyone in Sales sees the same calendar; the enquiry figures count only the enquiries you can see. It helps you see which shows are coming up, how much business each one has brought, and which to prepare for.

1. Open Events & Exhibitions in Sales.
2. Search or choose a filter to find a show: the list changes as soon as you choose, and Clear removes the filters. Open a show to see its editions, who exhibited and the agencies to contact.
3. Press Add event for a show that is not listed. One form takes the name, the type and the first edition's dates and place, and one save adds both. If the name already exists, the form shows that event and offers to add the edition to it instead.
4. Press Add edition for the next year of a show that is already listed.
5. Switch from List to Calendar to see the shows by month (Previous, Next and Today move between months; a show's name is on each of its days and opens that edition). To add many shows at once, use Import events with the template.

## Work one event: who exhibited, agencies to contact, observations
- id: sales-event-page
- area: sales
- status: published
- keywords: record an observation; who exhibited; which agency built the stand; agencies to contact; exhibitor history; stand builder; event page; add first edition; add next edition; archive an event; outreach priority
- links: Events & Exhibitions -> /sales/events; Clients & Agencies -> /sales/accounts
- screens: /sales/events/[id]

An event page shows the same show across its editions: who exhibited each year and with which agency, the agencies worth contacting for the next edition (highest outreach priority first), and the enquiries linked to it. At the show you can record what you see on your phone without creating an enquiry.

1. Press Record an observation, choose the edition and the exhibitor, then the agency (or Agency unknown).
2. Read Who exhibited, and with which agency to compare the years.
3. Under Agencies to contact, set the outreach priority and open the account to start outreach or a follow-up.
4. Press Add first edition on an event that has none yet, or Add next edition when the next dates are known: it starts with the last place and you enter the dates. Edit and Archive are under More; archiving keeps the history and deletes nothing.

## Import events from a spreadsheet
- id: sales-events-import
- area: sales
- status: published
- keywords: import events; upload events; bulk add events; events spreadsheet; events template; excel events; csv events
- links: Import events -> /sales/events/import; Events & Exhibitions -> /sales/events
- screens: /sales/events/import

Import events adds many shows and editions to the shared calendar from one file. Each row is one edition and needs the event name, country, start date and end date. Nothing is saved until you confirm the preview.

1. Download the template and fill one row per edition (dates as YYYY-MM-DD).
2. Upload the file and read the preview: each row is marked new, adds an edition, already present or needs correction.
3. Correct any row that needs it and upload again.
4. Press Confirm. All rows are saved together or none.

## Outreach: accounts assigned to you to approach
- id: sales-outreach
- area: sales
- status: published
- keywords: outreach; my outreach; prospects; prospecting; accounts to approach; assigned accounts; log outreach; cold approach; re-engage a client; assign outreach
- links: Outreach -> /sales/outreach; Clients & Agencies -> /sales/accounts
- screens: /sales/outreach

Outreach is your list of accounts to approach before any enquiry exists. Each row shows the account, its contact, the owner, the next action with its due date, and where it stands in words: overdue, due today, waiting for reply or enquiry raised. Logging an activity only records it; nothing is sent to the client. It never creates an enquiry by itself.

1. Open Outreach in Sales and check the company named above the list.
2. Press the button on a row: Log activity after a call, email or meeting, or Set next action when nothing is planned.
3. Choose a status or tick Overdue only to decide what to do first.
4. On the account, choose the Contact for this outreach. When the client is ready, press Create enquiry: the form opens with the account, that contact, the source Outreach and your notes; check it and save. One outreach raises one enquiry: a second try opens the first.
5. Accounts are assigned from Clients & Agencies by the people who manage Sales assignments.

## Sales reports
- id: sales-reports
- area: sales
- status: published
- keywords: report; reports; sales report; enquiries by source; pipeline value; kpi; response time; statistics
- links: Sales reports -> /sales/reports
- screens: /sales/reports

Sales reports are read-only figures in two groups. Current pipeline and follow-ups is as of now and does not change with the dates. Results for the selected period counts only what was logged or closed between the dates. Under each title a line says how many records, which company and which period the figure rests on. If a card cannot be loaded it says so instead of showing zero.

1. Open Reports in Sales.
2. Choose the company above the report (or All my companies), then the period.
3. Press the i beside a title for its definition. A number that is a link opens exactly those enquiries.

## Sales settings
- id: sales-settings
- area: sales
- status: published
- keywords: sales settings; reference code; response target; working calendar; duplicate window; approval policy; vat choices; settings
- links: Sales settings -> /sales/settings
- screens: /sales/settings

Sales settings are shown for one company at a time: Response targets, Commercial approval, Estimates & VAT with the VAT choices, and the Follow-up time zone, the clock that company's follow-up times are typed and shown on. Anything that stops work is listed first, for example a missing reference code and currency, which stops enquiries being recorded. Founders and people who manage Sales settings can change them; others can read them.

1. Open Settings in Sales (under Manage in the menu) and choose the company above the page.
2. Follow a link in the list at the top to the setting that needs filling in.
3. Change a part and press its save button. Parts with changes say Changes not saved yet, and the page asks before you leave with unsaved changes.
4. To change the Follow-up time zone, choose the zone by name and press Save time zone. No existing follow-up moves: each keeps its exact moment and is then shown on the new clock, so tell the team first.
5. The UAE company uses Dubai time, the Saudi company Riyadh time and the Polish company Warsaw time. Hold review reminders, the no next action reminder, report dates and JARVIS stay on Dubai time for every company.

## Flag an enquiry for Operations planning
- id: sales-operations-planning
- area: sales
- status: published
- keywords: flag for operations planning; operations planning; tentative dates; dates are tentative; tell operations about a job; provisional project manager; question from operations; answer operations; remove from operations planning; dismantling date
- links: Enquiries -> /sales/opportunities
- screens: /sales/opportunities/[id]

The owner of an enquiry, or a Sales founder, can flag it so Operations can plan early. Operations then sees its dates, place, technologies, event and your planning notes, never prices, quotes or Sales notes. Tentative means the client has not confirmed the dates; once the enquiry is won it reads as confirmed. Nothing is booked, and a provisional Project Manager named by Operations is only a note. When Operations asks a question, the enquiry's owner gets one notice on Follow-ups and My Day that opens the question.

1. Open the enquiry. On Overview find Operations planning and press Flag for Operations planning.
2. Fill Expected decision date, Dismantling date, Expected teams, Still to confirm and Note for Operations. Leave Dates are tentative ticked until the client confirms.
3. Press Flag for Operations planning. Use Edit planning details to change it later.
4. Read From Operations. If there is a question, write Your answer and press Send answer to Operations.
5. Remove from Operations planning hides the enquiry from Operations again.

## The company you are working in, in Sales
- id: sales-company
- area: sales
- status: published
- keywords: which company; wrong company; change company in sales; choose a company; all my companies; company bar; sales company; switch company; why this company
- links: Enquiries -> /sales/opportunities; Reports -> /sales/reports
- screens: /sales/reports

Sales pages and the Add enquiry forms work in one company, named above each page. It is the company of what you have open, else the one you used last in Sales, else the company you are employed by. If you have several and none of these applies, the page asks you to choose and shows nothing until you do. Follow-ups, Enquiries, Events and Reports can also show All my companies.

1. Look at Company above the list. Press the i beside it to see why that company is shown.
2. Press another company to change it. The next Sales page and Add enquiry open in the company you chose.
3. If the page says Choose a company, press one to see its records.

## Add a proposal version
- id: sales-proposal-version
- area: sales
- status: published
- keywords: add proposal; proposal version; upload a proposal; proposal document; record proposal as sent; proposal accepted; proposals and quotes; proposal register; new version of a proposal
- links: Proposals & quotes -> /sales/proposals; Enquiries -> /sales/opportunities
- screens: /sales/proposals

A proposal is made outside Enginious OS and kept on the enquiry as a file or link, one version at a time. The owner of the enquiry or a Sales founder adds versions. Sent is a date you record after sending it yourself; it is not an approval, and Accepted is not a win. Proposals & quotes lists every version across enquiries with its next action.

1. Open the enquiry and go to Proposals & files.
2. Under Add version, write what changed and choose Upload a new file, Use a file already added or No document yet.
3. Press Add version as a draft. If the file went up but the version did not, press Retry: the file is not uploaded again.
4. After you send it to the client, press Record as sent on that version; record it as accepted when the client accepts it.

## Upload and open files kept in Microsoft on an enquiry
- id: sales-microsoft-files
- area: sales
- status: published
- keywords: upload file; open file; download file; supported file types; large file phone onedrive; file stays in microsoft; name already exists; brief; drawing; purchase order upload
- links: Enquiries -> /sales/opportunities
- screens: /sales/opportunities/[id]

When Microsoft folders are on for your company and the enquiry, Attach file on a Documents to collect row offers Upload file. The file goes straight to the enquiry's Microsoft folder and nothing is copied into the app. Only briefs, drawings, photos and other non-commercial files are kept there: the purchase order, proposals, authorising e-mails and quotations never are.

1. On the row press Attach file, then Upload file and choose one or more files; they upload one after another with progress and Cancel, and the row is filled in once the upload is confirmed. The Add file button on the Files panel does the same for a brief or other file: it goes to Microsoft too. If the screen says the upload could not be confirmed, nothing was recorded and nothing was sent again: look in the folder, and if your file is there press This is my file (select the file you uploaded); otherwise upload again. The app records an upload on its own only when it can prove it was you, in this enquiry's folder, and the file is unchanged since it finished; otherwise it never guesses and you choose the file yourself with This is my file. A row holds one file: choosing or dropping several files at once is refused before anything is sent, and a row that already holds a file offers no upload (to replace it, see step 3). If the screen lists the files found in the folder after an upload that could not be proved (also on the Add a file or link form), nothing has been recorded yet and no row has been marked Received: press This is my file next to yours. Check again only looks at the folder (it never uploads again and never asks the same unprovable question twice); if the folder could not be read completely the screen says so and does not say the file is missing.
2. A name already in the folder is never overwritten: upload it as "name (2)" or open the one there. Programs and macro files are refused, and archives are not checked for harmful content. On a phone, for a very large file, use the OneDrive app to save it into the folder, then choose the file here.
3. Press Open to look at a file or Download to save it; the address is made at that moment and is not kept. Open folder opens the enquiry's folder in Microsoft. A file on Files and links that is not on a checklist row opens the latest saved version, even if someone edited it in Microsoft; the line under it says a newer version was saved. A client brief or a checklist document opens only the version recorded for it: if it was edited in Microsoft, press Check now (it lists the files that need attention and points to the note beside each file). For a document that a Received row holds, the owner or a founder is told to use Add latest file on its row, which attaches the exact new version (the earlier version stays in the file list); anyone else is told to ask the enquiry owner or a founder to review the change, and is never pointed at a control they do not have. A changed client brief says "The client brief changed in Microsoft. The recorded brief hasn't changed." and, to the owner or a founder, "Review the new version in Microsoft" (to anyone else, ask the enquiry owner or a founder to review the new version); it never mentions a checklist row, Add latest file or another upload. A document on a row that is not marked Received, and any file on a closed enquiry, just say it opens only as recorded. If Open or Download refuses a changed file, nothing was opened: press Check now to update the note beside the file. Missing in Microsoft appears only after a check found the file gone. "Has not been checked in Microsoft yet" is neither a change nor a deletion: press Check now. If the status could not be loaded the screen says so. If the screen cannot confirm how a file is used (the checklist or the file type could not be read), it says "We couldn't check how this file is used. Reload the page to try again." beside the file and keeps only what it knows (for example that the file changed in Microsoft). It then says nothing about which version will open, because the server decides that on its own: an ordinary file may still open its latest version, and a client brief or checklist document still opens only as recorded. Reloading clears the message. The screen never says a file has no row, or has a row, when it could not read the checklist. If someone else saved the row first, your file stays in the enquiry's file list (it is not deleted) but is not linked to the row; the screen says so.
4. For the purchase order, proposal or authorising e-mail, use the normal Upload; it stays on the usual path, and the normal upload of a brief is refused for a Microsoft enquiry.
5. If you choose a file that is already recorded on this enquiry as another technical file for the Client brief row, the screen refuses (the file was not changed and its type was not changed): attach it to a Technical drawing, Site photos or Other row, or upload a copy under a new name as the client brief. A file is never promoted to a client brief by choosing it. Anyone with access to the SharePoint site can also place or see files in the enquiry's folder directly in Microsoft.

## Who can see an enquiry's value, files and quotations
- id: sales-commercial-access
- area: sales
- status: published
- keywords: who can see the value; enquiry value; po not visible; files visible; commercial detail; who can see quotations; purchase order access; priced documents; colleague enquiry; reassigned enquiry; can i edit a colleague's enquiry
- links: Enquiries -> /sales/opportunities
- screens: /sales/opportunities/[id]

Everyone with Sales access in your company can view the company's enquiries, including value, files, proposals and quotations, whoever owns them. Viewing is all it gives: only the owner (or a founder) changes an enquiry, adds its files, chooses files for the project or approves, and only someone allowed to assign owners can reassign it. People outside Sales do not see this detail through their own roles. The audit history needs its own permission.

1. To change something on a colleague's enquiry, ask the owner or a founder.
2. To hand ownership over, a founder or someone with the assign-owner permission uses Assign owner. The former owner can still view it afterwards.
3. Priced orders, quotations, proposals and anything linked to a proposal are never shared with the project, even if tagged as a brief.
4. Do not type prices into activity notes or chat for the project team to read.

## Collect the client's documents on an enquiry
- id: sales-file-checklist
- area: sales
- status: published
- keywords: documents to collect; checklist; client brief; drawing; site photos; chase client; waiting for the client; needs revision; working folder; open folder; check now; choose existing; add file; missing
- links: Enquiries -> /sales/opportunities
- screens: /sales/opportunities/[id]

On the enquiry's Proposals tab, Documents to collect shows what is missing and what has arrived, with a short status beside each document. When Microsoft folders are switched on for your company, Open working folder opens the enquiry's folder in Microsoft under your own sign-in (one click, no sharing link) and Check now is an optional refresh that only looks; neither appears when it is off.

1. Add each document you need under Documents to collect (Add to checklist, with who chases it; this only records the need and sends the client nothing). A name that is already on the list is refused ("This document is already on the list"), whatever its capital letters, and the existing row, with its file, owner and type, is left as it is.
2. For a missing document press Attach file, then upload the file, choose one already on the enquiry, or (when Microsoft folders are on) choose a file you saved in the enquiry's Microsoft folder. The list updates by itself: there is no second upload and no separate Mark received. If a file you attached from Microsoft later changes there, the row says so (or says it is missing if it was moved or deleted) and offers Add latest file; choose the latest file yourself. The copy already attached stays until you choose, and nothing is replaced for you.
3. If it is wrong, press Needs revision; if it is not needed, press Not needed. A file that was added as the client brief cannot also be the purchase order: add the purchase order as its own file.
4. Only the owner or a founder changes the list; everyone in Sales can read it. If two people change the same document at once, the second change is refused with "This document was changed by someone else" (or "removed from the list by someone else") and the page shows the latest version: check it and, if you still need to, make your change again. Changing only who chases a document never undoes a file someone just added.
5. File history under a document shows which file was on it, who added or removed it and when, from when this history began. If the connection drops while you save, what you typed stays: check the list before adding it again.


## The job folder of an enquiry
- id: sales-job-folder
- area: sales
- status: published
- keywords: job folder; enquiry folder; microsoft folder; where is the folder; prepare job folder; folder being prepared; folder needs review; folder was renamed; folder was moved; folder missing; move to projects in progress
- links: Enquiries -> /sales/opportunities
- screens: /sales/opportunities/[id]

When job folders are switched on for your company, a new enquiry gets one Microsoft job folder that stays with the job from enquiry to completion. The Job folder panel on the enquiry shows where it is and whether it is ready. Enquiries that already had a working folder keep it unchanged. The app cannot stop anyone from deleting or renaming things directly in Microsoft; it only notices and asks a manager to look.

1. Open the enquiry and find Job folder under Documents to collect. Being prepared means the folder is saved in the app but Microsoft has not confirmed it yet: your enquiry is not affected; press Try again once the time shown has passed. If it says "This record has no job folder yet", a person who can set up job folders presses Prepare job folder (one folder for the whole job, with its own Sales and Project folders; pressing it twice makes nothing new; nothing is moved or shared).
2. When it says Ready, press Open folder. If Open folder is not shown or says "A direct folder address is not given because who can open this folder could not be confirmed", use the files listed on the enquiry: nothing was changed or granted.
3. Needs a manager's review means the folder was renamed, moved, not found, refused or could not be read (a different sentence for each). File actions on this job stay paused until a manager (the enquiry owner, a founder or the project manager) uses Review this folder.
4. After the win is confirmed the panel offers the move to Projects in Progress as a separate step: read what is outstanding, tick the confirmations and press Confirm and move. It is refused, with nothing changed or granted, if who can open the folders could not be established ("Current access to the folders could not be established"), or while an upload is unfinished (try again when it finishes). If the move is not confirmed, press Check and retry; do not start it again.
5. If the panel says the job folder could not load, or "could not be checked just now", the app could not tell whether this enquiry uses a job folder: nothing was created or changed. Refresh and try again; tell your manager if it stays.

## Who is responsible for each required file on an enquiry
- id: sales-required-files
- area: sales
- status: published
- keywords: required files; who is responsible for the file; file owner; file due date; missing file; not applicable; ask for exception; what this does; extension; add the standard list; show more; files that need attention; waiting for the client
- links: Enquiries -> /sales/opportunities
- screens: /sales/opportunities/[id]

When file accountability is switched on, the enquiry shows Required files: each document to collect has a responsible person, a due date, a status and a separate line for what was seen in Microsoft. It adds no notification and does not read e-mail or WhatsApp.

1. Open the enquiry. Add the standard list adds only the missing standard rows. Press Owner and date on a row to choose the responsible person (they must be active and have Sales access) and the due date. A manager does this.
2. A row is Waiting for the client or Pending until a file is attached with Attach file; it is shown Missing only when a person confirmed it. Overdue, Nobody is responsible yet and Not checked in Microsoft are listed under Files that need attention. Press Check files now to refresh what Microsoft shows.
3. A manager who is not responsible for the file uses Record outcome for Not applicable or Confirmed missing, with a reason. The person responsible cannot do this for their own file: use Ask for an exception (not needed, go ahead without it, or more time) with a reason.
4. A manager who is neither the person asking nor the person responsible decides with Decide exception. With nobody to decide, the request stays waiting for review and nothing is approved by itself. Before you ask or decide, the box shows "What this does". An exception to go ahead without a file leaves the file shown as Missing and it still blocks completion until the owner decides otherwise. If that text cannot be shown, the exception is not offered and nothing is changed.
5. If the screen says the item was changed by someone else, it has refreshed: look again and repeat. The list says "Showing N of M, most urgent first". Press Show more to load the next page; a long list is never cut off. If more could not load it says so and nothing was changed: try again.
