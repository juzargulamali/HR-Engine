> **Status of this document.** This is the master roadmap and long-term direction for the Project Tracker and lighter everyday screens, saved from the owner's brief of 15 December 2026 so future phases start from the same text. **Only Phase 1 is being built** (draft pull request from `feat/projects-tracker-phase1`; see `06-change-log.md`). Phases 2 to 4 are a roadmap for review: nothing in them is approved until the owner says so, and each starts from the latest `main` in its own draft pull request. Where this plan and the code differ, the code and the Map win. The text below is the owner's, unchanged.

# Enginious OS | Project Tracker and lighter everyday screens

**Development roadmap for Claude Code · 15 December 2026**  
**First delivery** — a lighter project workspace with a working activation tracker. Implement only Phase 1 in the first draft PR. The later phases are a roadmap for review.

## What staff should be able to do

A project manager opens a project, spots the activation that needs attention, sees who owes the next item and opens that exact requirement. A designer finds their own assignment and submits a revision once. Warehouse staff update one reservation. The manager sees both updates without copying either. A client sees only the last deliberately published update for their audience.

**Working rule** — one project, one set of records, several views. Keep the familiar speed of a spreadsheet. Use the current Project Plan, its line IDs and its release flow as the starting point. Keep the full editor accessible. Never make staff reconcile Tracker, Work, Inventory and an Excel copy.

## Findings that shape the work

| What I checked | What matters for the design |
|---|---|
| Live Mumbai project, Work | Setup and an equipment draft were visible alongside an all-clear message about a narrower check. Tasks came after several summaries. Put actual work first and label each count by its scope. |
| Live Project Plan, Breakdown | Four activation rows were present, yet the page asked for the first one. The code treats zero requirement lines as an empty plan. Distinguish no activations, rows needing breakdown, and work awaiting release. |
| Live Deliverables | Six zero filters appear before the first output. Keep a compact empty state and a route to define the first output. |
| Live UAE Operations | The same installation appeared as past and unconfirmed and the project as On track. Show the uncertainty beside the health label. Confirm with the PM before qualifying the installation as late. |
| Live Europe Operations | Multiple empty sections and zero summaries competed with the company selector. Collapse empty reporting areas while preserving missing-data and failed-read warnings. |
| Map and source | Plan already knows activations, zones, owners, dates, a reference image, stock and task links, milestones, dependencies, corrections, change proposals and Excel exchange. Client timeline already uses deliberate selection, preview and issued versions. Extend these flows. |

The review was read-only on a desktop administrator account. The live build SHA was not independently established. The GitHub baseline was main at ca41a15df5db986c7c764c63ff30c5ae29b435be. Check the latest main and active PRs before changing anything. Treat older “draft” comments in the Map as historical until verified.

## The RTA workbook translated into the application

| Existing sheet | Where the information belongs | Everyday interaction |
|---|---|---|
| Entity Screens | Activation → Hardware and screen specifications | See a render, quantity, size, orientation, aspect ratio and canvas. Link the content produced for that specific screen. |
| BC | Activation → Requirements, inputs and decisions | Record what is needed, where it will be used, required format, who supplies it, deadline and latest decision. Keep dated meeting notes without adding new columns for each meeting. |
| Sheet1 | Schedule based on existing milestones and linked work | First submission, mock-up, move-in, installation and final handover. Dates should lead back to their source. |
| Content Tracker | Activation → Content and reviews | One deliverable with separate English and Arabic states, owner, deadline and revision history. Allow single-language work. |

**Important distinction** — a Sales technology can be a component of one activation. Two screens and one robot may form a single experience. Let the PM confirm grouping, preserve the accepted scope and original IDs, and keep standalone items valid. Do not automatically merge or multiply equipment quantities.

### Proposed working view

**Tracker · Work · Timeline · Equipment · Files** plus existing role-based destinations. Keep Team easy to reach from the project header. Keep budget, chat and client actions scoped exactly as today. A direct link to a task, review, equipment request or calendar must still land there.

Use the following as fictional acceptance examples drawn from the workbook structure. They are not current project statuses.

| Activation | Hardware | Content | Other work | Next action | Owner / due |
|---|---|---|---|---|---|
| Smart Licensing | Two displays reserved | EN ready, AR in review | App testing | Review Arabic Eye Test video | Reviewer · today |
| Dubai Mobility Labs | Tablet pending | Scenario approved | Models 3/4 | Confirm fourth model | Fabrication lead · tomorrow |
| AI Platforms | Display ready | Video missing | UI changes open | Obtain client video | PM · overdue |

Show one row per activation grouped by zone if used. Expand the relevant cell to see the items behind it. Hide unused columns for small jobs. For phones use a compact row with a thumbnail, title, next action, owner and date. Tap to open the breakdown. A phone user should never have to scroll across the spreadsheet to discover a blocker.

## Phase 1 — Shared visual improvements and the first usable tracker

**Goal** — deliver something staff can use immediately, with existing data and no SQL.

- Lighten the shared shell and common components conservatively. Smaller header, softer separators, fewer outlines and nested cards, readable secondary text, teal for actions and selection. Preserve both themes, focus rings, touch targets, clear labels and the existing theme preference. Keep the Enginious identity.
- Pilot the new layout in Projects. Put Tracker on the existing Project Plan route. Keep one expandable list and reuse the current detail forms, schedule and outputs. Make Files visible, team accessible, and occasional controls secondary. Keep the release action explicit with its existing review step.
- Show the existing hardware state, content state, other applicable work, owner, due date and most useful next action. Use existing progress counts and highlight drafts separately. Distinguish blank, unknown, unreadable, unplanned and complete. No invented percentages.
- Put one short, scoped action list ahead of Work tasks. Remove duplicate summaries and repetitive empty copy. Keep pending equipment, team setup, review, feedback and correction work reachable. Archived projects lead with history, files and completion details while outstanding returns remain visible.
- Follow the separate Phase 1 prompt for exact boundaries and tests. Validate the common UI change on representative non-project pages. Defer module-specific rewrites.

**Acceptance** — four activations with no lines show four rows needing requirements. The user can select the exact one and add a requirement with the existing workflow. A populated project reveals the next issue without opening every row. A technician can still open My Work directly. No access changes or duplicated writes.

## Phase 2 — Fast entry, bilingual content, pictures and client inputs

**Goal** — replace the daily work done in the four Excel tabs.

1. Reuse the accepted handover. Show what is already linked, what remains, and let the PM confirm any grouping once. Reuse existing ExcelJS template/import/export and Quick add. For new pasted rows, preview matches, duplicates, invalid cells and true additions before committing. Preserve orders, quantities, corrections and released-item protection. Do not promise to import arbitrary merged cells, colours and pictures from a client workbook.
2. Enable inline updates for allowed draft fields. Support keyboard navigation, paste, visible save state, retry with edits retained and conflict handling using existing versions. No autosave for release, approval, deleting, dispatch or publishing. Duplicate templates should copy structure only, never approvals, stock holds or confidential attachments.
3. Keep existing Hardware, Content, Apps, Engineering & integration and Site work. Map fabrication to the right existing work or introduce a narrowly scoped subtype if needed. Preserve legacy sections. Support supply from stock, purchase, rental or client with different next actions.
4. Build on the existing sequence and output review flow. Allow moodboard, storyboard, review, first draft, revisions, final file and device test as applicable. Distinguish received, produced, submitted, approved and verified. An Arabic revision reopens that version only. Retain accepted English. An unused language is explicitly not applicable.
5. Create a structured request for a client, agency or internal input. Record required item, destination screen or component, format, responsible organisation, internal follow-up owner, deadline, received version and outstanding question. Update one row through receipt and decision. Attach dated feedback and the resulting assignment. Avoid burying requests in comments.
6. Reuse private project files and the activation image link. Allow choosing an existing file or uploading directly at the relevant row. Add references, output versions, workshop photos and installation evidence. One stored object can have multiple authorised links. Provide in-app image and PDF previews, thumbnail loading on demand, and a clear fallback for other types. Respect private and restricted visibility for names, previews, links and downloads. Preserve the existing limits unless independently approved.
7. Before proposing new tables, document which fields genuinely lack storage. Reuse the current signed-upload pattern where suitable and enforce authorisation at upload, association and read. Never expose service credentials or persist signed URLs as permanent references.

**Acceptance** — a PM can record one activation with two screens, three bilingual videos, a missing agency asset and a fabrication photo. Filtering for Arabic work, client inputs or hardware shows the same records. Reopening, retrying or exporting creates no extra work or file copies.

## Phase 3 — Connected operations, trustworthy warnings and wider UI rollout

**Goal** — the right action reaches the right person without a second update.

| Area | Behaviour to preserve or add |
|---|---|
| Sales and handover | Keep the accepted scope and correction history. Resolve overlaps between handover equipment imports and tracker release before proposing another item. |
| Tasks and My Work | Current assignee, deadline, dependencies, deliverable versions and review outcomes feed the tracker. Opening an alert goes to the right task, item or decision. |
| Inventory | Release creates the appropriate draft equipment request lines. The warehouse receives work only after explicit submission. Use actual reserved, dispatched, missing and returned quantities. Track a shortfall separately from a draft. Completion never implies a return. |
| Operations and calendars | Show site readiness, confirmed bookings, dependencies and conflicts with their original source and time zone. Resolve the past-date / unconfirmed-start discrepancy consistently across Operations, My Day and project views. |
| My Day and Approvals | Decisions, due work and upcoming dates first. Group management summaries behind a single expansion. Deduplicate by underlying item and action. Preserve separate HR, recovery and Finance approval routes. |
| Finance and HR | Retain access boundaries and existing decision paths. No expense amounts, employee private information or commercial detail in ordinary tracker summaries. |
| JARVIS | Refresh guidance and examples when labels change. Live read or action capability requires a separate approved scope and the viewer’s normal permissions. |

**Suggested health rules for approval before changing business logic**

- Explicit blocker or missed critical dependency gets priority. State the reason, affected work, next responsible person and the action.
- Passed installation with no confirmation is “Confirm start”. It should not silently turn green or automatically mark a project started or delayed. A confirmed activity or recorded reschedule must supersede old header guidance.
- Missing planning data means “Needs setup”. Unreadable source means “Could not load”. Neither counts as healthy. Separate draft equipment from an actual stock shortage.
- Keep progress and risk separate. Show “4 of 6 released items finished · 2 drafts” and open the underlying items. If percentages are introduced later, publish denominator, excluded states and milestone rules before using them. A critical blocker remains visible even at high completion.
- Use existing dates and escalation thresholds first. No additional daily jobs, emails or duplicate alerts by default.

Roll out the validated layout to Sales, Operations, Inventory, People & HR, Finance, Me, Approvals and Company information in small reviewable groups. Each should have a primary action, visible current scope, actionable empty state, and optional contextual help. Preserve counts, deep links, named failures, filters, forms, required disclosures and approval reasons.

**Acceptance** — a single stock update is reflected across authorised views, a changed deadline does not create a second task, a partially dispatched order stays visible, and an archived project with returns due still reaches the right staff.

## Phase 4 — Publish a client progress page safely

**First release** — read-only, invite-only client updates. Reuse the existing client timeline selection, exact preview, issue and history patterns. A stable project link should resolve to the latest revision published for that recipient. Publishing is deliberate. The external view should not mirror live internal edits.

- PM selects the audience, activations, public titles, progress wording, dates, requests for input and files. Preview the exact client view. Keep prior issued snapshots immutable. Preserving an original PDF must not make every internal file public.
- Separate agency and end-client audiences. Deny access by default on the server. Authorise every page, file and thumbnail. Support revocation, expiry and audience-specific version history. Keep the project private until publication. Never share a Production login, Vercel bypass link, public bucket or unrestricted storage path.
- Exclude costs, margins, private notes, staff records, supplier details, raw internal blocker text, unrelated tasks and internal filenames. Use an explicit allowlist. No internal query payload behind hidden UI. Preserve previously issued client timelines.
- After read-only access is verified, offer an independently reviewed follow-up for comments, requested uploads, changes and decisions tied to a specific version. Keep external acceptance separate from internal approval and scope changes. No external action may issue stock or change budget.
- Test revoked, expired, wrong recipient and wrong project access with isolated accounts. A client should be able to see what is ready and what is awaited from them, with no internal account privileges.

## Delivery discipline for all phases

- Start each approved slice from the latest main. Keep the PR in draft until owner review. No live data changes, production writes, merges or deployments by the developer without separate explicit approval.
- Use existing components, dependencies and tests first. No per-row requests, loading every original image on page load or constant polling. Compare actual requests and rendering before promising speed improvements. Keep Supabase and Vercel costs low.
- Update the relevant OS Map, routes, role matrix, workflows, action catalogue, coverage index, change log and staff/JARVIS guidance where behaviour changes. Distinguish code review, local evidence, Preview and owner-confirmed hosted results.
- For later SQL, supply ordered, commit-pinned preflight, migration, verify and rollback files with expected results. The owner runs hosted steps. No migrations are planned for Phase 1.
- Use fictional data locally. Preview shares Production data. Keep Preview read-only. Focus on affected checks and let required CI cover full suites. No timer or repeated full runs.
- Release blockers include a permission leak, hidden required action, duplicate write, wrong project, lost history, false all-clear, inaccessible primary action or broken mobile workflow. Track purely cosmetic refinements separately.

## Repository references

Reviewed at [ca41a15](https://github.com/juzargulamali/HR-Engine/commit/ca41a15df5db986c7c764c63ff30c5ae29b435be). Start with the [OS Map](https://github.com/juzargulamali/HR-Engine/tree/ca41a15df5db986c7c764c63ff30c5ae29b435be/docs/enginious-os) and the [delivery plan components](https://github.com/juzargulamali/HR-Engine/tree/ca41a15df5db986c7c764c63ff30c5ae29b435be/apps/web/src/components/projects/delivery). Relevant source folders under apps/web/src include lib/projects/delivery-plan, lib/projects/workspace-nav.ts, lib/operations/model.ts and app/(app)/projects/[id]. The Map’s scheduling and timelines QA document records the client field restrictions.
