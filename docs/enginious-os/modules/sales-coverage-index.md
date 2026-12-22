# Sales & CRM coverage index

Status: built from the code at `main` `d4a9dc325dc669990e146ebb15eeb0cc3d2c11d4` (`../README.md` stamp row "Sales & CRM app map completed"). It lists every reachable Sales & CRM screen, tab, dialog, redirect and download, who can reach it, where its detailed reference is, and which action-catalogue entries belong to it ([`sales-action-catalogue.md`](./sales-action-catalogue.md)). **Status values:** `Documented` = a per-control reference exists and was checked against the code at the stamped commit (code read; no screen was run, nothing hosted was touched); `Documented, with named verification gap: <gap>` = documented, plus one thing that code reading cannot confirm. **Sales & CRM upgrade (2026-11-14; PR #96, merged as `0dffeba` on 2026-11-14; code read at `d016c28`): section 9 adds rows 84 to 99 and names the earlier rows whose controls changed; those rows were written from the code and are `Unverified` in a browser (local browser pass in progress).** Completion check: every reachable Sales & CRM screen has a detailed reference or a named gap (section 2). Reachability was reconciled against the route files under `apps/web/src/app/(app)/sales/**` and `apps/web/src/app/api/sales/**`, `apps/web/src/app/api/cron/crm-reminders/route.ts`, `apps/web/src/components/nav/nav-groups.ts`, `apps/web/src/app/(app)/sales/layout.tsx`, `apps/web/next.config.ts` and `apps/web/src/proxy.ts`.

Reference files (all under `docs/enginious-os/modules/`): [`sales-enquiries.md`](./sales-enquiries.md) (E), [`sales-followups.md`](./sales-followups.md) (F), [`sales-pipeline-and-stages.md`](./sales-pipeline-and-stages.md) (P), [`sales-proposals-and-zoho.md`](./sales-proposals-and-zoho.md) (Z), [`sales-close-and-handover.md`](./sales-close-and-handover.md) (H), [`sales-reports.md`](./sales-reports.md) (R), [`sales-settings.md`](./sales-settings.md) (S), plus the two earlier references [`sales-clients-and-agencies.md`](./sales-clients-and-agencies.md) (C: accounts, import and export, outreach) and [`sales-estimates-and-quotations.md`](./sales-estimates-and-quotations.md) (Q). Flows across modules: [`../04-flows-sales-to-warehouse-and-others.md`](../04-flows-sales-to-warehouse-and-others.md).

Who can reach: "Sales grant" = any active `crm_company_grants` row (`sales/layout.tsx`; no grant shows the access notice; unreadable grants show "Sales & CRM could not load"). "Owner or founder" = the enquiry's owner or a Sales founder of that company. Capabilities are `packages/domain/src/permissions/crm.ts`.

## 1. Menu and shell

| # | Screen / trigger | URL or trigger | Who can reach it | Reference | Catalogue | Status |
|---|---|---|---|---|---|---|
| 1 | Sales shell: access notice, load-failure notice, tab strip on small screens | every `/sales/*` page (`sales/layout.tsx`) | Signed-in people; data only with a Sales grant | [E section 1](./sales-enquiries.md#1-who-sees-what) | none | Documented |
| 2 | Sidebar entries Follow-ups, Enquiries, Clients & Agencies, Outreach, Events & Exhibitions, Reports; Manage: Settings; secondary (search only): New enquiry, Clients & contacts, Proposals & quotes, Pipeline board | `nav-groups.ts` | Sales grant; Settings: `manage_settings` or founder | [Settings S section 1](./sales-settings.md#1-reaching-the-screen-and-who-may-change-what); this index | none | Documented |
| 3 | Phone bottom bar "Sales" (to Follow-ups) | `shell-chrome.tsx` | Sales grant | [F section 1](./sales-followups.md#1-route-and-who-sees-what) | none | Documented |
| 4 | Landing: `/sales` redirects to `/sales/follow-ups` | `/sales` | Sales grant | section 3 below; [F section 1](./sales-followups.md#1-route-and-who-sees-what) | none | Documented |

## 2. Screens, dialogs and downloads

### 2.1 Follow-ups

| # | Screen / trigger | URL or trigger | Who can reach it | Reference | Catalogue | Status |
|---|---|---|---|---|---|---|
| 5 | Follow-ups page (To do: Overdue, Today, Upcoming; Mine / Everyone; since the 2026-11-14 branch also the summary cards, the company bar and the focused row, row 85) | `/sales/follow-ups` | Sales grant | [F section 2](./sales-followups.md#2-page-controls) | read-only | Documented |
| 6 | Recently completed view | `?view=done` | Sales grant | [F section 2](./sales-followups.md#2-page-controls) | read-only | Documented |
| 7 | Reminders card, Dismiss, Mark all read (one reminder per follow-up and Dismiss marks every row behind it: 2026-11-14 branch, [F section 7](./sales-followups.md)) | on `/sales/follow-ups` | Own reminders | [F sections 2, 5 and 7](./sales-followups.md#5-reminders-who-creates-them-and-what-leaves-the-system) | `sales.reminder.mark_read` | Documented |
| 8 | Handover card (Won, not submitted; PM question; Handover accepted, with a per-person **Dismiss** since 2026-11-12, PR #86, merged as `5b75ade`) | on `/sales/follow-ups` | Sales grant (rows per `lib/crm/handover-attention.ts`); Dismiss: the person whose notice it is (Sales owner or preparer) | [F sections 2 and 2.1](./sales-followups.md#2-page-controls), [H section 2](./sales-close-and-handover.md#2-handover-page-salesopportunitiesidhandover-handoverpagetsx) | `sales.handover_notice.dismiss`; the rest read-only | Documented (Dismiss written from the code at `16d6f42`; not seen signed in) |
| 9 | Needs attention card | on `/sales/follow-ups` | Sales grant | [F section 2](./sales-followups.md#2-page-controls) | read-only | Documented |
| 10 | Complete follow-up dialog | follow-up row, side panel, enquiry page | Assignee, enquiry owner or founder (account follow-up: assignee, creator or founder) | [F section 3](./sales-followups.md#3-rules-and-failures-of-each-action) | `sales.followup.complete` | Documented |
| 11 | Reschedule dialog; Cancel follow-up dialog (2026-11-14 branch: Reschedule is a visible button beside Complete with Tomorrow / In 2 days / Next week and the resulting date; Cancel stays in More and is switched off, with the reason, for the only open follow-up of an active enquiry; before, Reschedule was under More and Cancel was not offered then) | row buttons and "More" menu | same | [F section 3](./sales-followups.md#3-rules-and-failures-of-each-action) | `sales.followup.reschedule`, `sales.followup.cancel` | Documented |
| 12 | Add follow-up dialog (on an enquiry) | enquiry page Overview, "No next action" warning, panel "Schedule next action" | Sales grant (assigning to others needs owner or `assign_owner`) | [F section 3](./sales-followups.md#3-rules-and-failures-of-each-action) | `sales.followup.create` | Documented |
| 13 | Add follow-up on an account with no enquiry; Reassign follow-up | account page | Sales grant; reassign per rule | [C sections 2.2 and 9.3](./sales-clients-and-agencies.md#22-account-page-appswebsrcappappsalesaccountsidpagetsx) | `sales.followup.create_on_account`, `sales.followup.reassign` | Documented |

### 2.2 Enquiries: list, create, page, panel

| # | Screen / trigger | URL or trigger | Who can reach it | Reference | Catalogue | Status |
|---|---|---|---|---|---|---|
| 14 | Enquiry list (table, filters, sort, columns) | `/sales/opportunities` | Sales grant | [E section 2](./sales-enquiries.md#2-enquiry-list-salesopportunities-appswebsrcappappsalesopportunitiespagetsx) | read-only | Documented |
| 15 | Board view | `/sales/opportunities?view=board` (also the target of `/sales/pipeline`) | Sales grant; moves by owner or founder | [P section 2.2](./sales-pipeline-and-stages.md#22-board-salesopportunitiesviewboard-enquiry-boardtsx-componentsworkspaceboardtsx) | `sales.enquiry.move_stage`, `.hold`, `.resume`, `.mark_won`, `.mark_lost` | Documented |
| 16 | Quick add dialog ("Add enquiry"; also opened by `?add=1`) | button on Follow-ups and Enquiries; `/sales/opportunities?add=1` (`components/workspace/quick-add.tsx`) | Sales grant with a company | [E section 3.1](./sales-enquiries.md#31-quick-add-dialog-componentssalesquick-add-enquiry-formtsx) | `sales.enquiry.create` | Documented |
| 17 | New enquiry page | `/sales/new` (also `?company=&org=&outreach=` from Outreach) | Sales grant with a company | [E section 3.2](./sales-enquiries.md#32-full-page-salesnew-appswebsrcappappsalesnewpagetsx-new-enquiry-formtsx) | `sales.enquiry.create`, `sales.organisation.create_simple`, `sales.contact.create` | Documented |
| 18 | Enquiry page header and notices | `/sales/opportunities/[id]` | Sales grant for the enquiry's company (else 404) | [E section 4](./sales-enquiries.md#4-enquiry-page-salesopportunitiesid-pagetsx) | read-only | Documented |
| 19 | Tab Overview (brief, who is involved, follow-ups, where it stands, key facts) | `?tab=overview` | same | [E section 4](./sales-enquiries.md#4-enquiry-page-salesopportunitiesid-pagetsx) | read-only | Documented |
| 20 | Tab Scope & dates | `?tab=scope` | same | [E sections 4 and 4.1](./sales-enquiries.md#41-edit-details-dialog-edit-detailstsx-updateopportunity---crm_update_opportunity) | read-only | Documented |
| 21 | Tab Activity & history (log an activity, closure history, timeline) | `?tab=activity` | same | [E section 4.3](./sales-enquiries.md#43-activity-and-timeline-add-activity-formtsx-activity-paneltsx-helpersts) | `sales.enquiry.add_activity` | Documented |
| 22 | Tab Proposals & files | `?tab=proposals` | same | [Z section 1](./sales-proposals-and-zoho.md#1-proposal-versions-enquiry-page--proposals--files-proposals-paneltsx-proposal-formstsx), [E section 4.4](./sales-enquiries.md#44-files-and-links-proposals--files-tab-files-paneltsx-file-formstsx-libactionscrmfilests) | files: `sales.enquiry.add_link`, `.upload_file`, `.remove_file`; proposals: `sales.proposal.*` (see the proposal rows below) | Documented |
| 23 | Tab Estimates | `?tab=quotations` | same | [Q section 2.1](./sales-estimates-and-quotations.md#21-enquiry-page-tab-estimates-appswebsrcappappsalesopportunitiesidquotations-paneltsx) | `sales.estimate.create` | Documented |
| 24 | Tab Commercial (availability, approval, Zoho references) | `?tab=commercial` | same | [Z section 2](./sales-proposals-and-zoho.md#2-commercial-tab-commercial-paneltsx-commercial-formstsx-quick-actionstsx) | `sales.availability.*`, `sales.approval.*`, `sales.zoho.save_references` (see the commercial rows below) | Documented |
| 25 | Edit details / Edit value dialog | header button, Scope tab, panel More menu | Owner or founder (full); founder only for value on Won; none on Lost | [E section 4.1](./sales-enquiries.md#41-edit-details-dialog-edit-detailstsx-updateopportunity---crm_update_opportunity) | `sales.enquiry.edit_details` | Documented |
| 26 | Assign owner dialog | header button, panel More menu | `assign_owner` (founder implies) | [E section 4.5](./sales-enquiries.md#45-assign-owner-assign-ownertsx) | `sales.enquiry.assign_owner` | Documented |
| 27 | Contacts: Add a contact (pick or create), Change role, Edit contact details, Remove from this opportunity | Overview tab | Owner or founder (edit record: creator, founder or owner of a not-lost enquiry it is on) | [E section 4.2](./sales-enquiries.md#42-contacts-overview-tab-contacts-paneltsx-contact-formstsx-contact-helpersts) | `sales.enquiry.contact_link`, `.contact_create_and_link`, `.contact_unlink`, `sales.contact.update_shared` | Documented |
| 28 | Files: Add link, Upload file, Open, Remove | Proposals & files tab | Sales grant (remove: uploader, owner or founder) | [E section 4.4](./sales-enquiries.md#44-files-and-links-proposals--files-tab-files-paneltsx-file-formstsx-libactionscrmfilests) | `sales.enquiry.add_link`, `.upload_file`, `.remove_file`; open: read-only | Documented |
| 29 | Enquiry side panel | `?open=<id>` on `/sales/opportunities` and `/sales/follow-ups` | Sales grant | [E section 5](./sales-enquiries.md#5-side-panel-openid-on-follow-ups-and-enquiries-appswebsrcappappsales_panel) | as the actions it hosts | Documented |
| 30 | Warehouse stock check card in the side panel | in the panel | Per Inventory rules | [E section 5](./sales-enquiries.md#5-side-panel-openid-on-follow-ups-and-enquiries-appswebsrcappappsales_panel); [04 section 1.1 row 4](../04-flows-sales-to-warehouse-and-others.md) | none (Inventory's) | Documented, with named verification gap: the card and its ask and record actions belong to Inventory (no per-control reference yet); not traced here |

### 2.3 Stages, proposals, commercial controls

| # | Screen / trigger | URL or trigger | Who can reach it | Reference | Catalogue | Status |
|---|---|---|---|---|---|---|
| 31 | Move stage dialog and the two gates | header button, panel menu, board | Owner or founder | [P sections 3.1 and 3.2](./sales-pipeline-and-stages.md#31-move-stage-dialog-stage-actionstsx-movestagedialog-side-panel-move-to-another-stage) | `sales.enquiry.move_stage` | Documented |
| 32 | Put on hold dialog; Resume dialog | header, panel, board | Owner or founder | [P sections 3.3 and 3.4](./sales-pipeline-and-stages.md#33-put-on-hold-holddialog) | `sales.enquiry.hold`, `sales.enquiry.resume` | Documented |
| 33 | Proposal versions list; Add version | Proposals & files tab | Read: Sales grant; add: owner or founder, open enquiry | [Z section 1](./sales-proposals-and-zoho.md#1-proposal-versions-enquiry-page--proposals--files-proposals-paneltsx-proposal-formstsx) | `sales.proposal.add_version` | Documented |
| 34 | Record as sent / accepted / Mark superseded dialogs (estimates have no Record as sent; database guard) | proposal row buttons | Owner or founder | [Z sections 1 and 1.2](./sales-proposals-and-zoho.md#12-estimates-in-the-proposal-list-and-the-database-guard) | `sales.proposal.record_sent`, `.record_accepted`, `.supersede` | Documented |
| 35 | Proposals list across enquiries | `/sales/proposals` | Sales grant (secondary menu entry) | [Z section 1.1](./sales-proposals-and-zoho.md#11-the-cross-page-list-salesproposals-appswebsrcappappsalesproposalspagetsx) | open file: read-only | Documented |
| 36 | Equipment availability: Request check, Record the check | Commercial tab | Request: owner or founder; record: `confirm_availability` | [Z section 2.1](./sales-proposals-and-zoho.md#21-equipment-availability) | `sales.availability.request`, `sales.availability.record_result` | Documented |
| 37 | Commercial approval: Request, Decide | Commercial tab | Request: owner or founder; decide: Sales founder; policy must be Required | [Z section 2.2](./sales-proposals-and-zoho.md#22-commercial-approval) | `sales.approval.request`, `sales.approval.decide` | Documented |
| 38 | Zoho Books references form (manual references; Quote sent gate) | Commercial tab | Owner or founder; read-only to others | [Z section 2.3](./sales-proposals-and-zoho.md#23-zoho-books-references-zohosection-zohoform) | `sales.zoho.save_references` | Documented, with named verification gap: the Zoho Books side (whether the quote or invoice exists) is hosted and outside the app, not verifiable here |

### 2.4 Close, reopen, handover

| # | Screen / trigger | URL or trigger | Who can reach it | Reference | Catalogue | Status |
|---|---|---|---|---|---|---|
| 39 | Close page (Won or Lost) | `/sales/opportunities/[id]/close?outcome=won|lost` | Page: Sales grant; form: owner or founder | [H section 1](./sales-close-and-handover.md#1-close-dialogs-and-the-close-page) | `sales.enquiry.mark_won`, `sales.enquiry.mark_lost` | Documented |
| 40 | Close dialog (panel, board) | More menu, board drop into Won or Lost | Owner or founder | [H section 1](./sales-close-and-handover.md#1-close-dialogs-and-the-close-page) | same | Documented |
| 41 | Reopen dialog | header, panel More menu | `reopen_closed` (founder implies) | [P section 3.5](./sales-pipeline-and-stages.md#35-reopen-a-won-or-lost-enquiry-reopen-dialogtsx) | `sales.enquiry.reopen` | Documented |
| 42 | Handover page and package summary | `/sales/opportunities/[id]/handover` | Sales grant opens it; changes by owner or founder | [H section 2](./sales-close-and-handover.md#2-handover-page-salesopportunitiesidhandover-handoverpagetsx) | read-only | Documented |
| 43 | Project handover brief: Save, Save and submit, Save draft, Withdraw | handover page | Owner or founder (submit: preparer, owner or founder; withdraw: Sales or Projects founder) | [H section 2.2](./sales-close-and-handover.md#22-project-handover-panel-project-handovertsx-project-handover-formstsx) | `sales.handover.save_draft`, `.save_and_submit`, `.withdraw` | Documented, with named verification gap: assigning the Project Manager, asking a question and accepting (which creates the project) are Projects screens, mapped only in `04` section 1.2 (no per-control Projects reference yet) |
| 44 | Sales-side handover form (only when Projects & Tasks is not installed) | handover page fallback | Owner or founder | [H section 2.1](./sales-close-and-handover.md#21-two-handover-records-current-and-legacy) | `sales.handover.update_legacy` | Documented |
| 45 | Won handover prompt | under Won on the enquiry page and panel | Sales grant | [H section 2](./sales-close-and-handover.md#2-handover-page-salesopportunitiesidhandover-handoverpagetsx) | read-only | Documented |

### 2.5 Estimates (documented earlier; verified against current main for routes and who can reach them)

| # | Screen / trigger | URL or trigger | Who can reach it | Reference | Catalogue | Status |
|---|---|---|---|---|---|---|
| 46 | Estimate builder, three steps (Details, BOQ, Preview & finalise) | `/sales/opportunities/[id]/quotations/[proposalId]` | Sales grant reads; edit: owner or founder, unfinalised, open enquiry | [Q section 2.2](./sales-estimates-and-quotations.md#22-estimate-page-three-steps-quotationsproposalidpagetsx-editortsx-libcrmquotationsbuilder-statets) | `sales.estimate.create`, `.save_draft`, `.save_section`, `.delete_section`, `.delete_line`, `.set_line_image`, `.reorder`, `.request_approval`, `.decide_approval`, `.finalise`, `.create_revision` | Documented, with named verification gap: photo upload and storage-backed export were not re-verified for the estimates-only and branding changes (per the README stamp rows); hosted behaviour not verified |
| 47 | Download PDF | `GET /api/sales/quotations/[proposalId]/pdf` | Sales grant for that company; draft marked DRAFT; issued from the frozen snapshot | [Q Export](./sales-estimates-and-quotations.md#export-pdf-and-excel) | read-only export | Documented |
| 48 | Download Excel | `GET /api/sales/quotations/[proposalId]/xlsx` | same | [Q Export](./sales-estimates-and-quotations.md#export-pdf-and-excel) | read-only export | Documented |

### 2.6 Accounts, import and export, outreach (documented earlier)

| # | Screen / trigger | URL or trigger | Who can reach it | Reference | Catalogue | Status |
|---|---|---|---|---|---|---|
| 49 | Clients & Agencies directory (search, role, country, owner, lead source, exhibition, relationship chips, sort) | `/sales/accounts` | Sales grant | [C section 2.1](./sales-clients-and-agencies.md#21-directory-appswebsrcappappsalesaccountspagetsx) | read-only | Documented |
| 50 | Account page (summary, contacts, enquiries, quotes, follow-ups, activity) | `/sales/accounts/[id]` | Sales grant | [C section 2.2](./sales-clients-and-agencies.md#22-account-page-appswebsrcappappsalesaccountsidpagetsx) | read-only | Documented |
| 51 | Add account; Edit profile; Assign / Change account owner; Add and edit contact | dialogs on directory and account page | Sales grant; owner choice `assign_owner`; edit per `crm_can_edit_organisation` | [C sections 2.1, 2.2 and 5](./sales-clients-and-agencies.md#22-account-page-appswebsrcappappsalesaccountsidpagetsx) | `sales.account.create`, `sales.account.save_profile`, `sales.account.assign_owner`, `sales.contact.create`, `sales.contact.update_shared` | Documented |
| 52 | Guided Excel import (Upload, Preview, Confirm, Result) | `/sales/accounts/import` | Sales grant for the company | [C sections 8.1 and 9.1](./sales-clients-and-agencies.md#81-control-reference) | `sales.import.apply` | Documented |
| 53 | Import preview and confirm endpoint | `POST /api/sales/accounts/import` | Sales grant for the company | [C section 8.1](./sales-clients-and-agencies.md#81-control-reference) | preview: read-only; confirm: `sales.import.apply` | Documented |
| 54 | Import template download | `GET /api/sales/accounts/import/template` | Sales grant | [C section 8.1](./sales-clients-and-agencies.md#81-control-reference) | read-only export | Documented |
| 55 | Export filtered results / Export all accounts | `GET /api/sales/accounts/export?scope=filtered|all` | Sales grant for the company | [C section 8.1](./sales-clients-and-agencies.md#81-control-reference) | read-only export | Documented |
| 56 | Outreach worklist: My outreach, All outreach | `/sales/outreach` | Sales grant (All: `assign_owner` or founder) | [C section 10.1](./sales-clients-and-agencies.md#101-control-reference) | read-only | Documented |
| 57 | Outreach section on the account page: Log activity, Next action, Status, Create enquiry, Link an enquiry | `/sales/accounts/[id]#outreach` | Assignee or lead | [C section 10.1](./sales-clients-and-agencies.md#101-control-reference) | `sales.outreach.log_activity`, `.set_next_action`, `.set_status`, `.link_inquiry` | Documented |
| 58 | Bulk selection and Assign outreach dialog | directory (checkboxes and bar) | `assign_owner` or founder | [C sections 4.2 and 10.1](./sales-clients-and-agencies.md#101-control-reference) | `sales.outreach.assign` | Documented |

### 2.7 Reports, settings, company

| # | Screen / trigger | URL or trigger | Who can reach it | Reference | Catalogue | Status |
|---|---|---|---|---|---|---|
| 59 | Sales reports (pipeline by stage and owner, follow-ups, timeliness, won and lost, lost reasons, source, won value, invoice and payment references) with period and company filters | `/sales/reports` | Sales grant | [R sections 2 and 3](./sales-reports.md#3-report-cards-definitions-and-sources) | read-only | Documented |
| 60 | Sales settings, company settings form | `/sales/settings` | Reach: anyone with a grant by address (menu: `manage_settings` or founder); change: `manage_settings` (policy: `manage_approval_rules`) | [S section 2](./sales-settings.md#2-company-settings-form-savecrmsettings---crm_upsert_settings) | `sales.settings.save_company` | Documented |
| 61 | VAT choices (Add VAT choice) | `/sales/settings`, Estimates card | `manage_settings` or founder | [S section 3](./sales-settings.md#3-estimates-card-vat-choices-quotation-defaultstsx-savevatchoice---crm_save_vat_choice) | `sales.settings.save_vat_choice` | Documented |
| 62 | Estimate issuer details and logo (Admin, Companies) | `/admin/companies` | System Administrator | [Q sections 2.4](./sales-estimates-and-quotations.md#24-admin-companies-appswebsrcappappadmincompanies) | `sales.company.save_issuer_details`, `sales.company.upload_logo` | Documented, with named verification gap: the Admin Companies screen itself has no per-control reference (Admin module not written); only the two estimate-related controls are documented |

## 3. Older and redirecting routes (current behaviour, verified in code)

| # | Old route | Current behaviour | Evidence |
|---|---|---|---|
| 63 | `/sales` | Redirects to `/sales/follow-ups` (a bookmark still works) | `apps/web/src/app/(app)/sales/page.tsx` (`redirect`) |
| 64 | `/sales/pipeline` | Redirects to `/sales/opportunities?view=board`, keeping a `company` id only if it is a valid UUID | `sales/pipeline/page.tsx` |
| 65 | `/sales/clients` ("Clients & contacts") | **Still a working page, not redirected or retired.** Lists organisations (agency, end client, direct client) with search and a Type filter (2026-11-14 branch: a complete read, 50 a page with a sentence and a pager, and a **Go to an organisation** picker, row 94; before, the first 100 were shown), their contacts, and "Contacts without an organisation"; dialogs Add organisation and Add contact (`sales.organisation.create_simple`, `sales.contact.create`). Not in the menu (secondary: found by search; also from Enquiries "Shared lists"). It is superseded in the menu by Clients & Agencies (`/sales/accounts`) but is untouched and used by the existing browser flow `os-shell-checks/sales-actions.mjs`. It shows organisations of every company (shared reference data) | `sales/clients/page.tsx`, `clients/entity-dialogs.tsx`, `nav-groups.ts` (`secondary: true`); no entry for it in `next.config.ts` redirects |
| 66 | `/sales/contacts` | **Does not exist.** There is no route, redirect or rewrite for it anywhere in the repository (search for the string finds nothing). A signed-in person gets the app's not-found page (`(app)/not-found.tsx`); a signed-out person is sent to the login page first (`proxy.ts`). Contacts are reached on the enquiry page, the account page, and the contact list inside `/sales/clients` | file list under `sales/`, `next.config.ts`, repo-wide search |
| 67 | `/sales/access` | Temporary (non-permanent) redirect to `/people-access` | `apps/web/next.config.ts` `redirects()` |
| 68 | `/sales/opportunities?mine=1` | Still accepted: treated as Owner = Mine | `EnquiriesPage` (`ownerRaw`) |
| 69 | `/sales/follow-ups?view=today` (and, on the 2026-11-14 branch, `?view=overdue`, `?view=upcoming` and `&focus=<id>`: row 85) | The link target used by My Day ("N due today"). **Fixed 2026-11-08**: the page now honours it and shows the Today group only, with "Show all to-do" (it used to ignore the value and show To do) | `follow-ups/page.tsx` (`todayOnly`), `follow-ups/page.test.tsx`, `components/my-day/sales-pipeline.test.tsx`, `os-shell-checks/sales-crm-readiness-flow.mjs` |

The Sales overview that `/sales` used to show is gone; its parts live on Follow-ups, the Enquiries board and Reports (comment in `sales/page.tsx`).

## 4. Scheduled and non-screen routes

| # | Route | What it does | Who / how | Reference | Catalogue | Status |
|---|---|---|---|---|---|---|
| 70 | `GET /api/cron/crm-reminders` | Daily reminder sweep and upload clean-up (internal; may send owner e-mails to staff only when switched on) | Bearer `CRON_SECRET` (`lib/cron/auth.ts`); the only cron path the sign-in proxy lets through (`proxy.ts`); Vercel schedule `0 4 * * *` (`vercel.json`) | [F section 5](./sales-followups.md#5-reminders-who-creates-them-and-what-leaves-the-system) | internal list | Documented, with named verification gap: whether the schedule is active and the e-mail switch is on in hosted environments is owner-controlled and `Unverified` |

## 5. Summary and completion check

**108 rows** are the reachable surface on `main` since PR #99 merged as `b1d1cdd` (recounted 2026-11-15: 102 before it, plus the 6 rows of section 11, rows 103 to 108). Before PR #99: **102 rows** (recounted 2026-11-15: 99 until the estimate revision and Estimate sent change, plus its 3 rows in section 10, rows 100 to 102). Before that: **99 rows** (recounted 2026-11-14: 83 until the Sales & CRM upgrade, plus its 16 rows in section 9, rows 84 to 99): the **70 baseline rows** of sections 1 to 4, namely menu and shell (4), follow-ups (9), enquiries (17), stages, proposals and commercial controls (8), close, reopen and handover (7), estimates (3), accounts, import, export and outreach (10), reports, settings and company (4), older and redirecting routes (7) and the scheduled route (1), plus the **6 rows added by PR #72** in section 7 (Events & Exhibitions, calendar import, the shared outreach priority and the enquiry's event link: rows 71 to 76) and the **3 rows added on 2026-11-11** (the events calendar, the event and edition form, and the Estimate sent stage with Record estimate as sent: rows 77, 78 and 79) the **2 rows of the Sales employee launch** (rows 80 and 81) and the **2 rows of Projects & Tasks Phase 2B** in section 8 (rows 82 and 83: the enquiry's Operations planning panel and the Delivery projects card on the event page; merged as PR #86, merge `5b75ade`). Of the 99, **92 are `Documented`** (15 of them in section 9, from the code only, not seen in a browser) and **7 are `Documented, with named verification gap`**: rows 30 (Inventory's stock-check card), 38 (the Zoho Books side), 43 (Projects-side handover steps), 46 (estimate photo upload and storage-backed export not re-verified), 62 (Admin Companies screen beyond the two estimate controls), 70 (hosted cron schedule and e-mail switch) and 91 (the storage side of the proposal document upload, added 2026-11-14). **Every reachable Sales & CRM screen has a detailed reference or a named gap; none is undocumented.** The Dismiss control added on 2026-11-12 is part of row 8 (the Handover card), so the count stayed 83 until the 2026-11-14 branch (now 99). Row counts and gaps are repeated in `../README.md`, `../06-change-log.md` and the pass report.

**Not Sales screens and not covered here**: People & Access grants (`../03-roles-access-and-approvals.md`), the Projects pages reached after acceptance, Inventory pages, My Day.

## 6. Gaps fixed since the baseline (2026-11-08, PR #68, merged as `ca3e4483ce4745e359ddb3377b52748175f3881f`; migration applied on hosted V2 per the owner, owner-run verification 2026-11-09; Vercel Production not verified by Claude)

The six named verification gaps (rows 30, 38, 43, 46, 62 and 70, see the count in section 5) are **unchanged**: row 38's gap is the Zoho Books side, which is still outside the app and unverifiable here. These reported code observations are fixed, each with a test, and recorded in `../06-change-log.md`:

| Row | What was wrong | Now |
|---|---|---|
| 18, 39, 42 (enquiry, close, handover pages) | A failed detail read landed on the generic error page | "Could not load this enquiry" with Try again, distinct from not found, no access and an empty result; no dependent action is offered; per-section "Could not load" ([E section 4](./sales-enquiries.md), [H sections 1 and 2](./sales-close-and-handover.md)) |
| 38 (Zoho references) | The save overwrote every field | Field-level merge, intentional clear, row lock, stale-field refusal, Lost read-only, and owner decision B (the quote reference cannot be cleared from Quote sent; the new app has no write fallback) (migration `20261222000100`, [Z section 2.3](./sales-proposals-and-zoho.md)) |
| 34 (Mark superseded) | The database accepted any starting status | Only draft or sent (same migration) |
| 39 (Won date) | The no-future-date rule was only in the form | `crm_mark_won` refuses a date after the Dubai day (same migration) |
| 59 (Reports) | Stored source ids shown; a failed closures read ignored; failed reads looked like zeros | Readable names; per-card "Could not load" and an "incomplete" notice ([R sections 3, 4 and 6](./sales-reports.md)) |
| 65 (`/sales/clients`) | The loose-contacts read error was ignored | "Could not load the contacts without an organisation"; the route and the successful page are unchanged (still no redirect) |
| 69 (`?view=today`) | The page ignored the value My Day links to | The Today view ([F section 2](./sales-followups.md)) |
| 60 (Settings) | The reference-code hint omitted `OPP-` | Hint names the prefix; the generator is unchanged ([S section 6](./sales-settings.md)) |

## 7. Events & Exhibitions and the shared outreach priority (PR #72, merged as `0d598a9574ad5464573325f2b8200c151083b7e9`; migration `20261224000100` applied on hosted V2 per the owner, 13 of 13 checks; Vercel Production not verified by Claude)

Added by PR #72 after the baseline. Rows continue the numbering of sections 1 to 4 (the scheduled route is row 70). Status as in the header: `Documented` = the reference was written from the code with PR #72; it was not re-read against the code in the 2026-11-10 status reconciliation.

| # | Screen / control | Route | Who | Reference | Status |
|---|---|---|---|---|---|
| 71 | Events list (filters, figures, Add event with its first edition, Add edition) | `/sales/events` | Sales grant | [X section 3.1](./sales-events-and-exhibitions.md) | Documented |
| 72 | Event page (editions, exhibitors compared, agencies to contact, linked enquiries) | `/sales/events/[id]` | Sales grant | [X section 3.2](./sales-events-and-exhibitions.md) | Documented |
| 73 | Record an observation (phone-first dialog) | event page | Sales grant | [X section 3.3](./sales-events-and-exhibitions.md) | Documented |
| 74 | Outreach priority (directory column, filter, sort; account card; lead control) | `/sales/accounts`, `/sales/accounts/[id]`, event page | Sales grant | [X section 4](./sales-events-and-exhibitions.md) | Documented |
| 75 | Import events (template, preview, confirm; archive on events and editions) | `/sales/events/import`, `/sales/events`, event page | Sales grant | [X sections 3.2, 3.4](./sales-events-and-exhibitions.md) | Documented |
| 76 | Event / Exhibition field on New enquiry, Quick add and Edit details; event line on Scope & dates | `/sales/new`, quick add, enquiry page | Sales grant; link: owner or founder | [E section 3.4](./sales-enquiries.md) | Documented |
| 77 | Events calendar (List / Calendar, Previous / Today / Next, show names by day) | `/sales/events?view=calendar` | Sales grant | [X section 3.1](./sales-events-and-exhibitions.md) | Documented (added 2026-11-11; not seen signed-in) |
| 78 | Event and edition form: Add event, and Create event or edition on New enquiry and Quick add | `/sales/events`, `/sales/new`, quick add | Sales grant | [X section 3.5](./sales-events-and-exhibitions.md), [E section 3.4](./sales-enquiries.md) | Documented (added 2026-11-11; not seen signed-in) |
| 79 | **Record estimate as sent** on the Estimates tab (the Estimate sent stage this row also described was retired 2026-11-15: rows 101 and 102) | `/sales/opportunities?view=board`, enquiry page (Move stage; tab Estimates) | Sales grant reads; owner or founder acts | [P sections 1, 2.2, 3.1, 3.2](./sales-pipeline-and-stages.md), [Q section 2.1](./sales-estimates-and-quotations.md) | Documented (added 2026-11-11; not seen signed-in) |
| 80 | Enquiry guide (next action, where it stands, latest activity), timeline with All activity / Comments and notes, delivery handover card (**replaced on the 2026-11-14 branch by the one summary, row 89, and the timeline filter, row 90**) | `/sales/opportunities/[id]` | Sales grant reads; actions keep their own rules | [E sections 4.0, 4.3](./sales-enquiries.md), [H section 2.3](./sales-close-and-handover.md) | Documented (added 2026-11-11; not seen signed-in) |
| 81 | Enquiry list quick filters; search and filters applied before the row limit; event dates from the chosen edition; Create event or edition in Edit details | `/sales/opportunities`, `/sales/new`, quick add, Edit details | Sales grant | [E sections 2, 3.5, 4.1](./sales-enquiries.md) | Documented (added 2026-11-11; not seen signed-in) |

## 8. Operations planning and Delivery projects (Projects & Tasks Phase 2B; merged as PR #86, merge `5b75ade`; migration `20270102000100` not applied by Claude; on hosted it is treated as applied from the owner's report of 2026-11-12 that the signed-in Preview checks of PR #86 passed, `Unverified` by Claude)

Added on 2026-11-12. Rows continue the numbering. `Documented` = written from the code on the branch; not seen signed in. Catalogue entries: [`sales-action-catalogue.md`](./sales-action-catalogue.md) section 3.10.

| # | Screen / control | Route | Who | Reference | Status |
|---|---|---|---|---|---|
| 82 | **Operations planning** panel on the enquiry's Overview tab: **Flag for Operations planning**, **Edit planning details**, **Remove from Operations planning**, the block From Operations, **Send answer to Operations** | `/sales/opportunities/[id]` (tab Overview) | Sales grant reads; owner or founder acts | [E section 4.6](./sales-enquiries.md), [`operations.md`](./operations.md) section 7; `sales.ops.set_planning`, `sales.ops.remove`, `sales.ops.answer_question` | Documented (added 2026-11-12; not seen signed in) |
| 83 | Card **Delivery projects for <edition> (N)** on the event page | `/sales/events/[id]` | Sales grant opens the page; a project is listed only for someone who may see it in Projects | [X section 3.2](./sales-events-and-exhibitions.md), [`operations.md`](./operations.md) section 8.1 | Documented (added 2026-11-12; not seen signed in) |

## 9. Sales & CRM upgrade (2026-11-14; PR #96, merged as `0dffeba` on 2026-11-14; code read at `d016c28`)

Four facts kept apart: merged: no. Required CI: has not run on a head. Hosted database: no migration and no SQL in this change. Production: not deployed. Unit tests: the full web suite passed locally at `d016c28` (356 files, 4,006 tests; reported by the builders). `Documented` below means written from the code on the branch; **every row is `Unverified` in a browser (local browser pass in progress)**. No route was added or removed (`apps/web/src/app/(app)/sales/**/page.tsx` list unchanged in `git diff origin/main...HEAD --stat`); the new rows are controls, panels and address parameters on existing routes. Reference letters as in the header; C = clients and agencies, X = events.

### 9.1 New rows

| # | Screen / control | Route or trigger | Who | Reference | Catalogue | Status |
|---|---|---|---|---|---|---|
| 84 | **Active Sales company**: the company bar on every Sales list, form and record page (one company named; a chooser with several; "All my companies" where a page can show several; "Choose a company" when none can be assumed), remembered in the cookie `sales_company` | Follow-ups, Enquiries, `/sales/new` and Quick add, Clients & Agencies and its import, account page, Outreach, Events and event page, Reports, Settings; `?company=<id>`, `?company=all` (Enquiries), `?scope=all` (Events) | Sales grant; only the person's own companies are ever used | [E section 9.1](./sales-enquiries.md) | none (a browser preference; no record changes) | Documented |
| 85 | Follow-ups summary cards **Overdue / Today / Upcoming**, the narrowed view, and the **focused row** | `/sales/follow-ups?view=overdue|today|upcoming`, `&focus=<id>` (from a reminder or My Day) | Sales grant | [F section 7](./sales-followups.md) | read-only | Documented |
| 86 | Enquiry list: count sentence with the breakdown, filter chips, **Clear filters**, **Show all**, the **Next action** cell, the one action per row | `/sales/opportunities` | Sales grant | [E section 9.2](./sales-enquiries.md) | read-only (the row action is a link) | Documented |
| 87 | Board: check of the three gates before a move, "Not moved to <stage>." with the link to where the evidence is recorded | `/sales/opportunities?view=board` | Owner or founder moves | [P section 2.2](./sales-pipeline-and-stages.md), [E section 9.2](./sales-enquiries.md) | `sales.enquiry.move_stage` (unchanged; the check sends nothing) | Documented |
| 88 | Add enquiry forms: starting company and the "choose" state, "Saving to <company> in <CUR>", **Open the full form** carrying what was typed, `/sales/new` starting values from the address, return to the list after Quick add, the refusals of a company without access and of a second enquiry for an outreach | Quick add; `/sales/new?company&title&agency&client&edition&source&next&due&dueTime&nextKind&brief&value&currency&owner&location&contact&org&outreach&es&ee&install&note&returnTo&carry` | Sales grant with a company | [E section 9.3](./sales-enquiries.md) | `sales.enquiry.create` | Documented |
| 89 | Enquiry summary: next action, ONE main button with its reason, **Log activity**, the **More** menu, what is in the way, stage / owner / client / value, where it stands; tabs written to `?tab=`; back link honouring `from=follow-ups` | `/sales/opportunities/[id]` (`?tab=`, `?from=follow-ups`) | Sales grant reads; each action keeps its own rule | [E section 9.4](./sales-enquiries.md) | the actions it opens (`sales.followup.*`, `sales.enquiry.*`, `sales.enquiry.add_activity`) | Documented |
| 90 | Timeline filter **All / People's updates / System**, one entry per completed follow-up, **Show more** on a long entry; **Latest activity** panel on Overview | enquiry page, tabs Activity & history and Overview | Sales grant | [E section 9.5](./sales-enquiries.md) | read-only | Documented |
| 91 | **Add version N** with its document: Upload a new file / Use a file already added / No document yet, and "Retry adding version N" reusing the uploaded file | enquiry page, tab Proposals & files | Owner or founder, open enquiry | [Z section 5.1](./sales-proposals-and-zoho.md) | `sales.proposal.add_version`, `sales.enquiry.upload_file` | Documented, with named verification gap: the storage side of the upload needs a running stack |
| 92 | **Came from outreach** on the enquiry's Overview (link to the account and to the Outreach list) | enquiry page, tab Overview | Sales grant; only an outreach the person may see | [E section 9.5](./sales-enquiries.md) | read-only | Documented |
| 93 | Clients & Agencies: **Import and export** menu, 100 a page with the sentence and pager, definitions behind ⓘ (Enquiries, Relationship); account page order with the next follow-up line, **Add follow-up** and **Add contact** in the header, Complete / Reschedule on follow-up rows; import preview summary (Will be created / updated / skipped) | `/sales/accounts` (`?page=`), `/sales/accounts/[id]` (`?from=follow-ups`), `/sales/accounts/import` | Sales grant | [C sections 11.1 to 11.3](./sales-clients-and-agencies.md) | as rows 13, 51, 52, 55 | Documented |
| 94 | Clients & contacts: complete paged read, 50 a page, **Go to an organisation** picker, collapsible organisations | `/sales/clients` (`?org=<id>`, `?page=`) | Sales grant | [C section 11.4](./sales-clients-and-agencies.md) | as row 65 | Documented |
| 95 | Outreach list: one card per outreach with its state in words, the account's contact, owner, next action and ONE action (Log activity / Set next action / Open the enquiry / Open account); count line; limit notice; **Assign outreach** link; empty states; **Create enquiry** carrying what the outreach knows; "Enquiry already created" | `/sales/outreach`, `/sales/accounts/[id]#outreach` | Assignee or lead | [C section 11.5](./sales-clients-and-agencies.md) | `sales.outreach.log_activity`, `.set_next_action`, `sales.enquiry.create` | Documented |
| 96 | Events: company bar and "All my companies", **Add edition** / **Add first edition** / **Add next edition**, **More** menus (Edit event, Archive event; Edit dates and place, Archive edition), the archive dialog, the pager, the event page order | `/sales/events` (`?page=`, `?scope=all`), `/sales/events/[id]` | Sales grant; edit and archive: the person who added it or a founder (the database decides) | [X section 6](./sales-events-and-exhibitions.md) | none catalogued (the Sales action catalogue has no event or edition entries; named as a gap in its section 8 on 2026-11-14) | Documented |
| 97 | Reports: two groups (Current pipeline and follow-ups / Results for the selected period), scope line per report, one timeliness notice, count links where exact | `/sales/reports` | Sales grant | [R section 7](./sales-reports.md) | read-only | Documented |
| 98 | Settings: one company, blockers first, three groups (Response targets, Commercial approval, Estimates & VAT) with the VAT choices, per-section save wording, unsaved warning, other companies without settings | `/sales/settings` (`?company=<id>`, `#response-targets`, `#commercial-approval`, `#estimates-vat`, `#vat-choices`) | As row 60 | [S section 7](./sales-settings.md) | `sales.settings.save_company`, `.save_vat_choice` | Documented |
| 99 | Handover page: **Ready for handover** (what transfers, needs attention, not copied), who is told on submit and resubmit, what Withdraw does, the brief as the Project Manager sees it, **Edit the submitted brief**, "On the enquiry now (Sales only)" | `/sales/opportunities/[id]/handover` | As rows 42 and 43 | [H section 6](./sales-close-and-handover.md) | `sales.handover.*` (unchanged) | Documented |

### 9.2 Earlier rows whose controls changed (their references carry a dated section; the row text above is corrected only where it was wrong)

| Row | What changed | Reference |
|---|---|---|
| 5, 7, 10, 11, 69 | Follow-ups: cards, company bar, one reminder per follow-up, Dismiss marks every row behind it, visible Reschedule with quick choices, Cancel disabled with its reason, "View only", focused row | F section 7 |
| 13, 50 | Account page: order, header actions, row actions, back link | C section 11.2 |
| 14, 15, 16, 17 | Enquiry list, board, Quick add, New enquiry | E sections 9.2, 9.3; P section 2.2 |
| 18, 19, 20, 21, 25, 26, 31, 32, 39, 40, 41, 80 | Enquiry page: the header buttons and the three guide cards became one summary with one main button and a More menu; Overview order; Scope warning; Log activity; timeline | E sections 9.4, 9.5; P section 7; H section 6.1 |
| 22, 33, 35 | Proposals: add a version with its document; next step per version; the register opens the Proposals tab (estimates: the Estimates tab), limit notice | Z sections 5.1, 5.2 |
| 23 | Estimates tab: the three steps always visible | Q section 5 |
| 24, 36, 37, 38 | Commercial tab: "1. Equipment availability", "2. Internal approval", "3. Zoho Books references", each with its blocker in words | Z section 5.3 |
| 42, 43 | Handover page | H section 6 |
| 49, 52, 56, 57, 65 | Directory, import, Outreach, Clients & contacts | C section 11 |
| 59, 60, 61 | Reports, Settings, VAT choices | R section 7, S section 7 |
| 71, 72, 75, 78 | Events list, event page, import, the edition dialog | X section 6 |
| 82 | Operations planning panel: wording only | E section 9.6 |

### 9.3 Recount (2026-11-14)

Sections 1 to 4: 70 rows (4 + 9 + 17 + 8 + 7 + 3 + 10 + 4 + 7 + 1). Section 7: 11 rows (71 to 81). Section 8: 2 rows (82, 83). Section 9: 16 rows (84 to 99). **Total 99**, numbers unique. `Documented`: 92. `Documented, with named verification gap`: 7 (rows 30, 38, 43, 46, 62, 70 and the new row 91). 92 + 7 = 99.

## 10. Estimate revisions and the retired Estimate sent stage (2026-11-15; PR #98 from `claude/pr1-quotation-revisions-estimate-stage`: **merged** as `5063812` (2026-11-15); required CI: as shown on the pull request, not re-checked by Claude in this pass; hosted database: both migrations applied and verified by the owner (**owner-reported, 2026-11-15; not run or seen by Claude**); Production: not verified by Claude)

Four facts kept apart (status updated 2026-11-15): merged: yes, as `5063812`. Required CI: as shown on the pull request, not re-checked by Claude in this pass. Hosted database: migration `20270111000200` (install-order row 40) applied and verified by the owner (owner-reported; not run by Claude). Production: not verified by Claude. Rows below were driven in a browser on the isolated local stack (`quotations-flow.mjs`, `estimate-sent-record-flow.mjs`); nothing was seen signed-in on Preview or Production.

| # | Screen / control | Route | Who | Reference | Catalogue | Status |
|---|---|---|---|---|---|---|
| 100 | **Terms of a draft estimate: Inherited or Selected**, and **Replace with the current estimate format** with its confirmation dialog | `/sales/opportunities/[id]/quotations/[proposalId]` (draft) | Sales grant reads; owner or founder replaces | [Q sections 2.2 and 6](./sales-estimates-and-quotations.md) | `sales.estimate.replace_inherited_terms` | Documented |
| 101 | **Record estimate as sent** without a stage move (dialog line "The enquiry stays at <stage>"; row shows sent date, recorded time and person) | enquiry page, tab Estimates | Owner or founder, open enquiry | [Q section 2.1](./sales-estimates-and-quotations.md), [P section 8.2](./sales-pipeline-and-stages.md) | `sales.estimate.record_sent` | Documented |
| 102 | **An enquiry left at "Estimate sent (stage no longer used)"**: stage badge, summary "Move this enquiry to a current stage", its own board lane and Reports row while it is there, moves out in Move stage, reopen suggestion | enquiry page; `/sales/opportunities?view=board`; `/sales/reports`; `/sales/opportunities?stage=estimate_sent` | Sales grant reads; owner or founder moves | [P section 8](./sales-pipeline-and-stages.md) | `sales.enquiry.move_stage`, `sales.enquiry.reopen` | Documented |

Sections 1 to 4: 70 rows. Section 7: 11 rows (71 to 81). Section 8: 2 rows (82, 83). Section 9: 16 rows (84 to 99). Section 10: 3 rows (100 to 102). **Total 102**, numbers unique. `Documented`: 95. `Documented, with named verification gap`: 7 (rows 30, 38, 43, 46, 62, 70, 91). 95 + 7 = 102.

## 11. Handover, Operations question, outreach conversion, retried save, follow-up time zones (2026-11-15; PR #99 from `claude/pr2-sales-ops-projects-handover`: **merged** as `b1d1cdd` (2026-11-15); required CI green on head `c32163a`; hosted migrations (install-order rows 44 to 48) applied and their verifiers passed, owner-confirmed, not run by Claude; Production not verified by Claude)

Written against the implementation on the branch (code read; unit, database and local browser runs are recorded in `../06-change-log.md` and the PR's report). Every row needs its migration (`docs/launch-refinement-install-order.md` rows 44 to 48); on a database without it the screen is as the earlier rows describe.

### 11.1 New rows

| # | Screen or control | Route or entry | Who can reach it | Reference | Catalogue | Status |
|---|---|---|---|---|---|---|
| 103 | Handover brief: **Agency** line, **Site contact** select, the readiness lines Client / Agency / Site contact / Notes for the Project Manager, and both on the brief as the Project Manager sees it | `/sales/opportunities/[id]/handover` | Sales grant opens it; changes by owner or founder | [H section 7](./sales-close-and-handover.md) | `sales.handover.set_site_contact` | Documented |
| 104 | Card **Questions from Operations** (one row per enquiry, opens the question, **Dismiss**), and the My Day item "Operations asked a question" | on `/sales/follow-ups`; My Day (`/`) | The person the notice was sent to (the enquiry's owner, or the Sales founders) | [E section 10.2](./sales-enquiries.md) | `sales.ops_question.dismiss` | Documented |
| 105 | The question block as a link target (`#ops-question`) on the Operations planning panel | `/sales/opportunities/[id]?tab=overview#ops-question` | Sales grant | [E section 10.2](./sales-enquiries.md) | read-only | Documented |
| 106 | **Contact for this outreach** with **Save contact** (read-only once closed or converted) | `/sales/accounts/[id]#outreach` | Assignee or lead | [C section 12](./sales-clients-and-agencies.md) | `sales.outreach.set_contact` | Documented |
| 107 | Enquiry source **Outreach**; **Create enquiry** carrying account, contact and source; the second attempt returning the existing enquiry; "This enquiry was already saved" on a retried save | `/sales/new?...&source=outreach`; Quick Add; `/sales/opportunities/[id]?saved=earlier` | Sales grant with a company | [C section 12](./sales-clients-and-agencies.md), [E section 10.1](./sales-enquiries.md) | `sales.enquiry.create` (changed) | Documented |
| 108 | **Follow-up time zone** panel in Settings; the place written after every follow-up time and on every time field; Today on the company's own day | `/sales/settings#follow-up-time-zone`; every screen that shows or takes a follow-up time | Change: `manage_settings` or founder; read: Sales grant | [F section 8](./sales-followups.md), [S section 8](./sales-settings.md) | `sales.settings.set_follow_up_time_zone` | Documented |

### 11.2 Earlier rows whose controls changed

| Rows | What changed | Reference |
|---|---|---|
| 5, 8, 85 | Follow-ups: a new card above Handover; due times carry the place; Today is each company's day | F section 8, E section 10.2 |
| 16, 17, 88 | Add enquiry forms: a hidden submission identifier; the time label names the company's place; the Outreach source | E section 10.1, C section 12 |
| 42, 43, 99 | Handover page: agency, site contact, notes carried to the project | H section 7 |
| 57, 95 | Outreach section: the contact control; Create enquiry carries more | C section 12 |
| 60, 98 | Settings: the Follow-up time zone panel and read-only row | S section 8 |
| 82 | Operations planning panel: the question is a link target; a question now notifies Sales | E section 10.2 |

### 11.3 Recount (2026-11-15, confirmed against `main` `5063812`)

Sections 1 to 4: 70 rows. Section 7: 11 rows (71 to 81). Section 8: 2 rows (82, 83). Section 9: 16 rows (84 to 99). Section 10: 3 rows (100 to 102). Section 11: 6 rows (103 to 108). **Total 108**, numbers unique. The six rows of this section are `Documented`.

## 12. Microsoft-managed enquiry files (branch `claude/sweet-albattani-pojujf`; migration `20270126000100`, row 89, **not installed**; local proof only; every Microsoft behaviour `Unverified`; no browser walkthrough)

Shown only when Microsoft file management is ON for the company and the enquiry is in the pilot; otherwise the earlier Add file, Files panel and checklist rows are unchanged. Source: `sales/opportunities/[id]/file-checklist-list.tsx`, `microsoft-file-buttons.tsx`, `files-panel.tsx`, `components/files/microsoft-upload.tsx`, `lib/actions/crmCloudFiles.ts`.

| # | Screen / trigger | URL or trigger | Who can reach it | Reference | Catalogue | Status |
|---|---|---|---|---|---|---|
| 109 | Checklist row Add file: Upload file (progress, Cancel, "Upload as name (2)", supported types, large-phone hint) and choose a file already in the enquiry's Microsoft folder; a purchase-order row keeps the Supabase upload | Documents to collect on `/sales/opportunities/[id]` | Owner or founder (list changes); Sales grant reads | `commercial-access-and-file-pilot.md` section 9.8 | `sales.cloud_file.start_upload`, `register_upload`, `select_for_checklist` | Unverified: upload session, resume, duplicate-name refusal, completion identity |
| 110 | Open and Download on a Microsoft file (checklist row and Files panel) | same page | Sales grant with access to the file | section 9.8 | `sales.cloud_file.open_address` | Unverified: temporary download address |
| 111 | Open folder (and the folder list) for the enquiry's Microsoft folder | same page | Same | section 9.8 | `sales.cloud_file.open_address` (folder) | Unverified |
| 112 | Mode notices: cloud mode could not be checked (message only) and off (today's Supabase Add file) | same page | Sales grant | section 9.2 | read-only | Documented |
| 113 | Files panel **Add a file or link** form with the Microsoft upload (round 2): a brief or other file goes to the enquiry's Microsoft folder; commercial purposes keep the normal upload with a note; an unreadable routing answer shows a warning and no upload; the normal upload of a brief is refused by the server for a Microsoft enquiry | Files panel on `/sales/opportunities/[id]` (`file-forms.tsx`) | Owner or founder (adds files); Sales grant reads | section 9.11 item 1 | `sales.cloud_file.upload_route`, `register_upload` | Unverified: upload session and receipt on real Microsoft. Round 3: automatic recording needs a signed attempt token (`uploadAttempt.ts`, needs `JARVIS_CONFIRMATION_SECRET`, 32+ characters) and the revision tags of the finished upload; an unknown storage-route answer (null or malformed, not an explicit true or false) is a retry message everywhere, never the private path |
| 114 | **Upload could not be confirmed** panel (files found in the folder, This is my file, Check again, Upload again) on the checklist row and the Files panel form | same page | Same | section 9.6, 9.11 item 2 | `sales.cloud_file.register_upload`, `select_for_checklist` | Unverified: completion receipt on real Microsoft. Round 3: lost reply run in a local browser flow (simulated Microsoft); the checklist row takes one file (several refused before any network call; no upload on a Received row); a chosen file recorded as another purpose is refused as `purpose_mismatch` without changing it; replacing needs the explicit replace flag ("Add latest file" is unreachable for files attached by the new path: known defect D5b, see the module reference 9.12) |

### 12.1 Recount (confirmed against the branch)

Sections 1 to 4: 70 rows; rows 71 to 108 as in the earlier recounts; this section adds 109 to 112; **round 2 adds 113 and 114: total 114**, numbers unique (112 + 2 = 114); **round 3 adds no row (rows 113 and 114 reworded): still 114**. Rows 109 to 111, 113 and 114 are `Unverified` (real Microsoft behaviour); row 112 is `Documented`. The earlier recount (108) is history.
