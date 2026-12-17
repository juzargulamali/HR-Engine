# Tracker 2A + 2B: fast entry, bilingual content, client inputs and private media

> **Status: draft pull request, not merged; migration `20270120000400` NOT applied to any hosted database (nothing hosted was run or changed by Claude).** Branch `claude/gifted-pasteur-vzfaf0`, first from `main` `7e2da22` (#123); current `main` (with merged #124, `e6610e2`) has been merged into the branch with a normal merge commit. The migration was renumbered from `20270120000100` to `20270120000400` (install-order row 59) because #124 used 20270120000100 to 20270120000300 (rows 56 to 58). Verified locally on fictional data only (section 8). Four facts are kept apart: merged (not merged), required CI on the exact head (see the draft PR), hosted database result (none), Production (not verified). The lead owns this file, the shared types, the migration, the page wiring and the Map.

## 1. One record model (what covers each requirement, and what was missing)

| Requirement | Existing record that covers it (path) | What was missing, and where it is now stored |
|---|---|---|
| Activation, requirement, version, release | `proj_dp_items`, `proj_dp_lines` (`version`), `proj_dp_save_item/line`, `proj_dp_release`; `20261231000100`, `20270104000100` | nothing |
| Accepted handover technologies | `proj_project_details.technologies`; `proj_dp_items.source_key` (`tech:<name>`); `proj_dp_seed_scope` | several technologies under ONE activation, confirmed once: `proj_trk_scope_links` + `proj_dp_confirm_scope_links` |
| Quick add, Excel, whole-batch refusal | `proj_dp_add_lines` (same name = same line), `proj_dp_apply_import` (expected plan `rev`), `lib/projects/delivery-plan/excel/*` | nothing in the database |
| Moodboard to device test | `proj_dp_add_sequence` (a chain of lines, one task each), `proj_set_task_output`, `proj_submit_task_output`, `proj_decide_task_output`, `proj_deliverables_register` (`20270106000100`) | nothing: **English and Arabic are separate requirements, each with its own task, output versions and decisions**, so reopening one cannot touch the other |
| Which language a requirement is; an unused language | nothing | `proj_trk_line_ext.language`; `proj_trk_item_langs` (explicit not applicable) |
| "Verified" apart from "approved" | task status, version status | `proj_trk_line_ext.verified_*` via `proj_dp_verify_line` |
| Client / agency / internal input | nothing | `proj_trk_inputs`, `proj_trk_input_events` |
| Files, private upload | `proj_files`, `proj_create_upload_intent`, `proj_register_uploaded_file`, `proj_file_usable`, `lib/actions/projectsFiles.ts` | several authorised links from one stored file: `proj_trk_file_links` (ids only, never a URL) |

Everything new is read through ONE function, `proj_dp_os_extras(project)` (`lib/projects/delivery-plan/os-data.ts`, types and rules in `os.ts`). The plan function is unchanged.

## 2. Permission model (one, enforced in the database; the UI only decides which controls to draw)

| Person | Reads plan and extras | Edits a draft requirement | Requests / decides an input | Links a file | Confirms handover grouping |
|---|---|---|---|---|---|
| Project Manager, temporary leader, founder (`proj_can_manage`) | yes | all sections | yes | yes (restricted files too) | yes |
| Section delegate (`proj_dp_can_edit_section`) | yes | their section only | create / receive / decide: yes (any delegate) | lines of their section, activations, inputs | no |
| Named follow-up owner of an input | yes | no | may record receipt and feedback on THAT input only (`proj_dp_receive_input`, `proj_dp_add_input_feedback` require explicit true: manager or any delegate, or a non-null matching follow-up owner; an unassigned input is NOT open to ordinary members) | no | no |
| Other active member (`proj_can_view_details`) | yes | no | no | no | no |
| Summary-only company user, outsider | **no** (`Project not found`) | no | no | no | no |
Completed or archived project: every write refused (`proj_require_open_project`). A released requirement is never overwritten: its fields become a proposal (existing rule); the Sheet shows released rows read-only.

## 3. Database contract (migration `20270120000400_proj_tracker_entry_languages_inputs_media.sql`; tests `packages/rls-tests/test/proj-tracker-entry-languages-inputs-media.rls.test.ts`)

```
proj_dp_os_extras(p_project_id) -> OsExtras (see os.ts)
proj_dp_confirm_scope_links(p_project_id, p_groups jsonb [{item_id|null, title, technologies:[name]}], p_expected_rev int|null) -> {linked, existing, created_items, items:[{item_id,key,title}]}
proj_dp_set_line_language(p_line_id, 'en'|'ar'|null, p_expected text default '*')      proj_dp_set_item_language(p_item_id, 'en'|'ar', p_applicable bool)
proj_dp_verify_line(p_line_id, p_verified bool, p_note)
proj_dp_save_input(p_project_id, p_input_id|null, p_fields jsonb{title,destination,format,responsible_kind,responsible_org,follow_up_owner_id,deadline,item_id,line_id}, p_expected_version, p_client_key)
proj_dp_receive_input(p_input_id, p_file_id|null, p_note, p_expected_version, p_client_key)     -- new received version; same key = no new version
proj_dp_decide_input(p_input_id, 'accepted'|'rejected'|'clarification'|'requested'|'not_needed', p_note, p_expected_version)
proj_dp_add_input_feedback(p_input_id, p_body, p_task_id|null, p_client_key)     proj_dp_remove_input(p_input_id)
proj_dp_link_file(p_project_id, 'item'|'line'|'input', p_target_id, p_file_id, 'reference'|'workshop_photo'|'install_evidence')   proj_dp_unlink_file(p_link_id)
```
**Corrections after review (this pass).** (1) `proj_trk_inputs` and `proj_trk_input_events` have no select policy and no grant: file ids are never directly readable; `proj_dp_os_extras` is the only reader and emits `file_hidden` for a file the person may not open. (2) A receipt carries its own file: a note-only version stores no file (`received_file_id` is set to the file given, or null); the earlier version keeps its file in its `received` event, and the UI offers each receipt's file through the existing private preview (`receipt-file-<version>`). (3) `p_expected` on `proj_dp_set_line_language`: `'*'` = unchecked (default); otherwise the language the caller saw (`''` = none); a different current language is refused with `40001`, a same-value retry answers `unchanged` first. Released requirements (including first-time tagging) are the Project Manager's to label; a change on a requirement with approved work is refused (`23514`, raise a correction); every change is logged. (4) `proj_dp_verify_line`: withdrawing is the Project Manager's only; a verification is stale (`verified_stale` in extras) when an output version was attached or decided after `verified_at`, and then reads as not verified for the new version and can be verified again, the earlier verification staying in history. (5) The Sheet and the language form send the language they showed and compare it first (a stale language save is answered at once, because PostgREST can retry `40001` for a long time; the database stays the last word). (6) The Sheet asks before a link to another view drops staged edits. (7) A file that uploaded but could not be linked keeps its id: the retry only links (one stored object, one link).

**Focused fixes (second correction pass).** (8) *Sheet Add row and bilingual names.* `proj_dp_add_lines` (via `proj_dp_save_line`) treats the same name, ignoring case and spaces, in the same activation and section as the same requirement and returns the existing one without applying the other fields. Reproduced on head `3ff0345e`: a second "launch VIDEO" in Arabic with other notes came back as the English requirement, which was then retagged Arabic and kept its old notes, and the row reported saved. Now `applySheetEdits` checks each new row against the plan first: an identical row is an exact retry (`existing`, no database call); a row that differs (language, quantity, notes, owner, dates) is refused as `invalid` with an actionable message that suggests distinct names and keeps the typed values; a later row in the same save is judged against the first (identical = same requirement, different = refused); language is set only on rows that were actually created (`p_expected` empty), and if the database reports a name that appeared meanwhile no language is set from there and the row says so. The paste confirm also passes `p_expected` empty. (9) *Draft grouping removed and grouped again.* `proj_dp_remove_item` soft-removes the activation but left `proj_trk_scope_links` pointing at it, so regrouping failed with "already grouped under another activation" (reproduced), the seed counted the technology as grouped and the readback showed it unmatched. A link counts only while its activation is live: `proj_dp_confirm_scope_links` ignores links to removed activations, re-points the same link row (one row per technology, never two) and `proj_dp_seed_scope` treats such a technology as not grouped. Live ownership, the manager-only rule, the release lock on removal and the soft-removed activation in history are unchanged. Order matters: if the bring-in seed runs between the removal and the regroup it creates a standalone activation for each such technology (its own activation, by design); grouping them then needs the manager to choose that activation or remove it.

Errors use the existing codes (`40001` stale version, `42501` not permitted, `P0002` not found, `23514` state, `22023` bad value) and `friendlyProjectError`.

## 4. Screens and controls (every one reachable from `/projects/[id]/delivery`; staff only, inside the project's own access)

| Screen / control | Where | What it does | Permission (enforced in) | Code |
|---|---|---|---|---|
| **Accepted handover** panel (select technologies, New activation / Existing activation, Review grouping, Confirm grouping) | Tracker, above the list, when the accepted handover lists technologies | Groups several accepted technologies under ONE activation (new, or an existing one). Preview names what will be linked; confirming again changes nothing. Technologies already grouped no longer appear in "Bring in accepted technologies" | Project Manager, temporary leader, founder (`proj_dp_confirm_scope_links`) | `components/projects/delivery/handover/handover-links.tsx`, `lib/actions/projectsScopeLinks.ts` |
| **Copy structure** (per activation) | Activation header | Duplicates an activation's requirements (names and types, not dates, owners, files, tasks or inputs) as a draft; the dialog lists what is and is not copied; a retry makes no second copy | Manager (`proj_dp_save_item`: delegates cannot) | `handover/duplicate-activation-dialog.tsx`, `lib/actions/projectsDuplicate.ts` |
| **Quick add, Paste from a spreadsheet** | Activation, Quick add | Paste cells; header row optional; columns Requirement, Quantity, Section, Supply, Notes, **Language**, Assigned to, Start, Needed by; Preview counts new / already in the plan / repeated / cannot use / not allowed and writes nothing; Confirm adds only the new ones; a second paste adds nothing | Same as Add requirement (manager, or the section's delegate) | `handover/quick-add-paste-panel.tsx`, `lib/projects/delivery-plan/excel/paste-plan.ts`, `lib/actions/projectsQuickAddPaste.ts` |
| **Sheet** (view `?view=sheet`, Views menu) | Tracker | One row per requirement; tabs Hardware, Content, Apps, Engineering & integration, Site work; edit cells, fill down, paste, Undo/Redo/Discard, one Save; each edit saves as saved, conflict (kept, with both values), protected (released), invalid, denied or error; phone: cards below 768 px. Filters All, Mine, Needs attention, Hardware, Arabic, Client inputs act per row | Cells editable only for draft requirements the person may edit; released rows are read-only | `components/projects/delivery/sheet/*`, `lib/projects/delivery-plan/sheet/*`, `lib/actions/projectsSheet.ts` (calls the existing `proj_dp_save_line`/`proj_dp_save_item`, no new write path) |
| **Filters Arabic, Client inputs, Hardware** | Tracker chips and Sheet chips; deep link `?show=arabic|inputs|hardware` | Same facts in both views (an activation with any Arabic requirement, any open input, any live hardware requirement) | Readers of the plan | `lib/projects/delivery-plan/tracker.ts`, `sheet/sheet-model.ts` |
| **Languages** (per activation) | Open activation | An English and an Arabic track, each requirement with five facts (received, produced, submitted, approved, verified), Set language, Mark verified (device test), Withdraw verification, Request revision. Not applicable languages are explicit | Set language / verify: manager or the section's delegate; verify withdrawn by the manager | `creative/language-tracks.tsx`, `lib/actions/projectsLanguages.ts` |
| **Client inputs** (view `?view=inputs`, and per activation) | Views menu | Request input, Edit, Record received (file and/or note, becomes a new received version), Decide (accept, reject with reason, ask a question, **Reopen: ask for it again**, not needed), Add feedback, Remove. One record from request to decision; each says what is missing and who acts next | Manager or any section delegate; the named follow-up owner may receive and give feedback on that input | `inputs/inputs-panel.tsx`, `lib/actions/projectsInputs.ts` |
| **Files** control (activation, requirement, input) | Panels above | Choose an existing project file or Upload here (signed upload to the existing private bucket), role reference / workshop photo / install evidence; a preview opens a 60-second signed link only after access is checked; one stored file can be linked in several places | Link: manager, or the delegate of the section; read: `proj_file_usable` (restricted files never listed or named to others) | `media/file-attachments.tsx`, `media/file-preview-dialog.tsx`, `lib/actions/projectsMedia.ts`, `lib/projects/media.ts` |
| **Excel export / import** | Excel menu | Export carries the same identities; Language is export-only (Excel import cannot set a language); whole-batch refusal unchanged | Unchanged | `lib/projects/delivery-plan/excel/*`, `app/api/projects/[id]/delivery-plan/export/route.ts` |

Read failure: when `proj_dp_os_extras` cannot be read the Tracker still loads and shows "could not load" (`data-testid="dp-extras-failed"`), never an empty Languages, inputs or files list (`app/(app)/projects/[id]/delivery/page.tsx`, `os-data.ts` states ok / not_installed / denied / error).

## 5. Workflow, end to end (the fictional acceptance activation)

1. Accepted handover lists LED wall x 2, Media player x 2, Kiosk x 1, Speaker x 1. The manager groups the first two under **Screen 1** and the others under **Screen 2** (two confirmations, four links, two activations, no duplicate on retry).
2. Paste eight rows into Screen 1 (three English and three Arabic videos with the Language column, the agency logo pack, the fabrication photo in Site work): preview writes nothing, confirm adds eight, a second paste says eight already in the plan.
3. In the Sheet the manager changes one allowed draft field (ready-by) and saves once; a second session's change makes the next save a conflict that keeps both values.
4. Release; English and Arabic videos are separate tasks. English output approved; Arabic output decided "changes requested": English stays approved, Arabic shows its own revision.
5. Missing agency asset: Request input, Record received (v1), Decide: reject with reason, **Reopen** (asked again): one record, four history events, no second record.
6. Filters Arabic, Client inputs, Hardware give the same activations in Tracker and Sheet. Reload, export and a repeated grouping change no counts or identities.

## 6. Permission matrix (checked by the browser flow and the database tests)

| Person | See plan and extras | Group handover | Sheet edit draft | Hardware edit | Languages / inputs / files | Direct server call outside role |
|---|---|---|---|---|---|---|
| Project Manager (`mgr@`) | yes | yes | yes | yes | yes | n/a |
| Section delegate Content (`hr@`) | yes | refused | Content | **refused** | Content | grouping and Hardware refused with the existing messages |
| Active member, no delegation (`lead@`) | yes | no | no | no | no | refused (database tests) |
| Summary-only person (`hr1@`), outsider (`emp@`) | **no** ("You do not have Projects access" / Project not found) | refused | refused | refused | refused | `proj_dp_os_extras`, language, input and file link all refused |
| Any role on a completed project | read | refused | refused | refused | refused | refused (`proj_require_open_project`) |

A released requirement is read-only in the Sheet (no edit is staged). The existing Delivery Plan still lets the manager change a released requirement through its own Correction path (`proj_dp_save_line` propagates released changes); that behaviour is unchanged and is NOT blocked by this work.

## 7. Files touched and behaviour limits recorded by the workers

* Step names carry the language (e.g. "Launch video (Arabic)"); the revision request uses the existing `proj_set_task_status` / `proj_decide_task_output` with a language guard, so there is no second approval system.
* Delegates cannot Copy structure (`proj_dp_save_item` is manager-only). Excel import cannot set Language. Copy retry uses name + attempt counter. Sheet edits not yet saved are lost on navigation (a leave warning is shown).
* `proj_dp_*` rpc names are cast `as never` in the actions because the generated database types do not yet include them (regenerate when the migration is applied).
* A preview click reads the whole `proj_dp_os_extras` to check the link (Worker D's note); a lighter `proj_dp_file_is_linked` is a possible later optimisation, not done.

## 8. Verification (local only, fictional data, disposable database; nothing hosted)

| What | Result | Evidence |
|---|---|---|
| Migration + RLS tests (new) | 21 + 18 media + 4 owner-pack tests pass | `packages/rls-tests/test/proj-tracker-*.rls.test.ts` |
| Owner pack: ordered preflight, preservation, install twice, verify (12 rows), rollback refused with data, rollback twice, reinstall | pass | `proj-tracker-entry-owner-pack.rls.test.ts`, `supabase/manual-sql/proj_tracker_entry_*` |
| Existing Delivery Plan / plan R1 / quick add / phase 2 deliverables RLS suites | pass after renaming the new tables to `proj_trk_*` (older owner packs count `proj_dp_%` tables) | local run |
| Web unit and rendered tests, lint, typecheck, production build | see the draft PR for the final head | local run, CI |
| New browser flow `os-shell-checks/project-tracker-2a2b-flow.mjs` (23 steps: handover, paste, Sheet edit and conflict, release and languages, input cycle, filters, retry/export, delegate, outsider, protected release, read failure, completed project, layout at 360/390/768/1366 in both themes, phone cards, keyboard) | 23 passed | local stack, production build |
| Existing `project-tracker-flow.mjs` (six-row populated baseline and old links) | 25 passed | same build |

Second-pass results (local, merged tree, Stage C): lint, typecheck clean; web 435 files / 4993 tests; full RLS 115 files / 2901 passed, 4 skipped (the grouping test is new); `project-tracker-2a2b-flow.mjs` 35 steps passed (adds Add row clash, remove and regroup through the screen, decoded private preview image 24x16, Promo pair release, expected output, submission, English approval and Arabic revision through staff controls); `project-tracker-flow.mjs` (populated six-row baseline, 1366x900) 25 passed. One Sheet unit test was timing-dependent (it clicked Save while Save was still disabled from the first call); fixed by waiting for the button to enable (6 consecutive passes). Earlier corrected-pass results (local, on the merge of `main` with #124 and Stage C): lint and typecheck clean; web 435 files / 4989 tests; full `npm run test:rls` 115 files / 2900 passed, 4 skipped; browser flow `project-tracker-2a2b-flow.mjs` now 32 steps (adds: private upload through the screen with the local storage stand-in, receipts v1 file then note-only v2 with the right preview, reader and owner and manager controls, Arabic re-verification after a replacement version, two-tab language conflict, staged-edit leave warning, Excel export contents then edited-workbook preview, stale refusal and retry with identical ids and counts, phone touch save and reload, real Tab, arrows and Escape) 32 passed; `project-tracker-flow.mjs` 25 passed. The upload used the gateway's in-memory storage stand-in, not Supabase Storage.

Not verified (labelled `Unverified`): hosted database, Vercel Preview signed in, a real phone, screen reader, real Supabase Storage, request-count comparison against the old Tracker (not repeated: the Tracker adds one bounded `proj_dp_os_extras` read, and the register and files reads only when needed).

## 9. Independent review (one reviewer, final diff, material issues only) and what was done

Fixed after the review: (1) a Sheet row with several staged edits no longer reports a false conflict on its own retry (`lib/actions/projectsSheet.ts`); (2) `proj_dp_confirm_scope_links` now refuses a retry that names the same technologies under a different new title instead of creating an empty second activation (migration edited before any apply; new database test).

Review notes (accepted, low): a delegate of another section sees "Mark not applicable" (the database refuses unless Content is theirs); Sheet leave warning covers link clicks, not Back or router pushes. The lock-order item below stays deferred.

Open, accepted for owner decision (`Unverified` as a risk, not fixed here): **(a)** [closed in the correction pass: the language is now compared atomically, see section 3]; **(b)** the input functions lock the input row and then the project while `proj_dp_save_input` locks the project first, so two simultaneous calls on one input could abort one with a deadlock error (no data is lost; the person retries); **(c)** [closed in the correction pass: no direct read of inputs or events]. Also observed locally: PostgREST (v12.2.3 stand-in) never answers a function that raises `40001`; the app bounds such calls (`lib/supabase/server.ts`), and hosted behaviour is `Unverified`.
