# Tracker 2A + 2B: fast entry, bilingual content, client inputs and private media

> **Status: draft, on branch `claude/gifted-pasteur-vzfaf0` (from `main` `7e2da22`); not merged; migration `20270120000100` not applied to any hosted database.** This page is the shared record the four workstreams were built against. The lead (not a worker) owns this file, `lib/projects/delivery-plan/{os,os-data,entry-rules}.ts`, the migration, page wiring and the Map. It is completed with verification results at handoff.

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
| Named follow-up owner of an input | yes | no | may record receipt and feedback on THAT input | no | no |
| Other active member (`proj_can_view_details`) | yes | no | no | no | no |
| Summary-only company user, outsider | **no** (`Project not found`) | no | no | no | no |
Completed or archived project: every write refused (`proj_require_open_project`). A released requirement is never overwritten: its fields become a proposal (existing rule); the Sheet shows released rows read-only.

## 3. Database contract (migration `20270120000100_proj_tracker_entry_languages_inputs_media.sql`; tests `packages/rls-tests/test/proj-tracker-entry-languages-inputs-media.rls.test.ts`)

```
proj_dp_os_extras(p_project_id) -> OsExtras (see os.ts)
proj_dp_confirm_scope_links(p_project_id, p_groups jsonb [{item_id|null, title, technologies:[name]}], p_expected_rev int|null) -> {linked, existing, created_items, items:[{item_id,key,title}]}
proj_dp_set_line_language(p_line_id, 'en'|'ar'|null)      proj_dp_set_item_language(p_item_id, 'en'|'ar', p_applicable bool)
proj_dp_verify_line(p_line_id, p_verified bool, p_note)
proj_dp_save_input(p_project_id, p_input_id|null, p_fields jsonb{title,destination,format,responsible_kind,responsible_org,follow_up_owner_id,deadline,item_id,line_id}, p_expected_version, p_client_key)
proj_dp_receive_input(p_input_id, p_file_id|null, p_note, p_expected_version, p_client_key)     -- new received version; same key = no new version
proj_dp_decide_input(p_input_id, 'accepted'|'rejected'|'clarification'|'requested'|'not_needed', p_note, p_expected_version)
proj_dp_add_input_feedback(p_input_id, p_body, p_task_id|null, p_client_key)     proj_dp_remove_input(p_input_id)
proj_dp_link_file(p_project_id, 'item'|'line'|'input', p_target_id, p_file_id, 'reference'|'workshop_photo'|'install_evidence')   proj_dp_unlink_file(p_link_id)
```
Errors use the existing codes (`40001` stale version, `42501` not permitted, `P0002` not found, `23514` state, `22023` bad value) and `friendlyProjectError`.
