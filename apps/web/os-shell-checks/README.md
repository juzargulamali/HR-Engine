# ENGINIOUS OS shell: browser checks (local stack only)

Scripts that drive the real, signed-in application in a real browser. They are **not** part of CI and they **write** to the
database of the app they drive (they create an enquiry, move it through its stages, close and reopen it), so they refuse to run
against anything but `http://127.0.0.1` / `localhost`. Run them against the repository's local full stack
(`packages/e2e-tests/local-stack`, a throwaway Postgres + PostgREST + local sign-in), never against Production or any hosted project.

```bash
# 1. local stack + CRM test grants (founder ceo@, Sales mgr@ and emp@) and company settings, then the app
packages/e2e-tests/local-stack/reset.sh        # see its README for POSTGREST_BIN etc.
#   insert crm_company_grants / crm_company_settings rows for the seeded UAE company (local test data only)
cd apps/web && VERCEL_ENV=production npx next build && VERCEL_ENV=production npx next start -p 3000 -H 127.0.0.1

# 2. checks (each prints PASS/FAIL lines and a verdict)
node os-shell-checks/sales-actions.mjs                       # the real Sales operations end to end (create, stages, hold, availability, links,
                                                             # proposal, Zoho reference, contacts, Won + handover, founder reopen, reports)
node os-shell-checks/sales-workspace.mjs                     # the simplified Sales workspace (needs the sample scenario below, reseed before each run): Follow-ups groups, completing a
                                                             # follow-up never marks Won, Enquiries table (search, filters, sort, Columns), Table/Board, side panel (?open=, Back, unsaved
                                                             # prompt, stale edit), Board moves and refusals, Quick Add, owner picker, authorisation boundaries
node os-shell-checks/sales-crm-readiness-flow.mjs           # Sales & CRM staff-readiness walk-through (needs `seed/sales-readiness.sh`, reseed before each run; writes to the database it drives; fictional data, nothing sent, no Zoho; SHOTS_DIR, light, 1440x900):
                                                             # ONE enquiry from creation to a project with SEPARATE accounts: emp@ creates it, My Day's "due today" link lands on the Follow-ups Today view; an estimate is built and finalised (freezes only);
                                                             # an ordinary proposal is recorded as sent (an estimate cannot, EST01), replacement and the superseded starting statuses; the Zoho form with two people saving DIFFERENT fields at once
                                                             # (both kept), a stale edit of the SAME field refused, an intentional clear, Quote sent refused without the reference and allowed with it, then (decision B) emptying the quote reference at Quote sent refused in words and a correction accepted, and with the save function renamed away the form says saving is temporarily unavailable and writes nothing; Mark Won (the date limit is the Dubai day, the database
                                                             # refuses a future date with no side effect); handover: emp@ saves and submits, the founder assigns, a colleague and even the founder cannot accept, only mgr@ (the assigned PM) accepts, ONE project
                                                             # after a double click and a repeat call; Reports (readable source names); then failed reads provoked on the local database (a read policy that raises, a revoked read) on the Enquiry, Close and
                                                             # Handover pages, one enquiry section and one Reports card: "Could not load", no dependent action, and normal again afterwards
node os-shell-checks/estimate-sent-record-flow.mjs          # "Record as sent" without a stage (needs `seed/sales.sh`, reseed before each run; writes to the database it drives): emp@ records a finalised estimate as
                                                             # sent (no stage move offered, the stage and version stay, the row shows the sent date, when it was recorded and by whom); Estimate sent is offered nowhere;
                                                             # the database refuses a move into it and the earlier app's `p_move = true` call records only; an enquiry left at the retired stage still opens, has its own
                                                             # lane and Reports row, is moved out by its owner (mgr@ cannot act, ceo@ can record on a colleague's enquiry); the migration's own move and its second run
node os-shell-checks/signature-visual.mjs                   # Signature S1: 12 viewports x 2 themes per page; asserts the right page loaded, no overflow, clipped or covered controls, console errors, Tracker targets. PASS/FAIL/SKIP, exit 1 on a failure. Env: LABEL, SHOTS_DIR, PAGES, VIEWPORTS, THEMES. tracker-completed must run alone (it completes the Expo project and cancels its open requirements: reseed afterwards).
node os-shell-checks/signature-interaction.mjs              # Signature S1: real Tab/Enter/Space/Escape, focus return, Chat/JARVIS/record panels, phone Details control, floating controls, reduced motion. Needs the production build. JARVIS test SKIPs unless the simulated pilot is enabled for mgr@.
node os-shell-checks/signature-contrast.mjs                 # Signature S1: rendered contrast (real pixels behind every text run) of the project header, tabs, strip, toolbar and sidebar at 360/390/639/640/768/1024/1366 in both themes. Exit 1 on a failure.
# my-day-checks.mjs needs `bash os-shell-checks/seed/my-day.sh` and `notify pgrst, 'reload schema'` first (without them it reports missing Delivery week data and Sales follow-ups, which is a fixture gap, not a defect)
# signature-visual.mjs also has S7 'x-*' pages (enquiries, enquiry board, inventory stock, operations upcoming/office board, timesheets, reimbursements, attendance, leave, audit log, project work); PAGES=x-timesheets runs one
node os-shell-checks/signature-states.mjs                   # Signature S1: evidence captures (details open, expanded activation proved by signature-evidence.mjs, Chat, JARVIS, record panel) at 390/768/1366 in both themes.
node os-shell-checks/signature-walkthrough.mjs              # Signature S1: slow captioned WEBM walkthrough (desktop and phone) for review.
node os-shell-checks/jarvis-flow.mjs                        # JARVIS part 1 (the assistant) on the isolated stack with the SIMULATED provider (no AI provider is called; needs `seed/jarvis.sh`, reseed before each run; writes to the database it drives; fictional data; SHOTS_DIR, desktop 1440x900 and phone 390x844, light and dark):
                                                             # default OFF = no launcher and ordinary Sales works; the owner's documented SQL switches the pilot on; the launcher only for pilot people with a Sales grant; open, Escape, focus return, keyboard;
                                                             # "what can you do?"; a fictional agency brief -> review card -> a clarification answered -> a field edited -> explicit confirmation with a double click -> the real reference and the enquiry page (timeline says created through JARVIS);
                                                             # a lost answer after the save -> "Checking the original result" -> exactly one enquiry; a likely duplicate needs acknowledging; refusals in words (payroll text, company moved out of the pilot after the review, grant revoked after the review, write kill switch);
                                                             # JARVIS switched off and ordinary Sales & CRM unchanged, a direct database call refused, a DIRECT call to the platform API by an eligible pilot person with an invented proof refused for every write wrapper (nothing created, no confirmed ledger row), and the REVIEW TOKENS lifted from the browser session's own proposal responses used against every wrapper as the MAC, with their own fields, a fresh confirmation id or their body as the payload (90 direct calls, all refused, nothing created: the browser holds no database proof); screenshots and the 20 px mark in both themes. Start the app with the simulated provider (a production build needs the explicit local-stack switch):
                                                             #   export JARVIS_PROVIDER=simulated JARVIS_ALLOW_SIMULATED_ON_LOCAL_STACK=1 JARVIS_CONFIRMATION_SECRET=<32+ characters>; os-shell-checks/seed/jarvis.sh (it gives the database the SAME value, which derives and stores only the proof key: the owner step of the confirmation boundary); os-shell-checks/stack.sh build; os-shell-checks/stack.sh start
node os-shell-checks/jarvis-sales-flow.mjs                  # JARVIS part 2 (the other Sales actions) on the isolated stack with the SIMULATED provider (needs `seed/jarvis.sh`, reseed before each run; writes to the database it drives; fictional data; SHOTS_DIR, desktop 1440x900 and phone 390x844):
                                                             # draft a reply (unconfirmed price, date and availability listed above the draft; nothing written), help from reviewed guidance, register a client or agency (search, then a separate typed confirmation, a
                                                             # same-name organisation needs a tick), update an enquiry (before/after, one save changes only those fields, a stale review refused), change status (evidence and effects shown, Won/Lost/hold never offered, a
                                                             # non-owner and a stale card refused), meeting notes (activity and follow-up saved together, a vague date asked for not guessed, a Won enquiry takes no follow-up), access revoked and the write switch, JARVIS off
                                                             # and ordinary Sales & CRM unchanged, every wrapper refused when called directly with JARVIS off; same environment variables as jarvis-flow.mjs
node os-shell-checks/sales-ops-handover-gaps-flow.mjs      # the five Sales / Operations / Projects handover changes (migrations 20270112000100 to ...0500), separate sessions (emp@ Sales, lead@ Operations Manager, mgr@ Project Manager,
                                                             # hr@ project member, hr1@ summary only, ceo@ founder); reseeds itself and writes to the database it drives; SHOTS_DIR, SHOT_PREFIX: the handover's agency, site contact and notes to the project and
                                                             # who sees them; one Operations-question notice that opens the question; outreach contact, the Outreach source and one enquiry per outreach; a save whose answer is lost, then retried; a Warsaw-zone company
node os-shell-checks/projects-flow.mjs                      # Projects & Tasks end to end through the simplified screens (needs the Projects seed: see below; reseed before each run): Sales handover,
node os-shell-checks/project-scheduling-flow.mjs            # Scheduling (needs seed/base.sh): who is booked twice in Operations and its absence on the office board, one site state in Month / Week / Agenda / Site schedule / Work, Back to Calendar, the work package count on the Projects list, the Work schedule at 390 and 360 px
                                                             # PM acceptance, team, milestones (Plan menu), Add task, in-place status and review rules, due-date change with dependents, Plan (Delivery / Site,
                                                             # List / Calendar / Timeline, legacy addresses), site bookings and overlaps, Quick Add internal project, calendars, summary-only access,
                                                             # discussion, scope change, client timeline PDF, completion, reopening (Manage menu)
node os-shell-checks/projects-workspace.mjs                  # the simplified Projects workspace (needs the sample scenario below, reseed before each run): directory table (search, filters, sort), Board and its status
                                                             # form, summary panel, Next milestone only for members and founders (also absent from the page HTML), My Work (filters, Board, columns, My projects),
                                                             # quick changes by role, task panel (Back, direct address, unsaved text, stale edit), Work grouping, review queue, Jump to task, Manage menu,
                                                             # cross-company isolation, revoked grant and membership, HR tables unchanged
node os-shell-checks/my-day-checks.mjs                       # the new My Day (needs `seed/my-day.sh`, reseed before each run; read-only): one greeting, People & HR below with no figure shown twice, each figure equals what that person's own session can read (counted in the database as that person), live clock count vs recorded attendance, widgets only for people whose access allows them, company boundary, phone order and no sideways scroll
node os-shell-checks/rollout-checks.mjs                     # Stage 4-7 interaction rules across modules (needs `seed/my-day.sh`, which builds the sample scenario plus Inventory; read-only): rows and cards open
                                                             # their record from the empty part (Sales enquiries, board, follow-ups; Inventory items, requests, movements; Employees, Policies; phone cards),
                                                             # controls inside a row do only their job, Ctrl-click opens a new tab, status words carry a colour cue, back links keep the filters and the
                                                             # place in the list, stacked phone tables carry their column names, and the no-access / not-found cards
node os-shell-checks/project-tracker-flow.mjs                # the Project Tracker (Phase 1 of the upgrade plan; needs `seed/project-tracker.sh`, reseed before each run; writes to the database it drives; fictional data; SHOTS_DIR; MODE=before takes the old build's screenshots with no assertions):
                                                             # the project home lands a manager on the Tracker and a member on Work; four activations and no requirement read "4 activations need requirements" and Add requirements opens that row on the
                                                             # existing form; the populated Tracker (eight activations in three zones) at 1366 and 390 px in both themes; a row opened, its next action followed to the exact requirement, Back to the same row;
                                                             # search and filters, a linked row beating a filter; old addresses; the header's Team and Feedback & changes and the Files tab; the Work page listing the equipment draft once; a member
                                                             # and a summary-only viewer; overflow in the page and nested wrappers; My Day and Sales still fit after the shared styling change
node os-shell-checks/page-survey.mjs                        # visits every signed-in page as one person (PERSONA, THEME, WIDTH, OUT env vars), records status, console errors, sideways scroll and a screenshot of each
node os-shell-checks/rollout-screenshots.mjs                # the representative screenshots of the Stage 4-7 pull request (docs/os-rollout-screenshots)
node os-shell-checks/people-access-flow.mjs                  # People & Access (seed with `seed/budget.sh`, reseed before each run): the System Administrator sees accounts and HR roles but no Module access tab; a Sales and Projects founder gives presets
                                                             # on top of what a person has (shown first, nothing removed), a stale form is stopped, the database's own refusal is shown, removal asks first; a budget
                                                             # access manager gives and adds budget rights and meets the last-manager protection; an HR Admin edits job title, department and reporting line (audited,
                                                             # reporting circles refused) and sees no addresses, accounts or roles; everyone else has no menu entry and is told there is nothing to manage; old addresses redirect
node os-shell-checks/people-access-screenshots.mjs out-dir   # the representative screenshots of People & Access (docs/people-access-screenshots)
node os-shell-checks/inventory-workspace-flow.mjs           # the simplified warehouse day on the REAL screens (needs seed/inventory.sh; RESEED=1 reseeds; writes to the database it drives): Today (one row per job, the warehouse named),
                                                             # the request workspace Prepare -> Send out -> Receive back (reserving sends nothing; a partial dispatch is flagged and recorded against the request; a partial return needs a
                                                             # condition and is recorded against the project, counted stock is never attributed to a request line), Owned/Rented when receiving, the item panel's actions and the
                                                             # unplanned-dispatch wording, the warehouse switcher, old addresses redirecting, and what a Project Manager, a plain employee, a custody reader and a person with no access get
node os-shell-checks/inventory-returns-and-links-flow.mjs # focused follow-up check (needs seed/inventory.sh; RESEED=1 reseeds; writes to the database it drives): the request panel and Project -> Equipment say the same honest thing about returns as the workspace (counted stock sent for two requests listed ONCE for the project, a single-request item keeps its figures, units untouched), for the founder (can read stock) and the Project Manager (cannot);
                                                             # and old labels/QR codes/bookmarks (/inventory/scan?c=, /inventory?unit|open|action|codes|project|q|tracking=, /inventory/employees, /inventory/movements) keep every parameter and open the right record, also after signing in from signed out, without recording a movement
node os-shell-checks/inventory-transfer-location-flow.mjs   # physical location versus ownership (needs seed/inventory.sh; RESEED=1 reseeds; writes to the database it drives): equipment owned by one company, kept in another company's warehouse, moved Dubai to Riyadh through Send, In transit, Receive: same barcode, serial and owner; source stops showing it as available at send, destination shows it (Owned by ...) only after receipt; scan resolves the same unit before and after; a person without the owner's grant reads nothing of it; PART 2 across companies (needs migration 20261218000100): equipment owned by one company sent Dubai to a warehouse run by another company with sharing authorised, seen as incoming by a person who works there only (minimum fields, 'Owned by', no cost, none of the owner's other units), received through the screen, traced by both sides through dispatch and receipt, and refused to everyone else; revoking the authorisation AFTER dispatch strands nothing (counted cards sent, sharing revoked, the receiving operator still sees them and the laptop with "Sharing revoked—contact owner", receives them, reads "N × item · Owned by ... · at the hub"; new dispatches refused; authorising again clears the flag)
RESEED=1 node os-shell-checks/inventory-phase2-flow.mjs     # Inventory Phase 2 (needs seed/inventory-phase2.sh: a second warehouse called Dubai under the second company, sharing allowed; RESEED=1 reseeds; writes to the database it drives):
                                                             # (i) at 390 px a transfer between two companies, a partial receipt with one unit damaged, a retried receipt posting once, the remainder on reopening, custody and History;
                                                             # (ii) Give equipment, a partial return with one item damaged, the holder, returned and available quantities across With people, Stock, the unit, My equipment and History;
                                                             # (iii) Setup at 390 px and 1366 px: Warehouses and bins, Catalogue and tracking, the company, warehouse and a new item carried into Receive stock. 29 steps.
node os-shell-checks/inventory-live-screenshots.mjs out-dir   # the representative screenshots of those real screens (docs/inventory-simplification-screenshots/live), desktop and phone, dark and light
node os-shell-checks/inventory-concept-checks.mjs out-dir       # the Inventory simplification CONCEPT (fictional data, no sign-in, no database; run against `next dev` with OS_PREVIEW_ENABLED=1, BASE_URL=http://127.0.0.1:3100): Today (groups, row click, switcher, failed source, single warehouse), Prepare, Send out (flags before confirmation), Receive back (condition required), Stock and Receive stock, Scan, History, Manage; axe, phone overflow, console errors; dark + light, desktop + phone
node os-shell-checks/nav-smoke.mjs                          # small navigation smoke check of the shared shell (read-only): every module is reachable by clicking, every link the shell offers renders (founder, employee, Sales manager; desktop and phone)
node os-shell-checks/a11y-states.mjs                         # keyboard and focus (Tab reach, focus ring, dialog focus and Escape, panel focus and return, Board Move to, My Work status),
                                                             # axe (WCAG 2.1 A/AA + best practice, serious/critical) on 13 pages x desktop/phone x dark/light, and "an error is not an empty list":
                                                             # with OUTAGE_STOP_CMD / OUTAGE_START_CMD set it stops the data service while pages load (needs the sample scenario)
node os-shell-checks/shell-checks.mjs                        # navigation per persona, Coming soon, titles, mobile bar/drawer, keyboard, theme persistence,
                                                             # clock status, /os-preview refused (signed in and signed out; see below), account menu keyboard order (browser and installed app)
                                                             # Needs `bash os-shell-checks/seed/scenario.sh` (then restart the gateway; `mgr@` is a Project Manager only once the sample scenario exists) and a production build with
                                                             # VERCEL_ENV=production. /os-preview: the status is HTTP 200 because the root loading boundary streams the head before the layout's notFound() runs, so the check
                                                             # reads the document and the rendered page (404 marker, no preview text, no navigation or controls) instead of the status; an unknown path under /os-preview is still a real 404.
                                                             # Account menu: real Tab / Shift+Tab / Enter / Escape, the controls are compared by name and order (no fixed Tab count); Install Enginious OS is expected only outside the installed app.
node os-shell-checks/phone-fit.mjs                           # 360 and 390 px, dark + light, 26 pages: no horizontal scroll, no clipped bottom-bar label, nothing under the bar
node os-shell-checks/contrast-audit.mjs out.json ceo@e2e.local desktop   # rendered WCAG contrast of every text node on ~35 pages x 2 themes
node os-shell-checks/screenshots.mjs out-dir                 # dashboard, Sales opportunity, attendance, Sales list, mobile menu; dark + light
```

`contrast-audit.mjs` walks every visible text node, resolves its real foreground and the real background behind it (compositing
translucent layers), and fails anything under 4.5:1 (3:1 for large text). It also records how strongly input borders stand out.
The token-level guard that runs in CI is `src/app/theme-contrast.test.ts`.

## Usability check for every new flow (release criterion)

Before a flow is called done, walk its common path as the staff member who owns the task, on desktop and at 390 px, and record the steps taken. Start from their existing task and show the next useful action in context; reuse what OS already knows and ask for each fact once; do routine validation in the background and show exceptions in plain language with a direct way to fix them; no technical steps. Before adding a screen, question or confirmation, check that it removes work or prevents a specific error, and remove repeated inputs and detours before handoff.

## Projects & Tasks seed (local stack only)

`projects-flow.mjs` expects, in the throwaway local database: the Sales grants of the CRM seed (ceo@ founder; mgr@ and emp@ plain), a Sales
reference code, Projects access (`proj_company_grants`: ceo@ founder; mgr@ = the Project Manager, lead@ = a department head, hr@ = a project
member who is also an HR admin, hr1@ = directory only; admin@ none), `proj_company_settings` (UAE), and one **Won** opportunity owned by emp@. It then
does everything else through the real screens. `phone-fit.mjs` and `contrast-audit.mjs` include the Projects pages when a project exists.

## Sample scenario (local stack only)

`sales-workspace.mjs`, `workflow-steps.mjs` and the Projects checks expect the shared sample scenario: the Projects seed above plus four open
enquiries owned by emp@ (one overdue, one due today, two upcoming), a Won enquiry with an accepted handover, one client project with a
Programming team, tasks (one overdue, one waiting for review) and a short discussion. `sales-actions.mjs` instead starts from the Sales grants
only (an empty Sales database). Both write to the database they drive: reseed before every run.

`seed/jarvis.sh` is the start of `jarvis-flow.mjs` (Sales settings for the UAE and the Polish company, Sales grants for emp@ (both companies), mgr@ and ceo@, one fictional agency and one fictional end client, no enquiry, JARVIS left OFF). `seed/sales-readiness.sh` is the start of `sales-crm-readiness-flow.mjs` (Sales and Projects grants for separate people, one fictional client, no enquiry). `seed/sales.sh` is the Sales-only start of `sales-actions.mjs` (grants for ceo@, mgr@, emp@ and the UAE settings). `seed/base.sh` is the Projects seed (Sales and Projects grants and one Won
enquiry). `seed/scenario.sh` builds the whole sample scenario above through the real functions as the real people (it runs `seed/base.sh` first). `seed/inventory.sh` is the Inventory
scenario (it also runs `seed/base.sh`). Each of them resets the database, so run exactly one before a check.

`phone-fit.mjs` and `contrast-audit.mjs` cover the list, board, side panel, Quick Add and menu states of the new Sales and Projects workspaces
(and skip a panel only where the signed-in person legitimately has no access, for example Sales for a Projects-only user).

## Inventory workflow checks (local stack only)

Real-browser workflows of the Inventory module, each driven as the real people and confirmed in the database. They need the Inventory seed
(`seed/inventory.sh`, which also builds the Won opportunity of `seed/base.sh`) and **write** to the database they drive, so each one reseeds
itself first when run with `RESEED=1` (the app keeps running: it holds no database state). Screenshots go to `docs/inventory-screenshots/`
(`SHOTS_DIR` overrides). Shared plumbing is in `inventory-flow-lib.mjs`.

```bash
node os-shell-checks/inventory-smoke.mjs                                 # every Inventory screen opens without errors
RESEED=1 node os-shell-checks/inventory-flow-1-stock-to-reconcile.mjs    # opening count, labels (QR decoded), project request, reserve, partial dispatch,
                                                                         # partial return (good + damaged), outstanding, final reconciliation, ledger check
RESEED=1 node os-shell-checks/inventory-flow-2-employee.mjs              # employee request, issue, My equipment, HR view, reserve refusal, return, reassign, leaver, no private data
RESEED=1 node os-shell-checks/inventory-flow-3-sales.mjs                 # Sales check card, template, out of date, no cost/custody in Sales, winning, handover import once
```

Each prints PASS/FAIL per step and a verdict, and exits non-zero on a failure. `stack.sh reset|build|start|stop|all` rebuilds the stack after code changes.

### Inventory workflow checks 4 and 5 (transfers, conflicts, access)

```bash
RESEED=1 node os-shell-checks/inventory-flow-4-transfer-and-conflicts.mjs   # ONLY=A1,A2,A3,A4 runs sections
                                                                           # A1 project A -> project B in one movement (UI), a third project's reservation never displaced, destination rule
                                                                           # A2 overlapping reservations refused in words, extension that collides displaces nobody, two sessions race for the last unit / last quantity
                                                                           # A3 Dubai -> Riyadh: in transit, not reservable at Riyadh, Dubai-only operator cannot receive, partial receipt, overdue never ready
                                                                           # A4 Poznan time zone across the last Sunday of March / October (browser clock deliberately New York), UTC stored
RESEED=1 node os-shell-checks/inventory-project-notes-flow.mjs            # dispatch notes and return checklists (notes switched on for the AE company with the founder function inv_set_project_notes): Send out -> success panel with the
                                                                           # numbered PDF (downloaded, read with pdftotext / pdffonts / pdfimages) -> PM pending on My Day and Project -> Equipment -> acknowledge -> warehouse sees the status
                                                                           # in History and the PDF names the PM -> return checklist -> PM reports a difference -> Today row -> warehouse answers ("the record stands", then "Corrected": a NEW note cites the old one, the old note and its events unchanged); custody unchanged throughout; who may read
                                                                           # the PDF; light/dark, phone width, axe; switch OFF: nothing new shows. OUTAGE_STOP_CMD / OUTAGE_START_CMD add the "could not load" section.
RESEED=1 node os-shell-checks/inventory-flow-5-access.mjs                   # ONLY=B1..B9 runs sections
                                                                           # menu entries per person, pages and page HTML, direct PostgREST calls with each person's real token (functions, tables, read-only),
                                                                           # costs (founder only, explicit view_costs grant on the Access page), locations, another company and the sharing row,
                                                                           # access revoked while a page is open, direct addresses and the signed-out scan address, no automatic grants
```

`inventory-flow-lib.mjs` also exports `rpc` / `rest` / `tokenFor` (sign in through the local gateway as the app does, then call `/rest/v1/...` with that token): this is how the
checks prove that the DATABASE, not the page, refuses a wrong-role action.

### Inventory accessibility, scanning and screenshots

```bash
node os-shell-checks/inventory-a11y.mjs            # keyboard + focus, axe (serious/critical) on 22 Inventory pages x desktop/phone x dark/light, and the outage check:
                                                   # it stops PostgREST, expects "Could not load" (never "no items" / "no access"), then starts PostgREST again with the same
                                                   # settings as local-stack/start.sh and REWRITES /tmp/inv-stack/postgrest.pid so a later stack.sh reset can stop it
node os-shell-checks/inventory-scan-camera.mjs     # scanning with a SIMULATED camera (see the warning below)
RESEED=1 node os-shell-checks/inventory-screenshots.mjs   # dark-*, light-* (1280 px) and mobile-* (390 px) PNGs of every Inventory screen into docs/inventory-screenshots/
```

**The scan check uses a synthetic camera inside Chromium** (a QR video generated by ffmpeg from the label payload, fed with
`--use-fake-device-for-media-stream --use-file-for-fake-video-capture`). It is NOT a phone camera. Real iPhone Safari and Android Chrome scanning (focus, glare, small
printed labels, the browsers' own permission prompts) is not verified by any script here and still needs a real phone.


node os-shell-checks/project-phase2-finish-flow.mjs         # Finish Phase 2, role by role (needs `seed/project-plan.sh`, reseed before each run; writes to the database it drives; fictional data; SHOTS_DIR): the Project Manager's Preview briefing equals the technician's phone view; a passed date never reads as started and only an explicit record does; the provisional note names who to contact; call time is not the activity start; a confirmed date or venue move notifies only the affected crew with previous and new values; Operations lists each dated activity once with its exact link, keeps the company visible, links the equipment request and shows both commitments of a staffing overlap; Files & client plan chooser with a frozen issued version that still opens
node os-shell-checks/project-phase2-queues-flow.mjs         # Finish Phase 2 queues (needs `seed/project-plan.sh`, reseed before each run; writes to the database it drives; fictional data): a Project Manager's output waits on Operations with the exact version link, the author side cannot self-review, the assigned reviewer reaches the exact version from My Day, Operations and My Work, changes requested follows across views, the Projects list next commitment and Manage team, and the Projects list and Calendar Agenda on a phone

node os-shell-checks/project-main-compat-flow.mjs        # compatibility smoke test of a PREVIOUSLY DEPLOYED build (for example main in a separate checkout) against a database built from ALL current migrations (needs `seed/project-plan.sh` from this checkout, reseed before each run; writes to the database it drives; fictional data): pages open, an ordinary project edit that fires the new crew-notice trigger saves, what the crew would see on that build

`projects-flow.mjs` was repaired on 2026-11-15 against the current screens: project teams and work packages (renamed controls), suggested stages behind their disclosure, "All site timeline items" on the Site schedule, and the project's Chat group in place of the Discussion tab. It also drives individual tasks on the client timeline (choice, preview, issue, PDF with planted secret strings, member and summary-only refusals). It takes about 15 minutes; `STEP_TIMEOUT=12000` shortens waits while repairing a step.

# Correction round 1 (Signature): local stack only, fictional data, read-only unless stated
# node os-shell-checks/boundary-selftest.mjs         # 17 simulated failed loads / wrong pages / leaks must each be judged correctly (pure, no browser)
# node os-shell-checks/boundary-selftest-live.mjs    # signed-out visit, aborted request, HTTP 500 and a missing denial text through the real browser path (local stack)
# bash os-shell-checks/seed/boundary-fixtures.sh     # after populated-modules.sh: private-data markers, unlinked system administrator, unrelated employee, managerless employee, ungranted Polish executive (local-only guard)
# node os-shell-checks/touch-audit.mjs               # touch emulation (coarse pointer) at 360/390/768 over 55 screens; MODE=desktop keeps the mouse widths separate; OUT=dir
# node os-shell-checks/sales-checks.mjs              # five enquiry tabs (click, selected, panel, in view, End/Home by element identity) and the 390px Board last-lane keyboard reach
# node os-shell-checks/panel-escape.mjs              # nested Escape (menu, dialog), unsaved-edit prompt (cancel/confirm), pointer access to the visible list
# node os-shell-checks/exemption-proof.mjs           # proof for each launcher-overlap exemption (also called by signature-visual.mjs)
# node os-shell-checks/launcher-cases.mjs            # Board switch, employee Open links and Tracker Excel menu against the floating launchers (hit tests, touch tap on Board's edge)
# node os-shell-checks/panel-clearance.mjs           # JARVIS and Chat panels against the top bar (desktop, short laptop, phones): hit tests, theme toggle with the panel open, Escape focus return
# node os-shell-checks/my-day-focus-order.mjs        # Tab and Shift+Tab through My Day at 390, 768 and 1363: card order, contiguity, nothing under fixed elements
# ONLY=panel-focus node os-shell-checks/signature-interaction.mjs   # side-panel keyboard containment only
# bash os-shell-checks/seed/populated-modules.sh && node os-shell-checks/module-checks.mjs   # populated Finance/hours/claims/Inventory/HR/Sales records, role and boundary checks (MODE=screens|boundaries|all); reseed afterwards (/tmp/reseed.sh style clean reset)
# LABEL=before node os-shell-checks/load-compare.mjs  # requests, JS/CSS bytes and load time for My Day, the Tracker and a dense list
# signature-visual.mjs also checks: the query is kept, the Sales board lanes and cards, the Finance inbox filters, launcher overlap (launcher-overlap.mjs); FAIL_AFTER_SETUP=1 proves fixture cleanup.

# Round 3 (S7): birthdays and boundary evidence
bash os-shell-checks/seed/birthdays.sh   # local fictional birthdays relative to today (Eve, Una, Leo, Pola, Piotr Prezes-Nogrant today; Noor tomorrow; Max yesterday; a terminated employee today). Run after seed/boundary-fixtures.sh; guarded to the local stack; idempotent
MODE=boundaries LABEL=r3 TREE=<sha> RESULTS_DIR=<dir> node os-shell-checks/module-checks.mjs   # acceptance and observation totals are reported apart; exits non-zero on a failed or blocked acceptance check
node os-shell-checks/boundary-selftest.mjs && node os-shell-checks/boundary-selftest-live.mjs   # the verdict function and live failure cases (nav status, redirect, load failure)


# Round 4 (privacy and birthdays; local stack, fictional data)
# bash os-shell-checks/seed/birthdays.sh            # after populated-modules.sh and boundary-fixtures.sh: adds Saudi, second-company, leap-year, terminated and executive personas (sa.worker, cto.sa, other.co, lonely, ceo.global, ceo.revoked) and VERIFIES the rows it made (exit 1 on any missing one)
# node os-shell-checks/privacy-api-checks.mjs       # through the gateway with real tokens, no app: direct/wildcard reads of personal_email, phone, date_of_birth refused (42501) for every non-owner persona, checked reader, birthday response keys; prints booleans only, exit 1 on any failure
# node os-shell-checks/dob-api-checks.mjs           # HR-only date of birth through the gateway with real tokens: self direct change, removal and combined edit refused (403, 42501) with read-back, authorised HR control, employee_set_date_of_birth per persona ('denied' for non-HR), stale-form conflict, anonymous refused; restores the data; exit 1 on any failure
# node os-shell-checks/dob-form-flow.mjs            # real browser: populated HR form (correct the date, older prefilled form keeps the newer date, outdated explicit edit refused, removal checkbox) and the self-service form (own date visible, no date input, phone saved); restores the data
# node os-shell-checks/privbd-gate-check.mjs <url> [<url>...]   # Stage C gate: asks each deployment for /api/release-capability; a 404 or a missing flag prints HOLD / GATE CLOSED (exit 1)
# Finance-only login (PR #122 follow-up): seed/boundary-fixtures.sh adds fin.only@e2e.local (Fiona, Finance grant on the UAE company, no HR/executive/manager/admin role); the gateway and browser checks cover it per private field with a populated metadata control.

## Installable app (Stage 6A)

```bash
BASE_URL=http://127.0.0.1:3100 SHOTS_DIR=/tmp/pwa-shots node os-shell-checks/pwa-flow.mjs   # manifest and icons before sign-in, no worker, shortcuts, install sheet, offline bar, 390/820/1280 px light and dark, display session kept on /tv, QR decode (sets and restores one display flag on the local test account fin@)
BASE_URL=http://127.0.0.1:3100 RESTART_CMD=<script that restarts next start with another VERCEL_GIT_COMMIT_SHA> node os-shell-checks/pwa-update-flow.mjs   # build A to build B on the same address (start the first server with VERCEL_GIT_COMMIT_SHA=aaaaaaa1)
```
```bash
BASE_URL=http://127.0.0.1:3100 SHOTS_DIR=/tmp/pwa-shots node os-shell-checks/pwa-workflow-flow.mjs   # the four shortcuts against real workflows: content per person, attendance rows before/after, no camera or write, clock, approval, task, scan, sheet fit, focus, standalone Back, spent install prompt
BASE_URL=http://127.0.0.1:3100 SHOTS_DIR=/tmp/pwa-shots node os-shell-checks/pwa-resume-flow.mjs     # sign-out then Back, revoked, deactivated, account switch, lost grant, temporary failure, offline
BASE_URL=http://127.0.0.1:3100 SHOTS_DIR=/tmp/pwa-shots node os-shell-checks/pwa-interrupt-flow.mjs  # offline before an action, committed save with the answer lost, retry, one approval
```
```bash
BASE_URL=http://127.0.0.1:3000 SHOTS_DIR=/tmp/pwa-shots node os-shell-checks/pwa-return-flow.mjs     # ordinary returns are seamless (needs seed/base.sh): 20 returns with no cover or wording, one silent request after the quiet gap, two app tabs and another page, a 390 px phone, sign-out in another tab, lost permission (next action and next read refused), a back/forward-cache restore covered until confirmed
BASE_URL=http://127.0.0.1:3000 SHOTS_DIR=/tmp/pwa-shots node os-shell-checks/pwa-delayed-refresh-flow.mjs  # the save lock after an uncertain save: older reads do not release newer holds, a failed screen-data read keeps it locked, Check again during recovery, the 390 and 430 px layout with a normal tap, an offline save refused locally, one clock-in and one record (its return-cover cases were removed with the cover)
BASE_URL=http://127.0.0.1:3100 SHOTS_DIR=/tmp/pwa-shots node os-shell-checks/pwa-interrupt-pending-flow.mjs  # an uncertain save stays locked until the page is re-read; failed read, Check again, offline refusal, approval
BASE_URL=http://127.0.0.1:3000 LABEL=after node os-shell-checks/pwa-return-compare.mjs     # the same 20 tab switches counted on any build (run it on an older build's address for the before figures): what was held or unusable, page reads, session checks, requests
```
After a reset and a seed, run `notify pgrst, 'reload schema'` on the local database before a flow (a stale data-service cache shows "could not load"). Simulated devices only (Playwright emulation); physical-device results are in `docs/enginious-os/modules/pwa-installable-app.md` section 9.

<!-- BEGIN PROOF AGENT: Microsoft-managed files, coverage (branch claude/sweet-albattani-pojujf) -->
## Microsoft-managed files: what the browser walkthroughs cover and do not

Two flows, both LOCAL STACK ONLY (throwaway database, local data API and sign-in stand-in, fictional people, the in-memory Microsoft stand-in "Test adapter"). Nothing contacts Microsoft, Vercel or a hosted database.

* **`m365-cloud-flow.mjs`, run with `m365-cloud-run.sh`** (cloud files ON: owner verification and the cloud switch set as the owner packs 43 and 47 do, locally). `LOCAL_ENV=<env file> SCRATCH=<dir> bash m365-cloud-run.sh` (needs `M365_FILES_ENABLED=1`, `M365_LOCAL_TEST_ADAPTER=1`, `M365_PROTECTED_OWNER_IDS`, `CRON_SECRET`, `JARVIS_CONFIRMATION_SECRET` (32+ characters: without it, production-mode builds issue no upload attempt and every upload ends in the explicit "This is my file" selection), `M365_DIAGNOSTIC=1` (so the diagnostic refusal step proves something), local keys, and a fresh `next build` with the same `NEXT_PUBLIC_*` values; `KEEP_STACK=1` leaves the stack up). Every step ends **PASS, SKIP or FAIL**; a step that was not exercised is a SKIP with its reason, never a pass; the summary counts the three separately and the exit code is 1 on any FAIL. Steps: setup; Microsoft upload control shown; small direct upload and a 17 MiB upload in 8,192,000-byte slices (multiples of 320 KiB) with the stand-in drive applying the slice rules; Open on both working files (browser receives the fixture bytes); **delayed copy** (drive holds the copy pending): version recorded once, "Copying" with Check again, no Submitted; Check again while pending starts no second attempt or copy; the copy lands, Check again finishes it with exactly one version, one attempt, one protected copy row (metadata evidence) and one destination file; reviewer Open submitted file and Download (bytes equal the fixture); approval; an Arabic task on the immediate-copy path; Sales upload, Received, Open and Download (bytes equal the fixture); a cleared Microsoft file shared as a handover input and opened from the **project** side (bytes equal the fixture); `storage.objects` identical in every bucket; browser trace (no body over 100 KB to the app or data API, no `/storage/v1` request); no app response is a file and the stand-in's `bytesRelayedThroughServer` is 0; no server-side Storage request (local gateway log). **Focused cases (round 3):** D1 Cancel during a 17 MiB upload (DELETE sent, session gone, nothing recorded, only slice 1 reached the drive); D2 same name refused, "Upload as name (2)", both files open with their own bytes; D3 lost reply on the final slice ("could not confirm", nothing recorded, no resend, explicit "This is my file"); D4 delayed copy with Check again twice, then (attempt aged 11 minutes in the LOCAL database) Submit again starts a new attempt and the late copy of the old one is never registered; D5 checklist row single-file (multi-file drop refused before any network call, busy drop refused, occupied row has no upload control); D5b replacement through "Add latest file" (a real PASS since round 4: the state function reads the new records); D6 diagnostic refusal (panel absent outside Production); D7 diagnostic success (SKIP: cannot be satisfied locally); C5 sanitised outcomes of every request to a fictional host. The browser is launched with `--no-proxy-server` (set `FLOW_ALLOW_PROXY=1` to allow the machine proxy): with the sandbox proxy allowed, each download navigation made one extra, harmless connection to the fictional download host that the proxy refused.
* **Round 4 steps (`R4-*`, same flow file).** `R4-J1a..J1d` explicit selection after a completed upload (the completion reply without its content tag, or with the tag of another revision, a temporary read error, an incomplete folder read; Sales "Add a file or link", a checklist row, a Projects task; two people with identical name and size and ONE completion). `R4-J1e` the missing signed attempt: **a second run of the same flow with the app started WITHOUT `JARVIS_CONFIRMATION_SECRET`** (`R4_ONLY=1 R4_PHASE=noattempt`, an env file without that line); in the normal run it is a SKIP. `R4-J2a..J2c` the checklist replacement (D5b: attach v1, edit in the stand-in, Check now = Changed with no intermediate Missing, Add latest file, bytes equal the v2 fixture; then unchanged, missing, unknown, unavailable read, unauthorised reader, cloud off for the reader, legacy rows, stale revision, a true race (a local throw-away trigger plays the other person's save), "other" never promoted to "brief", handover clearance rules). `R4-J3a/J3b` the delivery-plan route (a task-folder Microsoft file chosen in the plan and attached as a reference and as installation evidence, exact-revision open by bytes, a changed file refused, no workshop-photo role, a reader outside the pilot, cloud off, loading state, empty versus failed list, no temporary address anywhere in a data-only dump). Knobs: `R4_ONLY=1` (setup, round 4 steps and the C checks only), `R3_ONLY=1` (skip the round 4 steps, for a schema without row 90), `R4_PHASE=main|noattempt`, `APPDIR=<worktree>` (run another build against the same database and flow), `AFTER_DB_SQL=<file>` (apply an owner pack, for example 96, to the freshly built database; also in `file-pilot-run.sh`), `MIGRATIONS_BEFORE=<file>` (build the schema as it stood before a migration), `SHOT_SCALE=2` (retina screenshots; any flow using `lib.mjs` `newPage`). Harness faults are all in the stand-in or in the browser harness, never in the app: the completion reply is edited in the browser harness (`rep`), a temporary read error is injected with the test route op `failNext`, a lost reply or dropped connection with `failUpload`. Local database fault injections (a revoked execute grant for the "could not load" cases, a throw-away trigger for the race) are made and removed inside the step.
* **`file-pilot-flow.mjs`, run with `file-pilot-run.sh`**: the founder pilot regression (old pilot ON, cloud files OFF): Sales checklist, handover, working folder, digest evidence, Microsoft off, phone width. Kept and run on every build.
* **Harness bridge (named limitation).** The browser cannot reach a real Microsoft host, so Playwright answers the fictional upload and download hosts and hands each slice or address to the stand-in drive through the TEST control route `app/api/test/m365-cloud` (operations `upload`, `download`, `counters`, `copyMode`, `settle`, `failUpload`, plus the older `put`, `edit`, `rename`, `move`, ...). The route answers 404 unless `M365_LOCAL_TEST_ADAPTER=1`, the app is not on Vercel and the caller sends the cron secret (`route.test.ts`). Test bytes pass through that route only, never through an application route. A slice larger than the framework's 10 MB request limit is sent in 3 MB parts.
* **Simulated, not verified live:** every Microsoft behaviour (Graph, SharePoint permissions and Protected-folder privacy, upload-session and temporary-address semantics, `createdDateTime`, `@microsoft.graph.downloadUrl`), the real phone, real-device pop-up behaviour. Not covered by a browser flow: the diagnostic SUCCESS path (needs Production plus the real adapter), the Protected-copy changed/missing states in the browser (covered by component and server-action tests).
<!-- END PROOF AGENT -->
