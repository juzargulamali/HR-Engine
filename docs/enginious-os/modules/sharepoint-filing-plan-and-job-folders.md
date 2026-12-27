# SharePoint filing plan, job folder names and the By agency view (Package 6)

Status: **LOCAL, unpublished** (branch `claude/session-b-package6-folders`, stacked on S2 `6c1f4e06`; no pull request, no CI, no hosted database, no Microsoft tenant). Everything below was proved against the in-memory stand-ins and the simulated transport. Nothing was created in SharePoint. Tracker link not reachable from the container; the supplied copy (v341) was used.

Code read for this page: `apps/web/src/lib/m365/fm1/names.ts`, `fm1/actionsCore.ts` (`opportunityFacts`), `fm1/containerService.ts`, `fm1/moveService.ts`, `lib/m365/filing-plan.ts`, `lib/m365/private-store.ts` (`AREA`, `GROUP_OF`, `folderSegments`), `lib/crm/enquiry-list.ts` (`groupByAgency`), `app/(app)/sales/opportunities/{page,agency-groups}.tsx`, `app/(app)/employees/page.tsx`.

## 1. New job folder names

| Case | Folder name | Source |
|---|---|---|
| Client and event known | `OPP-UAE-2026-0015 - RTA - GITEX` | `jobFolderLabel` (`names.ts`) joined to the reference by the database function `fm1_container_begin` |
| No client | `OPP-UAE-2026-0014 - Orchard Pavilion` (illustrative) | same, title only |
| Nothing usable | `<reference> - Job` | `NEUTRAL_JOB_LABEL` |

* The client is the enquiry's **end client** (`crm_opportunities.client_org_id`), read by `opportunityFacts` in `fm1/actionsCore.ts`. If that read fails, or the organisation is an agency, the name falls back to title-only; it never fails and never uses the agency.
* Rules (all pure, tested in `fm1/p6-lifecycle.test.ts`): Arabic kept; `/ \ : * ? " < > | # %` and control characters removed; the client's leading words are stripped from the title and consecutive repeated words are dropped; the client is capped at 24 characters and the title at 33 (60 in all); no trailing dot or space. The result always satisfies the database's own `fm1_safe_name_ok` (1 to 100 characters).
* The name is written **once**, when the container is first prepared (`fm1_container_begin`). A later title, agency or project-number edit never renames or moves it (tested). A repeated prepare converges on the same container (tested).
* **The existing pilot path `Working/Sales/2026/OPP-UAE-2026-0014` is untouched**: it is a different location from `Enquiries/<year>/...`; nothing is backfilled, duplicated or renamed (tested against the fake drive: no move, rename or delete request).
* Stable identity is the Microsoft item id and the container row, never the name.

### 1.1 Agency
The agency is **not in the folder name**. It stays a separate field of the enquiry. Two agencies bidding for one client and event are two enquiries with two references, therefore two distinct folders (tested).

### 1.2 Confidential bids (declined by the owner; no option exists)
There is no confidential-bid flag, label or exception. The unused `confidential` option of `jobFolderLabel` and `CONFIDENTIAL_JOB_LABEL` were removed (integration 1; `fm1/names.ts`), and the test that exercised them was removed with them. Every job uses the standard name above. No SQL.

## 2. The contracting company owns the job
The container is prepared under the **opportunity's company** (`crm_opportunities.company_id`, through the scope the action resolves), inside that company's approved library. The delivery place (`location`, free text) is never read by the folder code. A UAE contract delivered in Riyadh stays one UAE job in the UAE library; nothing is created in the Saudi library (tested with two separate contexts). Poland and any future company use the identical template (tested). No sharing, no cross-company copy, no permission is inferred from assignment, country or folder name. **Boundary report:** the test proves the folder service touches only the context's company; the CRM scope's company resolution is existing, separately tested code (`actionsCore.test.ts`). A Saudi team member working a UAE job does so through the existing role and company-grant rules, not through this change.

## 3. Lifecycle (no second folder engine)
Enquiry: `Enquiries/<UTC year>/<name>/Sales`. Win: the same container moves to `Projects in Progress/<name>`; project acceptance adds the sibling `Project` (sections 00 to 10, `Activations`). Completion: `Completed Projects/<Dubai completion year>/<name>` only through the guarded move with every confirmation. Reopen returns it. One test (`p6-lifecycle.test.ts`, last case) follows one container through all four steps and asserts the same item id and the same name throughout. The Protected root, exact revisions, approvals and HR records are not touched; #148 retrieval is unchanged; no PDF preview was added.

## 4. By agency (Sales > Enquiries)
`/sales/opportunities?group=agency` (button **By agency** beside Table | Board; **Plain list** returns). No new read and no SQL: it groups the rows the existing `crm_enquiry_list` call returned, so **row visibility, search (which already matches agency and client names) and every filter apply exactly as before**; the page is sorted by Agency / client so a group stays together. Groups are alphabetical; **Direct client** (no agency) is last; each enquiry appears once. Each group's table shows reference and title, client, stage and owner, and **no price or other commercially sensitive field**. Limits: it groups **the rows of the current page** (100); a line says "Showing N of M" when more match. A database filter by agency is not available (it would need a migration number, which this package does not take); proposed, not built. Board view is unchanged. Tests: `groupByAgency` and the component in `agency-groups.test.tsx`.

## 5. People & HR
HR sees the **employee number and name** in the app (Employees list, search by name or number, Status filter: Active, On leave, Suspended, Terminated; `app/(app)/employees/page.tsx`), under the existing HR row rules. Microsoft folders and stored file names stay **opaque**: the placement is a hash of the exact record binding (`private-store.ts` `placementOf`), so no name, number or original file name appears in any folder or file (test `P6-H` in `hrMicrosoftOnly.test.ts` walks the drive). Active and former employees are views of the same records (the Terminated status filter); **exit and rehire move and copy nothing** because the placement does not read the employment status (`filing-plan.test.ts`). Original document names are shown only where the existing HR screens already show them. Not built: a separate "Former employees" page (the filter is the view).

## 6. One filing plan
`lib/m365/filing-plan.ts` is the single reusable mapping (pure; changes nothing). It reuses the code's own `GROUP_OF` and `AREA`, so a test fails if it drifts. Existing physical paths are not renumbered (pinned in `filing-plan.test.ts`).

| File kind | Where found | Area | Status |
|---|---|---|---|
| HR employee document / identity scan / insurance / letter | Employee profile | 07 People & HR (sections 02, 03, 04, 05) | implemented (Microsoft-only mode, flag off) |
| HR receipt | Reimbursement claim | stays under the claim | implemented |
| Commercial original, quotation asset | Enquiry / issued quotation | 03 Commercial | implemented |
| Company logo | Admin > Companies | 10 Marketing & Growth | implemented |
| Private project media | Project documents | 02 Jobs | implemented |
| Sales / Project working files, cleared-input link | Job folder | 02 Jobs | implemented (FM1/FM2) |
| Legacy reference, attach/copy routes | the record | the record's area | implemented (migration of real files **not run**) |
| HR sections 01 Onboarding, 06 Employment Changes, 07 Exit; restricted Medical, Performance, Disciplinary, Compensation, Case records | none | 07 People & HR | **template only**: no file workflow exists |
| Areas 01, 04, 05, 06, 08, 09, 11, 12 | none | company site | **template only** (provision by the owner) |
| Group Resources, Group Leadership sites | none | Group | **template only** |
| Provider fallback, cross-company copy | n/a | n/a | not built, by design |

Templates: `companySiteTemplate()` (12 numbered areas, the same for every company), `groupSiteTemplate()` (Resources: Brand, Logos, Company profile, Cleared case studies, Standards, Training, Templates, Policies; Leadership: Governance, Ownership, Strategy, Expansion, Partnerships, Consolidated reports). Numbers order navigation only. A readable rendering is in the evidence ZIP (`SAMPLE-FOLDER-TREE.txt`).

## 7. SharePoint mapping and owner setup (instructions only; nothing was provisioned)
* **Fields.** In the Sales index list (a restricted SharePoint list or library on the Sales site) keep: Project number, Company, Client, **Agency**, Event, Stage, Delivery location, Folder link. Agency and client are columns, not folder names.
* **Saved views.** *All jobs* (sorted by Project number), **By agency** (group by Agency; empty group = Direct client), *By client*, *Current* (Stage not Completed). Search by project number is the library's own search.
* **Sensitive metadata.** Because a shared job folder is visible to project staff, do **not** put agency, price or commercial status on the shared job folder's columns. Keep them in the **restricted Sales index** only (Sales group read). Project staff see the folder name (reference, client, event) and nothing else.
* **Permissions.** Reuse the existing access groups. This change adds no Graph permission and asks for none; the owner should not widen the app's Microsoft grant for the index (`Unverified`: the current grant was not inspected, it is owner-held).
* **Local proof.** The field and view mapping is simulated by the app's own By agency view; the SharePoint list, its views and its permission trimming are **not** verified (needs the tenant).

## 8. Still open (existing IDs and owner decisions)
Missing live access proof; direct SharePoint denial; hosted writer identity; real phones; backup and restore; migration reconciliation on real data (the runner needs the `pg` dependency and owner evidence); cutover approval; a database agency filter (4); the live adapter for the new naming at a real tenant. None was run or changed here.

## QA1 notes (docs-only follow-ups)
* Naming stays the standard rule, for example `OPP-UAE-2026-0015 - RTA - GITEX`. There is no bid flag and no exception; the template is not provisioned.
* Remaining folder-template gaps (not built): the SharePoint list and views, permission trimming. (The confidentiality field was declined; see 1.2.)
* Employees: the Terminated view was labelled "Active employees"; fixed in integration 1 (see section 9).

## 9. Integration pass (Batch 3 local; not merged, hosted state `Unverified`)
Source: `lib/m365/filing-plan.ts` and `filing-plan.test.ts` (INT-3 group), `lib/m365/int-pilot-replica.test.ts`, `lib/actions/hrMicrosoftOnly.test.ts` (INT-3), `app/(app)/employees/list-heading.ts`. No SQL.

**9.1 The one company template (UAE, KSA, Poland and any future company).** `companySiteTemplate()` lists the twelve areas with the agreed sub-areas; the Group Resources and Group Leadership audiences stay separate (the Group template is unchanged); the Protected root is separate. Access marks are data, not folders created for anyone: `restricted` (Restricted agreements, Pricing, Supplier prices, the narrow HR audience), `payroll` and `banking` (separate audiences, never one "Finance" audience). The employee node is labelled `<employee ID - name> (authorised views only; storage identifiers are opaque)`: names appear only in authorised views, never in a storage identifier. IT continuity documentation holds no secrets and no backup contents. Nothing here creates empty folders, grants, modules or duplicate originals.

| Area | Status (`AREA_COVERAGE`) | What stores into it today |
|---|---|---|
| 02 Jobs | Implemented | FM1 job containers (name, owner company, guarded moves) |
| 03 Commercial | Implemented | commercial originals (restricted library), pinned quotation pictures |
| 07 People & HR | Implemented | HR documents, letters, receipts, identity and insurance files (HR library) |
| 10 Marketing & Growth | Implemented | the company logo (shared library) |
| 01, 04, 05, 06, 08, 09, 11, 12 | **Template-only** | nothing writes to them yet; no workflow, no module |

**9.2 The 0014 replica (fictional, in memory).** `int-pilot-replica.test.ts` builds `Sales/2026/OPP-UAE-2026-0014` with a file in a fake drive and proves, for that record: Prepare binds the existing folder (same folder ids), a retry and a double click create no second workspace, nothing is renamed, moved or deleted, a neighbouring 0099 is separate and proves nothing about 0014, an already bound 0014 is answered by the database with zero cloud requests, and the file opens through the recorded-revision route with identical bytes only while it stays inside the bound folder. **Not** the live pilot record: the live 0014 route remains `Unverified` until the owner reads it.

**9.3 Former-employee view.** The Employees list title now names its filter (`listHeading`): Terminated shows "Terminated employees (former)", no filter shows "Employees", and it is never "Active" over other statuses (a populated view is tested). The real action test (`hrMicrosoftOnly.test.ts`, "INT-3. FORMER EMPLOYEE") proves, on one record: the authorised HR Admin opens the document after exit with identical bytes; a line manager, finance, an empty grant list and an HR Admin of another company are denied; exit and rehire keep one reference, one item and one place, and no employee name is stored in the reference.

**9.4 Migration runner.** `apps/web/package.json` now declares `pg` and `@types/pg` (the same versions as `packages/rls-tests`), guarded by `lib/m365/migration/cli.wiring.test.ts`. Still preventing live operation (none of these is cleared by the simulator): the real Graph adapters at a real tenant, the owner's source export of the old store, the hosted writer identity, owner permission evidence, backup and restore, and the owner's reconciliation and cutover approval. A simulator cannot clear a retirement hold.
