# Microsoft 365 file storage: inventory of every reader and writer of persisted file bytes

**Status: LOCAL ONLY, unpublished, uninstalled.** Written on branch `claude/b3-storage-discovery` (base `main` `ca2d2623`, merge of #148). Source read only; nothing was run against a hosted database, Microsoft tenant, Preview or Production. Every statement cites a repository path; anything not confirmed in code at this base is `Unverified`. Hosted object counts, tenant permissions and Production behaviour are `Unverified` (no hosted inventory was taken).

Purpose: owner decision of 26 December 2026 (START-HERE section 6): all persisted business files live in company-controlled Microsoft 365 (SharePoint), including People & HR. This inventory is the list the shared Microsoft-only mode, the per-family integrations and the migration tool are built and checked against. A surviving writer listed here as a gap keeps cutover blocked.

## 1. Method

Search of the full repository for: `storage.from`, `createSignedUrl`, `createSignedUploadUrl`, `uploadToSignedUrl`, `storage.objects`, `storage.buckets`, bucket ids, `file_path` / `storage_path` / `receipt_file_path` columns, `renderToBuffer`, cron routes (`apps/web/vercel.json`, `apps/web/src/app/api/cron/**`), route handlers under `apps/web/src/app/api/**`, `lib/m365/**`, the manual SQL packs and the rls tests. Files found by the search are classified in section 3. A file that only imports a helper is listed under the helper's family.

## 2. The eleven Supabase Storage buckets (all created by migrations; all private)

| Bucket | Created in | Client-side policies on `storage.objects` | Written by | Read by |
|---|---|---|---|---|
| `employee-documents` | `20260924000000_phase1_contracts_compensation_identity.sql` | select / insert / update / delete (company HR Admin, employee own folder); restrictive `private_documents_active_session` (`20270122000900`) | server (signed upload from `hr-upload-server.ts`); **also direct authenticated insert/update/delete by the policies** | `documentLinks.ts` signed link (server action, on click) |
| `identity-documents` | same | same four | same | same |
| `insurance-documents` | `20261019000000_loans_and_insurance.sql` | select / insert / update / delete + restrictive | same | `employees/[id]/insurance-section.tsx` signed link **at page render (M365AI-07)** |
| `receipts` | `20260927000000_phase4_reimbursements_projects_timesheets.sql` | select / insert / update / delete + restrictive | same | `reimbursements/[id]/page.tsx` signed link **at page render (M365AI-07)** |
| `letters` | `20260929000000_phase6_letters_payroll_audit_ai_drafts.sql` | select / insert (`letters_write`) / delete (`20261002000000`) / `letters_select_ceo` / issued-only select (`20261216000800`) / restrictive `letters_active_session` (`20270122000800`) | **`lib/actions/letters.ts` with the signed-in user's own session client (direct authenticated write)** | `documentLinks.ts` |
| `crm-files` | `20261115000300_crm_proposals_files_reminders.sql` | none (service role only) | server (`crmFiles.ts`, `fileWorkspace.ts` attach copy) | signed link (`crmFiles.ts` `getCrmFileUrl`, `handoverInputs.ts`), quotation export/data |
| `crm-quarantine` | same | none; one-time signed upload URL | browser (`use-crm-upload.ts`, quotation `editor.tsx`) | server read-back then delete |
| `proj-files` | `20261120000500_proj_feedback_plans_files_completion.sql` | none | server (`projectsFiles.ts`, `fileWorkspace.ts storeProjectBytes`) | signed link (`projectsFiles.ts`, `projectsMedia.ts`) |
| `proj-quarantine` | same | none; one-time signed upload URL | browser (`file-forms.tsx`, `use-private-upload.ts`) | server read-back then delete |
| `quotation-assets` | `20261220000100_crm_estimates_quotations.sql` | none; trigger on `storage.objects` refuses rename/delete of a pinned object | server (`pin-assets.ts`) | export (`export/images.ts`) |
| `company-logos` | same migration | none | server (`companies.ts` `uploadCompanyLogo`) | `quotations/data.ts` signed link, `pin-assets.ts` read, export |

Evidence: migration files named above; policy list from `grep "create policy .* on storage.objects" supabase/migrations`.

## 3. Inventory by family (one row per path)

Columns: purpose | governing permission (where enforced) | existing store | Microsoft target (this change) | entry points | test | remaining gap. "MS-only mode" = the new switch (`file_storage_mode`, inactive by default).

### 3.1 People & HR (private employee material)

| # | Path | Purpose | Governing permission | Existing store | Microsoft target | Entry points | Test | Remaining gap |
|---|---|---|---|---|---|---|---|---|
| H1 | Employee documents (contracts, certificates) | file on `employee_documents` | company HR Admin of the employee's company; employee reads own (`employeeDocuments.ts` `prepareDocumentUpload`/`addDocument`, RLS on `employee_documents`) | `employee-documents`, path `<company>/<employee>/<type>/<submission>-<name>` (client-derived name inside path) | HR library, opaque item name | `lib/actions/employeeDocuments.ts`, `lib/hr-upload-client.ts`, `lib/hr-upload-server.ts` | `employeeDocuments.test.ts`, `hrUploads.test.ts`, `people-hr-uploads.rls.test.ts` | integration in this change; renewal keeps the old revision |
| H2 | Identity documents (passport/ID scans) | file on `identity_documents` | same, stricter store | `identity-documents` | HR library | `prepareIdentityFileUpload`, `attachIdentityFile`, `addDocument` | same | same |
| H3 | Insurance documents | file on `employee_insurance_policies` | HR Admin; employee own read | `insurance-documents` | HR library | `employees.ts` `prepareInsuranceUpload`, `addInsurancePolicy`, `deleteInsurancePolicy`; `insurance-section.tsx` view | `hrUploads.test.ts` | render-time signed link is M365AI-07: replaced by on-click server action |
| H4 | Reimbursement receipts | `receipt_file_path` on claim lines | the claimant (own claim) uploads; Finance of the company views (receipt-only entitlement); HR Admin per policy (`reimbursements.ts` own-claim check, RLS) | `receipts` | HR library (receipt sub-area) | `reimbursements.ts` `prepareReceiptUpload`, `saveReimbursement…`, delete; `reimbursements/[id]/page.tsx` view | `hrUploads.test.ts`, rls `people-hr-uploads` | render-time signed link (M365AI-07) |
| H5 | Generated letters (PDF) | `generated_letters.file_path` | HR Admin generates; employee own once issued; CEO read (`documentLinks.ts`, `letters_*` policies) | `letters`, **uploaded by the signed-in user's session client** | HR library (letters sub-area); server renders then writes | `lib/actions/letters.ts` `generateLetter`, `deleteLetter`; `documentLinks.ts` | `letters/page.test.tsx`, rls `letters_*` | direct authenticated write path must be refused in MS-only mode |
| H6 | Historical revisions / renewals | previous document stays referenced when a document is renewed | as H1 | same buckets | HR library item versions; old revision remains referenced by its own ref | `employeeDocuments.ts` add (new row per renewal) | partial | no revision table: renewal = new row (documented, kept) |
| H7 | Document-expiry cron | reads rows only | cron secret | no file bytes | none | `api/cron/document-expiry/route.ts` | n/a | no persisted files (marked) |
| H8 | Payroll reconciliation, headcount report | transient export download | payroll / reporting roles | not persisted (streamed) | none (transient, must not become a record) | `api/payroll/[id]/reconciliation`, `api/reports/headcount` | existing | none |

### 3.2 CRM / Sales

| # | Path | Purpose | Governing permission | Existing store | Microsoft target | Entry points | Test | Remaining gap |
|---|---|---|---|---|---|---|---|---|
| S1 | Enquiry briefs and other files, pilot enquiries | working files | Sales staff of the company on the enquiry (`crm_create_upload_intent`, `file_cloud_enabled`) | already Microsoft (`file_workspaces`, `file_item_refs`) in the pilot; otherwise `crm-files` | Microsoft Working folder (unchanged, **kept in place**) | `fileWorkspace.ts`, `lib/m365/**`, `crmFiles.ts` route gate | `crmCloudFiles.test.ts`, m365 suites | none for pilot enquiries |
| S2 | Enquiry briefs and other files, NON-pilot enquiries | working files | as S1 | `crm-files` via `crm-quarantine` | MS-only mode: enquiry Working folder (same path as S1) | `crmFiles.ts` `prepareCrmUpload`/`finalizeCrmUpload`, `use-crm-upload.ts` | `crmFiles.test.ts` | integration in this change |
| S3 | Commercial originals (proposal, purchase order, authorising e-mail, quotation, pricing) | confidential originals | commercial-decision roles (`CRM_CLOUD_PURPOSES` excludes them: `uploadRoute.ts`) | `crm-files` | **private commercial library, never inside a shared Working folder** | `crmFiles.ts` | `crmFiles.test.ts` | integration in this change |
| S4 | Attach an existing Microsoft file to a checklist row | copies bytes from Microsoft into `crm-files` today (`fileWorkspace.ts` `attachCloudFile` line ~238) | Sales write on the enquiry | **Supabase write** (`adm.storage.from("crm-files").upload`) | MS-only mode: record the Microsoft reference, no byte copy | `fileWorkspace.ts attachCloudFile` | `crmCloudFiles.test.ts` | surviving writer until guarded and rerouted |
| S5 | Handover inputs | project reads a cleared enquiry file | `proj_handover_input_access` (DB) | `crm-files` signed link, or cleared Microsoft item (`crm-cloud-open.ts`) | Microsoft item through the OS open route | `handoverInputs.ts getHandoverInputUrl`, `m365/crm-cloud-open.ts` | `handoverInputs.test.ts` | legacy signed-link branch is a reader only |
| S6 | Quotation item pictures | `crm_files` rows referenced by lines; read at export | Sales write | `crm-files` | picture is a normal Sales file (S2); issuing pins it | `quotations/editor.tsx` (uploads via `crm-quarantine`), `data.ts`, `export/images.ts` | `export.test.tsx` | integration in this change |
| S7 | Quotation asset pinning at issue | immutable, content-addressed copy of logo and pictures for an issued revision | issuing Sales role (`crm_quote_issue`) | `quotation-assets` (`pin-assets.ts`, **Supabase write**) | MS-only mode: Microsoft restricted library, item name = `<proposal>/<name>-<sha256>.<ext>`; hashes and snapshot unchanged | `crm/quotations/pin-assets.ts`, `actions/quotations.ts` | `export/*.test.tsx`, `crm-quotations.rls.test.ts` | the pinned-object trigger on `storage.objects` protects only legacy objects; MS pins need their own immutable ref (new `file_private_refs` row, never replaced) |
| S8 | Company logos | `companies.logo_path` | System Administrator (`uploadCompanyLogo`) | `company-logos` (**Supabase write**) | Microsoft restricted library (logos area) | `actions/companies.ts` | `companies` tests | integration in this change |
| S9 | Quotation PDF / Excel export | generated per request | quotation roles | **not persisted** (streamed) | none | `api/sales/quotations/[proposalId]`, `export/handler.ts` | `export.test.tsx` | reads pinned assets (S7) from the store they were pinned in |
| S10 | Orphan reconciliation | removes unreferenced `crm-files` objects | system (service role) | `crm-files` remove (`lib/m365/orphans.ts`) | not applicable to MS (no byte copy); legacy removal only | `m365/orphans.ts`, `fileWorkspace.ts sweepOrphanObjects` | `crmCloudFiles.test.ts` | removal is a Supabase write: refused in MS-only mode |
| S11 | Expired intent sweep | deletes quarantine and unregistered validated objects | cron (`crm-reminders` route) | `crm-quarantine`, `crm-files` | none | `lib/crm/upload-cleanup.ts`, `api/cron/crm-reminders` | `upload-cleanup.test.ts` | refuses to run storage removes in MS-only mode (recorded, no deletes) |

### 3.3 Projects

| # | Path | Purpose | Governing permission | Existing store | Microsoft target | Entry points | Test | Remaining gap |
|---|---|---|---|---|---|---|---|---|
| P1 | Project documents / other | working files | project members (`proj_create_upload_intent`) | `proj-files` via `proj-quarantine`; pilot projects already Microsoft | project Working folder (unchanged for pilot) | `projectsFiles.ts`, `file-forms.tsx`, `fileWorkspace.ts` | `projectsFiles.test.ts` | non-pilot upload integration |
| P2 | Task outputs and Protected copies | review evidence | task owner, PM, reviewer; Protected library restricted | Microsoft (`proj_output_protected_copies`) in pilot | Microsoft Protected (unchanged) | `fileWorkspace.ts` `submitCloudExport`, `m365/protected.ts` | `protected.test.ts` | none |
| P3 | Review snapshot (`storeProjectBytes`) | submits a legacy file for review | PM | `proj-files` (**Supabase write**) | MS-only mode: refused (legacy submission path only) | `fileWorkspace.ts` | existing | surviving writer for non-cloud submit |
| P4 | Plan files, delivery media, private media | tracker media | project members | `proj-files` via `proj-quarantine` (`use-private-upload.ts`) | Microsoft project folder | `projectsMedia.ts`, `use-private-upload.ts` | `projectsMedia.test.ts` | integration in this change |
| P5 | Plan / closeout / equipment-note PDFs | generated per request | project roles | not persisted | none | `projects/[id]/**/pdf/route.tsx` | n/a | none (marked transient) |

### 3.4 Modules with no persisted files (confirmed by the search of section 1)

Finance / Budget (no storage calls; `lib/budget/**`), Inventory (no storage calls; labels and QR are generated in the browser; dispatch and return notes are rendered on request), Operations and TV (`lib/operations*`, `api/tv/board`: reads rows only), Chat and JARVIS (no attachments: `lib/chat`, `lib/jarvis`), profile (no avatar upload code found), administration other than company logos. Search evidence: the file list of section 1 contains none of these directories.

### 3.5 Cross-cutting machinery

| # | Item | Notes |
|---|---|---|
| X1 | Browser direct upload | `uploadToSignedUrl` to quarantine/HR buckets (`hr-upload-client.ts`, `use-crm-upload.ts`, `use-private-upload.ts`, `file-forms.tsx`, quotation `editor.tsx`). In MS-only mode the prepare step never issues a Supabase token; the browser sends to a Microsoft upload session with `lib/m365/upload-client.ts`. |
| X2 | Upload sessions | `lib/m365/upload-client.ts`, `fake.ts`, `graph.ts createUploadSession`. Reused. |
| X3 | Exact revision and location | `lib/m365/boundOpen.ts` (#148). Reused by every Microsoft read. |
| X4 | Attempt binding | `lib/m365/uploadAttempt.ts` (HMAC), `uploadVerify.ts`. Reused. |
| X5 | Stale endpoints / old clients | Every writer in sections 3.1 to 3.3 is a server action or a direct authenticated policy. Direct authenticated policies on `storage.objects` (HR buckets, letters) are the only writers not reachable from app code; they are closed by the new trigger in `20270126001400` when the mode is on. |
| X6 | Test double | `apps/web/src/test/fake-supabase.ts`, `lib/actions/hrUploadTestKit.ts`, `supabase/tests/stub-storage-schema.sql`. |
| X7 | Owner SQL packs (storage) | `supabase/manual-sql/privdocs_*`, `lettersact_*`, `crm_*`, `proj_*`. Unchanged; the new pack prefix is `m365store_*`. |

## 4. Gaps that keep cutover blocked (summary; kept current in the module doc and notes)

1. Every Supabase Storage writer in sections 3.1 to 3.3 must call the mode guard; the guard and the database trigger are in this change (see `m365-file-storage.md`).
2. Hosted object inventory has not been taken (`Unverified`): the migration tool only inventories fixtures.
3. No live Microsoft acceptance of the HR / commercial libraries exists. Tenant permissions, `Sites.Selected` grants and direct SharePoint denial are owner steps.
4. URLs already issued before cutover keep working until they expire (lifetime risk recorded in the runbook).

**Package 6 note (local).** The destination of each family is now also written once, as code, in `apps/web/src/lib/m365/filing-plan.ts` (pinned against `private-store.ts` by a test). Quotation assets now carry the destination `quotation-asset:<path>`. No new path was added to this inventory.

## QA1 (Package 6 focused corrections)
The inventory row is no longer trusted on its own: `--record-facts` supplies, for each authoritative record and slot, the evidence that binds it to its exact original (QA2). A fact is `{ family, recordId, companyId, parentId?, purpose, slot, restricted?, sourceKey | sourceKeySha256 }`: `sourceKey` is the plain original `bucket/object-key` (no query string, fragment, URL or token) or `sourceKeySha256` is the 64-hex SHA-256 of that full `bucket/object-key`; exactly one of the two. `purpose` and `slot` are required; `restricted` (boolean) is required for `proj-files` and `crm-files` and must equal the family's access group (private/working = `true`, shared = `false`). The engine refuses a row whose fingerprint, purpose, slot, parent, company or restriction differs from its fact (`record_mismatch`), a fact missing or listed twice, and two records that claim the same original (`ambiguous`), all before any transfer. **How to produce the facts (read from the old tables, not from the inventory):** employee documents `employee_documents.file_path` (family `hr_employee_document`, purpose = document type) and `identity_documents.file_path`; insurance `employee_insurance_policies.file_path`; letters `generated_letters.file_path`; receipts `reimbursement_claim_lines.receipt_file_path`; CRM files `crm_files.storage_path`; project files `proj_files.storage_path` with `proj_files.restricted` (and the project/Sales slot of the commercial or working copy); logos `companies.logo_path`; quotation pins from the quotation row. Each fact's `sourceKey` is that stored path prefixed with its bucket. Swapping two paths in the inventory therefore changes the fingerprint and the row is refused; the inventory alone can no longer move a private file into the shared library. After registration the engine also checks tenant, site, library, destination, item, revision and bytes against the approved library and refuses a contradictory readback (`mapping_conflict`). New blocking outcomes: `invalid_row`, `record_unproven`, `record_mismatch`, `inventory_unreconciled`, `mapping_conflict`. Code: `lib/m365/migration/validity.ts` (`factProblem`, `keyFingerprint`), `migrate.ts`, `inventory.ts` (`parseRecordFacts`), `cli.ts`.

## Integration (Batch 3 local; no SQL)
No bucket, family or path changed. The Open and Download rule for an ordinary working file is `lib/m365/workingPolicy.ts` (latest saved content of the same item); every row in section 3 that is a recorded original, Protected copy, handover input, HR file, quotation or pinned asset keeps the exact recorded revision. The web package now declares `pg` for the migration runner. A simulator cannot clear a retirement hold.
