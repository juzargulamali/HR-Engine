# Shared Sales visibility and the Sales to Projects file pilot

Status: **draft PR #132, local proof only** (branch `claude/m365-sales-projects-pilot`, from `main` `b5fb2d10`). Migrations `20270124000300` to `20270124000600` (install-order rows 80 to 83; rows 77 to 79 are reserved for PR #131). Hosted database: **not applied, nothing run**. Production: **not verified**. Microsoft: **nothing contacted; every Microsoft behaviour is `Unverified`**.

Four facts, kept apart: merged (no), required CI on the exact head (see the pull request), hosted database (not applied), Production (not verified).

Labels: **real local** = disposable PostgreSQL with the real migrations, the normal app role, PostgREST, the sign-in stand-in and a production build of the app; **simulated** = the in-memory cloud "test adapter" (labelled on screen) or a stubbed `fetch`; **unverified tenant** = needs the owner's later empty test site.

## 1. Who may read an enquiry's commercial detail (decision of the owner, as built)

Every **active Sales person of the company** may view enquiries and their commercial material (value, PO, files, proposals, quotations, estimate lines, closure) in their own company, whatever their capability list: owner, same-company peer and former owner read equally. No other company, no inactive account, no revoked grant. This equals `main`'s own rule: every `crm_*` select policy is `crm_has_access(company_id)` (an active profile plus an unrevoked `crm_company_grants` row), so this change adds **no read policy**; the owner-only layer written earlier was removed before any hosted apply.

* **Read never allows an action.** Ownership, reassignment (`assign_owner`), edit, upload, delete, approval, export, sharing, handover selection and audit rules are unchanged: writes need the owner or a founder (`crm_require_owner_or_founder`). New checks: `crm_handover_can_read` and `crm_handover_can_act`. The **audit log stays under `view_audit`**.
* **No commercial access from other roles.** PMs, project members, technicians, Finance, administrators and specialists gain nothing from those roles; a Sales person who is also a project member keeps Sales rights.
* **Smallest open decision.** Support-only grants share `crm_company_grants`, so a holder with only a support capability also reads commercial material (as on `main`). If that is not wanted, a new capability would be needed: owner decision. Count-only owner check of who gains visibility: `supabase/manual-sql/crm_shared_sales_00_membership_readonly.sql`.
* **Proof (real local, `crm-shared-sales-visibility.rls.test.ts` and the browser flow checks C1 to C4, G1):** peer, second colleague, owner and founder read the enquiry, quote and files; revoked, inactive, other-company, specialist-only, PM, removed-member and unrelated users read nothing (database and screen); the peer reads the quote before and after reassignment and can neither assign, save a request nor select a handover file.

## 2. The project area stays commercial-free

`crm_file_is_commercial_original` is true for purpose purchase order, proposal or authorised email, for any proposal `file_id`, and for a quotation line image: such an original can **never** be cleared for the project, whatever its tag (a priced BOQ tagged "brief" and linked to a proposal is refused: browser check C3). An unclassified original stays inside Sales. Delivery needs a separately prepared document that the owner or a founder clears with the exact file (storage path, size, type) and a confirmed audience (`crm_file_clear_for_project`). `crm_input_still_cleared` is rechecked on list, open, removal and reclassification, so a file reclassified or removed stops being offered.

## 3. The file reference guard (Projects)

`20270124000300_proj_file_reference_guard.sql`. Before: `proj_remove_file` refused only an active completion's evidence; a file used as a task output version (file or snapshot), a Tracker attachment, a received client input, an input event or a plan item picture could be soft-deleted and its object then deleted. Now: a trigger on `proj_files` refuses setting `deleted_at` while any such reference exists (so the RPC, any direct call and any later function are covered, and it runs before the action deletes bytes), and `FOR SHARE` lock triggers on the six referencing tables make an attach racing a removal lose or win, never both. Removing one association leaves other uses; an unreferenced draft still removes; historical rows that already point at a removed file are not rewritten or backfilled. Test: `proj-file-reference-guard.rls.test.ts` (real local, including a 5-round race).


## 4. The staff journey as built

1. **Enquiry Files checklist** (Sales, Proposals tab, Documents to collect): state, who chases, next action; mark received from a file already on the enquiry (no duplicate upload); small uploads unchanged; **Open working folder** and **Check now** only when the switch is on.
2. **Hand-over**: owner or founder chooses cleared files with a language while draft, in clarification or accepted; the PM marks each received; clarification, receipt and acceptance are shown separately. After acceptance a later change or replaced drawing waits for **Review this change**; members keep the accepted file, and the replaced file stays on record.
3. **Project screens**: Files from Sales on Project Files, Tracker and Work, with language; My Work banner for the PM; hardware-only projects have no creative task (tasks come from plan lines).
4. **Working files and submission** (task page): per task and language folders `Work/<task>/<en|ar>`; the Project Manager opens the project working folder once (a member is told so); **Submit for review** stores the exact chosen version as the review file, creates the output version, then the server copies the same version into the protected folder, reads it back and compares SHA-256 (`submitCloudExport`, `lib/actions/fileWorkspace.ts`). A working edit between choosing and submitting is refused and the person reselects; an edit after submitting changes nothing submitted. Evidence comes only from the server (`proj_pilot_submission_begin`, `proj_protected_copy_attest`, `proj_protected_copy_mark` are service-role only); `proj_pilot_approval_guard` blocks approval while the evidence is pending, changed or withdrawn. Approval is of the exact version, idempotent, and independent per language. A file linked to an approved output cannot be removed (`20270124000300`). Files over the limit stay in Microsoft and are listed, not submitted.
5. **Open limits.** The review file store accepts PDF, pictures, Office and text files up to 20 MB (`CRM_MAX_FILE_BYTES`); **video cannot be stored as the review file today**, so a video deliverable needs an owner decision (a Microsoft-held deliverable reference, or a wider type list). If an older version cannot be copied by Graph (`copy` takes the current content), the screen says why and the person reselects.

## 5. Microsoft foundation (off by default)

* **Switch.** `readM365Config` is off unless `M365_FILES_ENABLED=1` and all of `M365_TENANT_ID, M365_SITE_ID, M365_DRIVE_ID, M365_CLIENT_ID` are set, and a non-production environment (including Preview) needs a second explicit `M365_FILES_ENABLED_NONPROD=1`. The database repeats this: `file_integration_settings` (no client privilege) defaults to no row = off, and every function refuses while off. Privacy and reference protections do not depend on the switch. When off: zero cloud calls from every entry point (**simulated**, `service.test.ts`).
* **Schema** (`20270124000500`, state and server-attested evidence): `file_workspaces` (tenant, site, drive, root item bound to company and enquiry or project; `unique(scope_kind, scope_id)`; a second, different binding is refused), `file_item_refs` (one row per cloud item id, so the same item seen by Explorer sync and the web is one entry; task and language bound; state matched / unmatched / moved_out / missing), `proj_output_protected_copies` (write-once per output version; source and protected item and version ids; independently calculated SHA-256). An enquiry workspace follows the commercial rule (owner and authorities only); a project workspace follows project management. Tokens, temporary URLs and upload sessions are never stored.
* **Service** (`lib/m365/service.ts`, **simulated** against `FakeDrive`): `ensureWorkspace` (idempotent, lost answers repaired by name), `checkNow` (only the workspace root, paged, shortcuts and foreign-drive items excluded, reports the cloud observation time and unmatched names, never claims anything about unsynced local files, `incomplete` when it could not finish), `protectExport` (copies the chosen version, waits for completion, reads both byte streams and compares **SHA-256 calculated here**; queued is pending; a mismatch, oversize file, shortcut, foreign or outside item is unavailable; never overwrites; a double click or retry reuses), `verifyEvidence` (repeated at the decision; no fallback to the latest file). 300 MB and 1 GB are metadata-size simulations only; the pilot verifies at most 50 MB.
* **Adapter** (`lib/m365/graph.ts`, **stubbed fetch only**): scoped to one drive; Bearer token only to Graph, never to the copy monitor; refuses paging or monitor links that are not https on a Microsoft host; maps 429/503, 401/403, 404; never puts a token or URL in an error.

### Assumptions and blockers (all `Unverified tenant`)

* Intended permission: **Sites.Selected** on a single-tenant app registration of its own (not the mail app, no personal credentials), admin consent, an explicit grant on the one new private test site only. No tenant-wide access.
* `driveItem: copy` copies the item's **current** content; an exact older version cannot be copied that way. The adapter therefore refuses when the chosen version is no longer current (the fake double allows a chosen older version, so the "replace during copy" test proves the service's rule, not Microsoft's behaviour). If Microsoft cannot copy or the version content cannot be read as assumed, **submission stays pending/unavailable** and that action stays disabled; that is the blocker to confirm first.
* `cTag` is used as the version marker and `versions/{id}/content` for bytes; Graph `sha256Hash` is not relied on. Version ids, `remoteItem` for shortcuts, `@odata.nextLink`, the 202 + `Location` monitor and the monitor's `status` field are as documented but untested.
* Employee access to a link is checked by Microsoft under their own identity; the app permission is separate. **If removing a person in the OS leaves SharePoint access, that is a rollout blocker**: the owner must remove the SharePoint permission too (step in the checklist below). An offline copy cannot be recalled.
* Not built (by design): webhooks, background sync, permanent polling, a media relay, an editor, public or company-wide sharing, new subscriptions.


## 6. Marketing approval (contract only, no UI)

For the later Marketing Hub: **one final approval by either of the two designated people suffices**; record who decided, when, and the **exact revision** (protected copy version). No Project Manager substitution, no second signature, no automatic publishing. Client permission and publicity rights are separate fields. Existing project reviewer rules stay as they are. Nothing is built here.


## 7. Owner steps (local proof does not replace them)

Order: optional `crm_shared_sales_00_membership_readonly.sql` > migrations `20270124000300`, `…400`, `…500`, `…600` in file-name order > `crm_file_pilot_20_verify_readonly.sql` (every `check` row PASS) > deploy the web build. Microsoft stays off. Rollback: `crm_file_pilot_90_rollback.sql` (one transaction; refuses while pilot records exist). Rehearsed on a populated database by `crm-file-pilot-owner-packs.rls.test.ts`.

### One-page checklist for the later empty SharePoint test site (all `Unverified tenant`)

1. Create one new private site; confirm nothing existing, the founder's OneDrive and historical files are untouched. Record the library size.
2. Register a dedicated single-tenant app with **Sites.Selected**; admin consent; grant it write on **this site only**; read the grant back.
3. Set `M365_*` for one non-production environment and the second switch; leave production off. Confirm the app makes no call with the switch off.
4. Create a workspace from one fictional enquiry twice (double click): one folder. Rename and move it in Explorer; Check now reports truthfully.
5. Sync the library to a real Windows PC; save a video through Explorer sync and through the web: **one** entry. Interrupt an upload; reconnect; retry.
6. From a phone, open the working folder link and upload.
7. Direct-link denial: open a workspace link as a person without access (must be refused by Microsoft).
8. Sharing defaults: no anyone-links, no company-wide links; link creation disabled for the app.
9. Removal: remove an assigned person in the OS, then open the old link: if still open, add the SharePoint permission removal step and record it as a blocker.
10. Version replacement: replace the draft during and after submission; the reviewer opens the submitted version; confirm whether a chosen older version can be copied or the action must stay disabled.
11. Destination protection: edit or delete the protected copy as a normal user (must be refused or detected by the hash check).
12. Record all results as unverified-tenant evidence; do not enable production until independent QA passes.

## 8. Files

Migrations `supabase/migrations/20270124000{300,400,500,600}_*.sql`; owner packs `supabase/manual-sql/crm_shared_sales_00_membership_readonly.sql`, `crm_file_pilot_20_verify_readonly.sql`, `crm_file_pilot_90_rollback.sql`; tests `packages/rls-tests/test/{crm-shared-sales-visibility,crm-file-pilot-owner-packs,proj-file-reference-guard,crm-handover-inputs,file-workspace-foundation}.rls.test.ts`; web `apps/web/src/lib/m365/*`, `lib/actions/{fileWorkspace,fileRequests,handoverInputs}.ts`, `components/files`, `components/projects/{tasks/task-working-files,deliverables/evidence-panel,sales-inputs-panel,handover-inputs-list}.tsx`, Sales `file-checklist-*.tsx`; browser proof `apps/web/os-shell-checks/file-pilot-{run.sh,setup.mjs,flow.mjs,lib.mjs}`, local seed `packages/e2e-tests/local-stack/seed-file-pilot.sql`, test-only route `app/api/test/m365-cloud` (404 unless the local test adapter flag, no `VERCEL` and the secret header).
