# Commercial access and the Sales to Projects file pilot

Status: **draft PR, local proof only** (branch `claude/m365-sales-projects-pilot`, from `main` `b5fb2d10`). Migrations `20270124000100` to `20270124000500` (install-order rows 80 to 84; rows 77 to 79 are reserved for PR #131). Hosted database: **not applied, nothing run**. Production: **not verified**. Microsoft: **nothing contacted; every Microsoft behaviour is `Unverified`** (the Microsoft documentation host was not reachable from the build environment and no tenant was used). Pilot readiness: **not claimed**; independent QA and the owner's Microsoft tests come first.

Four facts, kept apart: merged (no), required CI on the exact head (see the pull request), hosted database (not applied), Production (not verified).

Labels used below: **real local** = observed on a disposable PostgreSQL 16 with the real migrations and the normal app role; **simulated** = the in-memory cloud double or a stubbed `fetch`; **unverified tenant** = needs the owner's later empty test site.

## 1. Who may read an enquiry's commercial detail (decision of the owner, as built)

Only the **current owner** of that enquiry, and the **two people the owner designates** per company (`crm_commercial_authorities`, user ids only, provisioned by the owner with `supabase/manual-sql/crm_commercial_10_provision_authorities.sql`). Each must also hold an **active founder grant and an active profile**: a removed or deactivated person loses it on the next check. There is no implicit exception for a manager, Project Manager, Finance, administrator, uploader, previous owner, or "all Sales". A third founder is **not** enough (a founder grant alone can be handed out by any founder, so it cannot be the two-person rule; `crm_company_grants` is untouched and no role is added or changed).

What is commercial (enforced by the database, not by hiding a button; `supabase/migrations/20270124000200_commercial_access_enforcement.sql`):

* the columns `value, budget_note, payment_terms, evidence_type, evidence_reference, evidence_date` of `crm_opportunities` (column privileges withdrawn from the API roles; read only through the owner-run view `crm_opportunity_commercial`; `crm_apply_commercial_column_privileges()` fails closed for later columns);
* the tables `crm_files, crm_proposals, crm_approvals, crm_closures, crm_zoho_references, crm_quotations, crm_quotation_snapshots, crm_estimate_sends, crm_quotation_sections, crm_quotation_lines`;
* timeline events of kinds `value_changed, won, details_changed, approval, proposal, file`; the audit log (designated authorities only);
* the enquiry list: value, totals and the "unvalued" count cover only rows the viewer may see; hidden rows are counted as "restricted", never as zero or "not set".

Operational information stays company-wide (title, stage, owner, dates, client, technologies, follow-ups, activities, availability). Financial formulas and unrelated Finance entitlements are unchanged.

**Ownership.** Nobody can make themselves the owner unless they are an authority (`crm_owner_change_guard`); assigning to a colleague still works (existing `assign_owner`), so collusion through a colleague is **logged, not prevented**. After a change the previous owner loses commercial access at the next query. The migration **refuses to apply** while a company with Sales grants has no designated authority (so there is no lock-out and no silent gap).

**Files.** `crm_files_commercial_guard` refuses attaching a file to an enquiry the caller may not read commercially. Existing files stay private (nothing is reclassified in bulk).

### Before and after (real local; fictional people; `packages/rls-tests/test/crm-commercial-access.rls.test.ts`)

The same fixtures were probed on a database without the two migrations ("before", reproducing the gap at `b5fb2d10`) and with them ("after"). Cells show `before` or `before → after` (counts of rows visible, or allowed / refused).

| Probe | authority 1 | authority 2 | 3rd founder | owner | peer | former owner | inactive | PM | other co. | anon |
|---|---|---|---|---|---|---|---|---|---|---|
| enquiry row (title, stage) | 1 | 1 | 1 | 1 | 1 | 1 | 0 | 0 | 0 | denied |
| value | 1 | 1 | 1 → **0** | 1 | 1 → **0** | 1 → **0** | 0 | 0 | 0 | denied |
| value, direct table read | 1 → **denied** | 1 → **denied** | 1 → **denied** | 1 → **denied** | 1 → **denied** | 1 → **denied** | 0 → **denied** | 0 → **denied** | 0 → **denied** | denied |
| PO / evidence reference | 1 | 1 | 1 → **0** | 1 | 1 → **0** | 1 → **0** | 0 | 0 | 0 | denied |
| files | 1 | 1 | 1 → **0** | 1 | 1 → **0** | 1 → **0** | 0 | 0 | 0 | denied |
| proposals | 1 | 1 | 1 → **0** | 1 | 1 → **0** | 1 → **0** | 0 | 0 | 0 | denied |
| estimate header | 1 | 1 | 1 → **0** | 1 | 1 → **0** | 1 → **0** | 0 | 0 | 0 | denied |
| estimate lines (prices) | 1 | 1 | 1 → **0** | 1 | 1 → **0** | 1 → **0** | 0 | 0 | 0 | denied |
| estimate snapshot | 1 | 1 | 1 → **0** | 1 | 1 → **0** | 1 → **0** | 0 | 0 | 0 | denied |
| closure / payment (Zoho) | 1 | 1 | 1 → **0** | 1 | 1 → **0** | 1 → **0** | 0 | 0 | 0 | denied |
| closures | 1 | 1 | 1 → **0** | 1 | 1 → **0** | 1 → **0** | 0 | 0 | 0 | denied |
| timeline: value events | 3 | 3 | 3 → **0** | 3 | 3 → **0** | 3 → **0** | 0 | 0 | 0 | denied |
| timeline: stage events | 1 | 1 | 1 | 1 | 1 | 1 | 0 | 0 | 0 | denied |
| audit log | 26 | 26 | 26 → **0** | 0 | 0 | 0 | 0 | 0 | 0 | denied |
| estimate PDF export | allowed | allowed | allowed → **refused** | allowed | allowed → **refused** | allowed → **refused** | refused | refused | refused | refused |
| attach a file to the enquiry | allowed | allowed | allowed → **refused** | allowed | allowed → **refused** | allowed → **refused** | refused | refused | refused | refused |

Positive controls: the owner and both authorities keep full access in every row. "value, direct table read" is refused for everyone after the change by design (the view is the door).

## 2. Residual and independent legacy exposures (block rollout where noted)

* **Free text is not covered by row rules**: activity notes, follow-up titles, scope, exclusions, enquiry notes, Chat, and handover text can carry prices typed by staff. Not changed; if a protected enquiry's price is typed there it is visible to those who can read that text. Owner decision.
* A non-authority founder or an `assign_owner` delegate can still call write functions gated by `crm_require_owner_or_founder`; reads are gated, some writes are not. Residual.
* JARVIS `budget_note` writes stay allowlisted for the owner and founder; JARVIS reads of value and budget now go through the view (null for others) and no other JARVIS read selects a commercial column (`apps/web/src/lib/jarvis/sales/projection.ts`).
* A signed link already issued (60 seconds) and a file already downloaded cannot be recalled.
* Storage: the `crm-files` and `proj-files` buckets have no storage-level active-session policy; the app checks the database row first, then signs. Residual.
* Projects side `proj_scope_change_commercial` / `view_commercial` was **not** re-verified here.
* `crm_reopen_opportunity` by someone who is not an authority fails when the previous owner lost access (self-owner guard). Intended, noted.
* Rollout blocker: the enforcement migration must not be applied before the provisioning pack has run (it refuses). The rollback pack **widens access** and is guarded.

**Independent read-only review (a separate agent given the code, not my conclusions; real local).** Held: no peer, unlisted founder, PM, member, inactive, former owner, other company or anon read commercial columns, files, proposals, quotations, closure, audit or hidden timeline kinds. Fixed after it: the rollback pack now runs in one transaction (an unconfirmed run changes nothing) and drops the correctly named upload-intent trigger; a cloud folder can be the root of one workspace only; an item of another task is never overwritten; receipt needs the PM viewer role; the service asks the database switch before any cloud call and refuses a protected folder outside the workspace. **Still open, not fixed here:** (a) assigning an enquiry to a colleague by a non-authority founder or `assign_owner` delegate gives that colleague access, and `crm_require_owner_or_founder` still lets such a founder write (reads are gated, some writes are not); (b) `crm_quote_content_hash` is an existence/change oracle for a proposal id held by a peer; (c) the new definer functions use `search_path = public` without `pg_temp` (reachable only by a raw SQL session as the API role); (d) `crm_opportunity_commercial` is not `security_barrier`; (e) the database does not check that a protected copy's source item and hash were server-verified (only the TypeScript path does), and nothing requires evidence for an approval yet: these matter once screens call the service; (f) Graph adapter: `redirect: follow` without a host check on version content, whole-body buffering when `Content-Length` is absent, and `cTag` is used as version id while `listVersions` returns real ids (fails closed, must be reconciled against the real service); (g) a handover input can be chosen if its purpose is `brief` or `other` even when it is also a proposal's file (the owner confirms the audience), and no choice is possible after acceptance.

## 3. The file reference guard (Projects)

`20270124000300_proj_file_reference_guard.sql`. Before: `proj_remove_file` refused only an active completion's evidence; a file used as a task output version (file or snapshot), a Tracker attachment, a received client input, an input event or a plan item picture could be soft-deleted and its object then deleted. Now: a trigger on `proj_files` refuses setting `deleted_at` while any such reference exists (so the RPC, any direct call and any later function are covered, and it runs before the action deletes bytes), and `FOR SHARE` lock triggers on the six referencing tables make an attach racing a removal lose or win, never both. Removing one association leaves other uses; an unreferenced draft still removes; historical rows that already point at a removed file are not rewritten or backfilled. Test: `proj-file-reference-guard.rls.test.ts` (real local, including a 5-round race).

## 4. The staff journey as built, and what is not built

Built (real local database tests plus unit tests):

1. **Sales > enquiry > Handover > "Files for delivery"** (owner and authorities only): nothing is chosen by default; a file needs its own audience confirmation ("safe for everyone assigned to the project"); a priced order, quotation, proposal, authorising email, a link or a non-PDF/picture is refused by the database. The receiving people are shown. A changed drawing is a new file and needs a new choice. Withdrawing stops new access at once. Chosen only while the handover is a draft or waiting for clarification. (`20270124000400_handover_inputs.sql`, `crm_handover_inputs`, functions `crm_handover_select_input`, `crm_handover_withdraw_input`.)
2. **Projects > Handovers**: the assigned PM sees "Files from Sales" (preview and Open), can ask for clarification (existing flow), and records **receipt per file** separately from accepting. After acceptance every active project member, in any department, can read them. A crew-only person, an outsider and a peer cannot. The signed link is issued only after `proj_handover_input_access` allows that exact input. A removed file shows as "File no longer available", never as empty.
3. Existing project members already read the project's non-restricted working files across departments (`proj_files_select`, unchanged); the new test shows a crew-only assignment gains no browsing.

**Not built in this draft (each needs its own work):** the Sales > Files checklist with Microsoft folder controls, the Tracker/My Work screens listing accepted inputs and the working-folder path, Submit for review with a protected copy, and the Deliverables v1/v2 exact-revision screens. What exists for them is the database foundation (`20270124000500`), the server-side service and adapter (`apps/web/src/lib/m365`), and their tests. No screen calls Microsoft. No connected browser flow was run (the local stack has no auth/PostgREST/storage layer here).

## 5. Microsoft foundation (off by default)

* **Switch.** `readM365Config` is off unless `M365_FILES_ENABLED=1` and all of `M365_TENANT_ID, M365_SITE_ID, M365_DRIVE_ID, M365_CLIENT_ID` are set, and a non-production environment (including Preview) needs a second explicit `M365_FILES_ENABLED_NONPROD=1`. The database repeats this: `file_integration_settings` (no client privilege) defaults to no row = off, and every function refuses while off. Privacy and reference protections do not depend on the switch. When off: zero cloud calls from every entry point (**simulated**, `service.test.ts`).
* **Schema** (`20270124000500`): `file_workspaces` (tenant, site, drive, root item bound to company and enquiry or project; `unique(scope_kind, scope_id)`; a second, different binding is refused), `file_item_refs` (one row per cloud item id, so the same item seen by Explorer sync and the web is one entry; task and language bound; state matched / unmatched / moved_out / missing), `proj_output_protected_copies` (write-once per output version; source and protected item and version ids; independently calculated SHA-256). An enquiry workspace follows the commercial rule (owner and authorities only); a project workspace follows project management. Tokens, temporary URLs and upload sessions are never stored.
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

Order: preflight (`crm_commercial_00_preflight_readonly.sql`) > migration `20270124000100` > **provision the two authorities** (`crm_commercial_10_provision_authorities.sql`, edit the two emails) > migration `20270124000200` (refuses without it) > `…300` > `…400` > `…500` > `crm_commercial_20_verify_readonly.sql` (every row PASS) > `crm_commercial_05_preservation_check_readonly.sql` compared with the preflight. Deploy the web build **after** the migrations (the new build reads the commercial view; an old build against the new database fails closed on the withdrawn columns). Rollback: `crm_commercial_90_rollback.sql` (guarded, **widens access**, needs `YES-WIDEN-ACCESS`). All packs were rehearsed on a populated disposable database (`crm-commercial-owner-packs.rls.test.ts`, real local).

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

Migrations `supabase/migrations/20270124000{100,200,300,400,500}_*.sql`; owner packs `supabase/manual-sql/crm_commercial_*`; tests `packages/rls-tests/test/{crm-commercial-access,crm-commercial-owner-packs,proj-file-reference-guard,crm-handover-inputs,file-workspace-foundation}.rls.test.ts`; web `apps/web/src/lib/{crm/commercial.ts,m365,actions/handoverInputs.ts,projects/handover-inputs-data.ts}`, `components/projects/handover-inputs-*.tsx`, the Sales and Projects handover pages, the restricted panels under `app/(app)/sales/opportunities/[id]/`.
