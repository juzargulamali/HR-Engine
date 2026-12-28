# Sales & CRM action catalogue

Status: built from the code at `main` `d4a9dc325dc669990e146ebb15eeb0cc3d2c11d4` (`../README.md` stamp row "Sales & CRM app map completed"). **Code read only; nothing was run** (no app, database or hosted project), **except** the three entries changed on 2026-11-08 by the write-rules fixes (`sales.zoho.save_references`, `sales.proposal.supersede`, `sales.enquiry.mark_won`: migration `20261222000100`, **applied on hosted V2 per the owner (owner-run verification, owner-reported 2026-11-09)**, guide `../../sales-crm-write-rules-deployment.md`; exercised on a throwaway local database and the local-stack walk-through). This is a lookup table of every Sales & CRM action that changes data, advances a workflow or communicates outside the system, so a person or an AI worker can decide what an action does before anyone does it. The per-screen references are linked from each entry's "Reached through" line; the screen-by-screen index is [`sales-coverage-index.md`](./sales-coverage-index.md). Conventions as in `../README.md`: every claim cites a source; `Unverified` marks what code reading could not confirm.

## 0. What this catalogue is NOT (read first)

* **Availability as a UI action does not make something an approved tool for an AI worker.** A button or form existing in the app only means a person can press it. Whether a worker may take the action, on which record, for whom, is decided by the people who own the process; this catalogue records what the action does and what it needs, not that it is allowed to be automated.
* **A documented database function is NOT automatically an approved tool.** Every function named here is `SECURITY DEFINER` and is reached through an app server action with the signed-in person's own session. Nothing in this file authorises calling a function directly, from SQL, or with a service key.
* **Internal helper functions** (definer helpers, triggers, guards, cron and service-role functions) are listed separately in section 6 ("Internal functions (not tools)"). **No worker should call them directly.**
* Hosted data: this map describes the code. It says nothing about hosted records, and a worker must not use hosted data or hosted accounts for any action here without the owner's explicit instruction (`CLAUDE.md` boundaries).

## 1. Worker rules

1. **Read before write.** Open the record (enquiry page, account page, estimate page) and note its stage, status and `version` before any action.
2. **One action at a time**, then verify (the "Verify" field) before the next.
3. **Never act on a record in a state not listed under "Starting states".** If the state is not listed, stop.
4. **Stop and ask** when the STOP flag says so, when a required input is not given to you by a person, or when anything is ambiguous (two similar organisations, two enquiries that may be duplicates, a date you had to guess).
5. **Never retry a non-idempotent action without first reading the state.** After an ambiguous failure (timeout, "could not save", page error), read the record; act again only if the change is not there. "Duplicate risk" actions create another row every time.
6. **Never call internal functions** (section 6) or any `crm_*`, `proj_*` function directly.
7. **Never use hosted data** (Production or V2) unless the owner has said so for that task; never create test data in Production.
8. **Report what changed and how it was verified**: record id or reference, the field or row, the screen or read you used, the result.
9. Do not let a read-only export (section 5) leave the people who are allowed to see it; exports contain names, contacts and values.

## 2. How to read an entry

Fields: (1) action name, server action and where it is reached; (2) record and how it is identified; (3) required inputs; (4) permissions and who is refused; (5) starting states and what refuses otherwise; (6) what changes; (7) side effects; (8) how to verify; (9) STOP flag and who approves; (10) retry safety; (11) surface (**UI** = button or form that calls a server action which calls the database function; **Both** = also reachable as the same internal function; every entry here is "UI action over a DB function" unless stated).

Shared meanings:
* **Version check**: the app compares `expectedVersion` with `crm_opportunities.version` (`staleMessage`, `apps/web/src/lib/actions/crm.ts`) and the function repeats it (`crm_check_version`, errcode 40001). A write that carries a version cannot silently overwrite someone else's change.
* **Owner/founder** = the enquiry's `owner_id`, or a Sales founder of that company (`crm_require_owner_or_founder`; `canEditOpportunity`).
* **Verify (enquiry)** = open `/sales/opportunities/<id>`, tab Activity & history: the timeline shows the event named under "Side effects" (`crm_opportunity_events`), and the field shows its new value; the `version` increases by one where a version is bumped.
* All actions need the person to be signed in with an active Sales grant for the record's company (`crm_has_access`); otherwise the function answers "not found" and nothing is revealed.

## 3. Actions by area

### 3.1 Enquiries, contacts and files (references: [enquiries](./sales-enquiries.md))

#### `sales.enquiry.create`
| Field | Entry |
|---|---|
| (1) Reached | `createOpportunity` (`apps/web/src/lib/actions/crm.ts`) from Quick add and `/sales/new`; function `crm_create_opportunity` (`20261115000200_crm_workflow_functions.sql`). **Sales & CRM upgrade (2026-11-14, PR #96, merged as `0dffeba`, code read at `d016c28`):** both forms start in the active Sales company and never on the first by name ([enquiries 9.1, 9.3](./sales-enquiries.md)) |
| (2) Record | New `crm_opportunities` row; identified afterwards by the returned id and the reference `OPP-<code>-<year>-<nnnn>` |
| (3) Inputs | Company, title (1 to 200), source (one of 8, [enquiries 3.3](./sales-enquiries.md#33-dropdown-options-and-where-they-come-from)), agency or end client (at least one, role-aware), next action title and date (time default 10:00 Dubai, type), optional owner, dates, location, technologies (name and whole quantity at least 1), value (zero or more), currency (3 letters), brief, scope, waiting on, contacts |
| (4) Permissions | Any Sales grant for the company; another owner needs `assign_owner` and that person needs an active grant; refused: no grant, no settings row ("CRM settings ... not configured"), agency or client lacking the role (trigger `crm_opportunities_party_roles`), invalid technologies. **2026-11-14 branch, refused by the server action before the database is called:** a company the person holds no Sales access to ("You do not have Sales access to that company, so the enquiry was not saved."); a company with no Sales settings; an access list that could not be read (nothing is saved; it is never treated as no access). The database repeats the access and settings checks |
| (5) Starting states | None (creates). Company must have a `crm_company_settings` row. **2026-11-14 branch:** when the form carries an outreach (`outreachId`), that outreach must not already have an enquiry: the action reads `crm_outreach.opportunity_id` as the signed-in person first and, if one is set, creates nothing and returns that enquiry's id ("This outreach already has an enquiry, so a second one was not created."); if the check itself fails nothing is saved. An outreach the person cannot read comes back as no row and the create goes ahead |
| (6) Changes | `crm_opportunities` (stage `new`), `crm_reference_counters`, `crm_opportunity_contacts`, one open `crm_follow_ups` row for the owner |
| (7) Side effects | Event `created`; optional `crm_outreach_link_inquiry` when started from Outreach (its refusal leaves the enquiry in place); the new next action appears in the owner's Follow-ups and can later raise reminders |
| (8) Verify | `/sales/opportunities?open=<id>` or the page: reference, stage New enquiry, owner, one open follow-up, timeline "Enquiry created." |
| (9) STOP | No. Ask if a similar enquiry warning appears ("This may be the same enquiry"): the person decides |
| (10) Retry | **Duplicate risk**: each call makes another enquiry and consumes a reference number; no idempotency key (still true on the 2026-11-14 branch: only the outreach case above is protected; open owner decision 14 in `../05-data-tests-and-release-ledger.md` section D). (The JARVIS door, 3.9, is idempotent per confirmation id.) After an ambiguous failure search the list for the title and organisation first |
| (11) Surface | UI over DB function |

#### `sales.enquiry.edit_details`
| Field | Entry |
|---|---|
| (1) Reached | `updateOpportunity` (`crm.ts`); `crm_update_opportunity`; Edit details / Edit value dialog |
| (2) Record | `crm_opportunities` row by id and `expectedVersion` |
| (3) Inputs | Any of: title, brief, agency, end client, currency, value, budget note, payment terms, dates, location, technologies, scope, exclusions, risks, waiting on. Missing = unchanged, empty = cleared. Value zero or more |
| (4) Permissions | Owner/founder. Value or currency of a Won enquiry: Sales founder only. Refused: others; Lost enquiries |
| (5) Starting states | Open stages (any, including On hold) and Won (money only, founder). Lost refused ("can no longer be edited") |
| (6) Changes | The listed columns; `version + 1`; an equipment check shows "needs repeating" if dates or technologies changed |
| (7) Side effects | Events `value_changed` (from, to) and `details_changed` (field names) |
| (8) Verify | Timeline lines "Value changed ..." / "Details changed: ..."; the fields on Overview and Scope & dates |
| (9) STOP | **Conditional yes**: changing the value or currency of a Won enquiry (affects reports and handover), or changing agency or end client (affects account counts). Approver: a Sales founder / the enquiry owner |
| (10) Retry | Safe through the version check: a repeat with the old version is refused as stale. Read first; a call without a version would not be guarded (the UI always sends one) |
| (11) Surface | UI over DB function |

#### `sales.enquiry.assign_owner`
| Field | Entry |
|---|---|
| (1) Reached | `assignOwner` (`crm.ts`); `crm_assign_owner` |
| (2) Record | `crm_opportunities` by id |
| (3) Inputs | New owner (an active Sales grant holder of the company); reason (optional) |
| (4) Permissions | `assign_owner` capability (founder implies it). Refused: others, a new owner without a grant for the company |
| (5) Starting states | Open stages including On hold. Won and Lost refused ("A closed opportunity cannot be reassigned") |
| (6) Changes | `owner_id`, `version + 1`; the previous owner's **open follow-ups move to the new owner** (`assigned_to`) |
| (7) Side effects | Event `owner_changed` (with reason); no e-mail |
| (8) Verify | Header Owner; timeline "Owner changed from X to Y"; Follow-ups shows the moved rows under the new owner |
| (9) STOP | **Yes**: hands responsibility to another person and moves several follow-ups. Approver: a founder or the `assign_owner` holder who asked |
| (10) Retry | Idempotent: assigning the current owner returns without change |
| (11) Surface | UI over DB function |

#### `sales.enquiry.add_activity`
| Field | Entry |
|---|---|
| (1) Reached | `addActivity` (`crm.ts`); `crm_add_activity` (+ `crm_complete_follow_up` and/or `crm_create_follow_up`) |
| (2) Record | Timeline of one enquiry (`crm_activities`) |
| (3) Inputs | Kind (note, call, email, meeting, client_response), text (required), internal tick; optional follow-up to complete; optional next step (title, date, type) |
| (4) Permissions | **Any Sales grant** of the company (not only the owner); completing a follow-up needs the follow-up actor rule |
| (5) Starting states | Not Lost ("A lost opportunity can no longer be updated"); an activity cannot be dated in the future (the app dates it now) |
| (6) Changes | New `crm_activities` row; first call, email or meeting sets `first_response_at`; optional follow-up done and/or a new follow-up |
| (7) Side effects | Completing writes an internal note "Follow-up done: ..."; a refused second step is reported as a partial result (the first part stays). **2026-11-14 branch (PR #96):** when the activity completes a follow-up, the person's own row is ALWAYS written through `crm_add_activity`, whatever its kind, so the **Internal note** choice, the kind of contact and the first-response time are kept (`addActivity`, `apps/web/src/lib/actions/crm.ts`; tests `lib/actions/crm.test.ts`, ticked and unticked). Both records stay; the timeline shows that completion once by matching them (display only, `opportunities/[id]/timeline.ts` `matchCompletions`, [enquiries 9.5](./sales-enquiries.md)) |
| (8) Verify | Timeline shows the activity; Follow-ups shows the next step |
| (9) STOP | No |
| (10) Retry | **Duplicate risk** (another timeline row each time); partial success possible: read the timeline and follow-ups first |
| (11) Surface | UI over DB function |

#### `sales.enquiry.contact_link`
| Field | Entry |
|---|---|
| (1) Reached | `linkContact` (`crm.ts`); `crm_link_contact` (Add to this opportunity; Change role) |
| (2) Record | `crm_opportunity_contacts` (opportunity id + contact id) |
| (3) Inputs | Contact id, optional role on this enquiry |
| (4) Permissions | Owner/founder |
| (5) Starting states | Not Lost; contact not archived |
| (6) Changes | Link row (role updated if already linked) |
| (7) Side effects | Event `contact` ("Contact linked" or "Contact role updated") |
| (8) Verify | Overview > Contacts lists the person with the role |
| (9) STOP | No |
| (10) Retry | Idempotent (upsert on opportunity + contact); repeats the timeline event |
| (11) Surface | UI over DB function |

#### `sales.enquiry.contact_unlink`
| Field | Entry |
|---|---|
| (1) Reached | `unlinkContact` (`crm.ts`); `crm_unlink_contact` |
| (2) Record | `crm_opportunity_contacts` row |
| (3) Inputs | Opportunity id, contact id |
| (4) Permissions | Owner/founder |
| (5) Starting states | Not Lost |
| (6) Changes | Deletes the link only (the contact stays) |
| (7) Side effects | Event `contact` "Contact unlinked" only if a link was deleted |
| (8) Verify | The person no longer appears under Contacts |
| (9) STOP | No |
| (10) Retry | Idempotent |
| (11) Surface | UI over DB function |

#### `sales.enquiry.contact_create_and_link`
| Field | Entry |
|---|---|
| (1) Reached | `createAndLinkContact` (`crm.ts`); `crm_create_contact` then `crm_link_contact` |
| (2) Record | New `crm_contacts` row, then a link |
| (3) Inputs | Name (required, max 200), organisation (optional), job title, valid email, phone, role on this enquiry |
| (4) Permissions | Create: any Sales grant; link: owner/founder (so a non-owner is refused at the link step and **the contact still exists**) |
| (5) Starting states | Enquiry not Lost |
| (6) Changes | New shared contact; link row |
| (7) Side effects | Event `contact` |
| (8) Verify | Contact under Contacts; the organisation's contact list |
| (9) STOP | No (but check the person is not already recorded) |
| (10) Retry | **Duplicate risk**: creates another contact each call; search the organisation's contacts first |
| (11) Surface | UI over two DB functions |

#### `sales.contact.create`
| Field | Entry |
|---|---|
| (1) Reached | `createContact` (`crm.ts`); `crm_create_contact`; account page, `/sales/clients`, new-enquiry dialog |
| (2) Record | New `crm_contacts` row |
| (3) Inputs | Name (required), organisation (optional), job title, email (validated), phone |
| (4) Permissions | Any Sales grant (`crm_has_any_access`) |
| (5) Starting states | None |
| (6) Changes | `crm_contacts` row (`created_by` = the person) |
| (7) Side effects | Audit trigger only |
| (8) Verify | Account page Contacts, `/sales/clients` |
| (9) STOP | No |
| (10) Retry | **Duplicate risk** |
| (11) Surface | UI over DB function |

#### `sales.contact.update_shared`
| Field | Entry |
|---|---|
| (1) Reached | `updateContact` (`crm.ts`); `crm_update_contact`; "Save for everyone" |
| (2) Record | `crm_contacts` row by id (shared by every enquiry the person is on) |
| (3) Inputs | Name, job title, email, phone (and organisation) |
| (4) Permissions | The contact's creator, any Sales founder, or the owner of a not-lost enquiry it is on (`crm_can_edit_contact`) |
| (5) Starting states | Contact not archived |
| (6) Changes | The named columns |
| (7) Side effects | One timeline line on **every** linked enquiry the editor can see ("Contact details updated (...)") |
| (8) Verify | Contact details on any linked enquiry; timeline lines |
| (9) STOP | **Yes**: changes a shared record seen on several enquiries. Approver: the contact's owner/creator or a founder |
| (10) Retry | Idempotent for equal values; repeats the timeline lines on every enquiry each time |
| (11) Surface | UI over DB function |

#### `sales.organisation.create_simple`
| Field | Entry |
|---|---|
| (1) Reached | `createOrganisation` (`crm.ts`); `crm_create_organisation` (replaced in `20261219000100_crm_clients_agencies.sql` so it also records the role); `/sales/clients`, new-enquiry and edit pickers ("Add organisation") |
| (2) Record | New `crm_organisations` row (shared reference data) |
| (3) Inputs | Name (1 to 200), type Agency / End client / Direct client, place, note |
| (4) Permissions | Any Sales grant |
| (5) Starting states | None; a similar-name hint (`crm_find_similar_organisations`) never blocks |
| (6) Changes | `crm_organisations` (`kind`, roles derived by trigger `crm_organisations_sync_kind`, `created_by`) |
| (7) Side effects | Audit trigger |
| (8) Verify | `/sales/clients` or the Clients & Agencies directory shows it |
| (9) STOP | No; ask if the hint shows a similar name |
| (10) Retry | **Duplicate risk**: `name_key` is indexed, not unique; a second call creates a second organisation |
| (11) Surface | UI over DB function |

#### `sales.enquiry.add_link`
| Field | Entry |
|---|---|
| (1) Reached | `addLink` (`crm.ts`); `crm_register_file` (kind `link`) |
| (2) Record | New `crm_files` row on one enquiry |
| (3) Inputs | https address (must contain a dot, no spaces), purpose (proposal, purchase_order, authorised_email, brief, other), label |
| (4) Permissions | Any Sales grant for the company |
| (5) Starting states | Not Lost (`crm_register_file`: `Unverified` exact refusal text; the proposal and upload functions refuse Lost) |
| (6) Changes | `crm_files` row |
| (7) Side effects | Event `file` |
| (8) Verify | Files list on Proposals & files; timeline "File or link recorded" |
| (9) STOP | No. The app never opens or checks the link: do not add a link whose sharing settings you cannot vouch for |
| (10) Retry | **Duplicate risk** |
| (11) Surface | UI over DB function |

#### `sales.enquiry.upload_file`
| Field | Entry |
|---|---|
| (1) Reached | `prepareCrmUpload` then `finalizeCrmUpload` (`apps/web/src/lib/actions/crmFiles.ts`); `crm_create_upload_intent`, `crm_get_upload_intent`, `crm_register_uploaded_file` (plus service-role `crm_mark_upload_intent`) |
| (2) Record | `crm_upload_intents` row, then `crm_files` row |
| (3) Inputs | File (PDF, JPEG, PNG, WebP, docx, xlsx, pptx, text, CSV; up to 20 MB; executables and macros refused), purpose, label |
| (4) Permissions | Any Sales grant for the company; the intent belongs to the uploader |
| (5) Starting states | Enquiry not Lost; intent must be `validated` ("This upload was already added" on repeat) |
| (6) Changes | Quarantine object, then final object in the private bucket, `crm_files` row |
| (7) Side effects | Event `file`; any rejection removes the stored object; service-role storage writes inside the app |
| (8) Verify | File in the Files list; "Open" returns it |
| (9) STOP | No (do not upload personal data beyond what the process needs) |
| (10) Retry | **Registration is idempotent per intent** (repeat refused "already added"); a new upload is a new intent and a duplicate file. If it failed, read the Files list first |
| (11) Surface | UI over DB functions; not catalogued as a worker tool without browser upload |

#### `sales.enquiry.remove_file`
| Field | Entry |
|---|---|
| (1) Reached | `removeCrmFile` (`crmFiles.ts`); `crm_remove_file` |
| (2) Record | `crm_files` row (soft-deleted) and its storage object |
| (3) Inputs | File id |
| (4) Permissions | The uploader, the enquiry owner or a founder |
| (5) Starting states | File not already removed ("File not found"); a picture used on an issued estimate cannot be removed |
| (6) Changes | `deleted_at`; any proposal pointing at it loses `file_id`; **the stored object is deleted** |
| (7) Side effects | Storage deletion by the service role |
| (8) Verify | File gone from the list; proposal shows "No document linked" |
| (9) STOP | **Yes**: irreversible (the file is deleted from storage). Approver: the enquiry owner or a founder |
| (10) Retry | Second call refused ("File not found") |
| (11) Surface | UI over DB function |

### 3.2 Stage changes (references: [pipeline and stages](./sales-pipeline-and-stages.md), [close and handover](./sales-close-and-handover.md))

#### `sales.enquiry.move_stage`
| Field | Entry |
|---|---|
| (1) Reached | `moveStage` (`crm.ts`); `crm_move_stage`; Move stage dialog, panel menu, board drag. **2026-11-14 branch (PR #96):** on the enquiry page the dialog opens from the summary's More menu or its main button; on the board a move into Proposal sent or Quote sent (Estimate sent is not a target since 2026-11-15) is checked first and, when the evidence is missing, the action is not called at all ([pipeline 2.2](./sales-pipeline-and-stages.md)). The database rule is unchanged |
| (2) Record | `crm_opportunities` by id and version |
| (3) Inputs | Target working stage (one step back or any forward); **never Estimate sent** (retired 2026-11-15, `20270111000200`: refused with "Estimate sent is no longer a pipeline stage...") |
| (4) Permissions | Owner/founder |
| (5) Starting states | A working stage, or the retired Estimate sent for an enquiry left there (it moves out like a step-4 stage). Refused: On hold ("Resume first"), Won/Lost, same stage, more than one step back, to On hold/Won/Lost. Proposal sent needs a proposal `sent` or `accepted`; Quote sent needs a non-blank Zoho quote reference |
| (6) Changes | `stage`, `stage_changed_at`, `version + 1` |
| (7) Side effects | Event `stage_changed` (from, to) |
| (8) Verify | Stage badge; timeline "Stage changed from X to Y." |
| (9) STOP | **Conditional yes**: moving to Proposal sent or Quote sent marks a workflow step as sent. Approver: the enquiry owner |
| (10) Retry | Safe: the same move from the new stage is refused (same stage / stale version) |
| (11) Surface | UI over DB function |

#### `sales.enquiry.hold`
| Field | Entry |
|---|---|
| (1) Reached | `holdOpportunity` (`crm.ts`); `crm_hold_opportunity` |
| (2) Record | `crm_opportunities` |
| (3) Inputs | Reason (list or Other + note), review date (today or later, Dubai) |
| (4) Permissions | Owner/founder |
| (5) Starting states | A working stage ("Only an open opportunity can be put on hold") |
| (6) Changes | `stage = on_hold`, `stage_before_hold`, `hold_reason`, `hold_review_date`, `version + 1` |
| (7) Side effects | Event `held`; a hold-review reminder is created when the date arrives |
| (8) Verify | On hold notice with reason and date |
| (9) STOP | No |
| (10) Retry | Safe: a second hold is refused (already on hold) |
| (11) Surface | UI over DB function |

#### `sales.enquiry.resume`
| Field | Entry |
|---|---|
| (1) Reached | `resumeOpportunity` (`crm.ts`); `crm_resume_opportunity` |
| (2) Record | `crm_opportunities` |
| (3) Inputs | Next action title, date, time, type |
| (4) Permissions | Owner/founder |
| (5) Starting states | On hold only |
| (6) Changes | Stage back to `stage_before_hold`; hold fields cleared; a new open follow-up for the owner; `version + 1` |
| (7) Side effects | Event `resumed` |
| (8) Verify | Stage badge; a new follow-up |
| (9) STOP | No |
| (10) Retry | Safe: second call refused ("not on hold") |
| (11) Surface | UI over DB function |

#### `sales.enquiry.mark_won`
| Field | Entry |
|---|---|
| (1) Reached | `markWon` (`crm.ts`); `crm_mark_won`; Close page and dialogs |
| (2) Record | `crm_opportunities` |
| (3) Inputs | Evidence type (purchase order or authorised email), reference, document date (**not after the Dubai day**: the form's `max` and, since migration `20261222000100` (applied on hosted V2 per the owner (owner-run verification, owner-reported 2026-11-09)), `crm_mark_won` itself, SQLSTATE `22023`; a refused call changes nothing), optional note; the enquiry must have a value |
| (4) Permissions | Owner/founder |
| (5) Starting states | A working stage (not On hold) |
| (6) Changes | Stage `won`, evidence columns, `closed_at`, `closed_by`, `stage_before_close`; new `crm_closures` row; **all open follow-ups cancelled**; an empty `crm_handovers` row (kept if one exists) |
| (7) Side effects | Event `won`; the enquiry becomes read-only except the handover, files, proposal acceptance, contacts and founder value edits; the Won handover prompt, My Day "Won, handover not submitted" |
| (8) Verify | Won notice with evidence; timeline "Marked Won ..."; follow-ups all cancelled; handover prompt |
| (9) STOP | **Yes**: marks the sale won (reports, handover, client record). Approver: the enquiry owner or a founder, with the actual PO or authorised email in hand |
| (10) Retry | Safe: a second call is refused (not open) |
| (11) Surface | UI over DB function |

#### `sales.enquiry.mark_lost`
| Field | Entry |
|---|---|
| (1) Reached | `markLost` (`crm.ts`); `crm_mark_lost` |
| (2) Record | `crm_opportunities` |
| (3) Inputs | Reason (list or Other + text) |
| (4) Permissions | Owner/founder |
| (5) Starting states | Any open stage including On hold |
| (6) Changes | Stage `lost`, `lost_reason`, `stage_before_close`, hold fields cleared, `closed_at`, `closed_by`; new `crm_closures` row; open follow-ups cancelled |
| (7) Side effects | Event `lost`; the enquiry becomes read-only until reopened |
| (8) Verify | Lost notice with reason; timeline "Marked Lost." |
| (9) STOP | **Yes**: closes the enquiry and cancels follow-ups. Approver: the enquiry owner or a founder |
| (10) Retry | Safe: second call refused ("already closed") |
| (11) Surface | UI over DB function |

#### `sales.enquiry.reopen`
| Field | Entry |
|---|---|
| (1) Reached (since `20270111000200`: a reopen into the retired Estimate sent is refused, asked for or as the default of an enquiry closed from it; the dialog offers the six working stages) | `reopenOpportunity` (`crm.ts`); `crm_reopen_opportunity` (since `20270111000200`: a reopen into the retired Estimate sent is refused, asked for or as the default of an enquiry closed from it; the dialog offers the six working stages) |
| (2) Record | `crm_opportunities`, `crm_closures` |
| (3) Inputs | Reason (required), target working stage (default: where it was closed from, else Negotiation), a new next action (title, date, type) |
| (4) Permissions | `reopen_closed` capability (founder implies); **not the owner as such** |
| (5) Starting states | Won or Lost only |
| (6) Changes | Stage to the target; evidence and lost reason cleared from the live row (kept in `crm_closures`, marked reopened with who and why); owner replaced by the reopener if the old owner lost access; new open follow-up; `version + 1` |
| (7) Side effects | Events `reopened` (and `owner_changed`); a prepared handover is left exactly as it was and flagged |
| (8) Verify | Stage badge; Closure history shows "Was won/lost" with the reason; a new follow-up |
| (9) STOP | **Yes**: reverses a closed outcome; affects reports and a possible handover. Approver: a founder (or the `reopen_closed` holder) |
| (10) Retry | Safe: second call refused (not closed) |
| (11) Surface | UI over DB function |

### 3.3 Follow-ups and reminders (reference: [follow-ups](./sales-followups.md))

#### `sales.followup.create`
| Field | Entry |
|---|---|
| (1) Reached | `createFollowUp` (`crm.ts`); `crm_create_follow_up` |
| (2) Record | New `crm_follow_ups` row on an enquiry |
| (3) Inputs | Enquiry id, title, date, time (Dubai), type, optional assignee |
| (4) Permissions | Any Sales grant; another assignee needs owner or `assign_owner` unless the assignee is the owner; the assignee needs a grant |
| (5) Starting states | Enquiry not Won/Lost |
| (6) Changes | `crm_follow_ups` row (assigned to the chosen person or the creator) |
| (7) Side effects | May later produce due and overdue reminders |
| (8) Verify | Enquiry Overview > Follow-ups; the Follow-ups page |
| (9) STOP | No |
| (10) Retry | **Duplicate risk** |
| (11) Surface | UI over DB function |

#### `sales.followup.complete`
| Field | Entry |
|---|---|
| (1) Reached | `completeFollowUp` (`crm.ts`); `crm_complete_follow_up` |
| (2) Record | `crm_follow_ups` row by id (enquiry or account follow-up) |
| (3) Inputs | Outcome (required); if it is the last open follow-up of an active enquiry: a next follow-up OR a hold reason and review date |
| (4) Permissions | Assignee, enquiry owner, or founder (account follow-up: assignee, creator, founder) |
| (5) Starting states | Follow-up `open` ("already closed" otherwise) |
| (6) Changes | `status done`, `completed_at`, `completed_by`, `outcome`; maybe a new follow-up **assigned to the enquiry owner**; maybe the enquiry goes On hold |
| (7) Side effects | Internal note "Follow-up done: ..." on the timeline; `held` event if put on hold; the reminders of the old row stop |
| (8) Verify | Follow-up leaves To do and shows in Recently completed with the outcome |
| (9) STOP | **Conditional yes**: choosing "put on hold" changes the enquiry's stage. Approver: the enquiry owner |
| (10) Retry | Safe: second call refused ("already closed"); read the next follow-up first |
| (11) Surface | UI over DB function |

#### `sales.followup.reschedule`
| Field | Entry |
|---|---|
| (1) Reached | `rescheduleFollowUp` (`crm.ts`); `crm_reschedule_follow_up` |
| (2) Record | `crm_follow_ups` row |
| (3) Inputs | New date and time (Dubai) |
| (4) Permissions | As complete |
| (5) Starting states | `open` |
| (6) Changes | `due_at`; reminders already generated for it are deleted |
| (7) Side effects | A fresh reminder will be created for the new date |
| (8) Verify | Due text on the row |
| (9) STOP | No |
| (10) Retry | Idempotent |
| (11) Surface | UI over DB function |

#### `sales.followup.cancel`
| Field | Entry |
|---|---|
| (1) Reached | `cancelFollowUp` (`crm.ts`); `crm_cancel_follow_up` |
| (2) Record | `crm_follow_ups` row |
| (3) Inputs | Reason (required) |
| (4) Permissions | As complete |
| (5) Starting states | `open`, and not the only open follow-up of an active enquiry |
| (6) Changes | `status cancelled`, `outcome` = reason |
| (7) Side effects | None |
| (8) Verify | Row leaves To do |
| (9) STOP | No |
| (10) Retry | Safe: second call refused |
| (11) Surface | UI over DB function |

#### `sales.followup.reassign`
| Field | Entry |
|---|---|
| (1) Reached | `reassignFollowUp` (`apps/web/src/lib/actions/clients-agencies.ts`); `crm_reassign_follow_up`; account page only. Reference: [C section 2.2](./sales-clients-and-agencies.md#22-account-page-appswebsrcappappsalesaccountsidpagetsx) |
| (2) Record | `crm_follow_ups` row |
| (3) Inputs | New assignee (a person with a Sales grant for the company) |
| (4) Permissions | The follow-up actor rules; handing to a third person needs the enquiry owner or `assign_owner` (account follow-up: the creator or `assign_owner`) |
| (5) Starting states | `open`; enquiry not Won/Lost |
| (6) Changes | `assigned_to`; reminders for the old assignee deleted |
| (7) Side effects | None; does not change the enquiry or account owner |
| (8) Verify | "Responsible" on the follow-up row |
| (9) STOP | **Conditional yes**: moves work to another person; ask when more than one |
| (10) Retry | Idempotent (same assignee returns without change) |
| (11) Surface | UI over DB function |

#### `sales.followup.create_on_account`
| Field | Entry |
|---|---|
| (1) Reached | `createAccountFollowUp` (`clients-agencies.ts`); `crm_create_account_follow_up`. Reference: [C section 9.3](./sales-clients-and-agencies.md#93-follow-up-on-an-account-with-no-inquiry) |
| (2) Record | New `crm_follow_ups` row on an organisation with no enquiry |
| (3) Inputs | Organisation, company, title, due date and time, type, optional assignee |
| (4) Permissions | Any Sales grant for the company; someone else only with `assign_owner`; the assignee needs a grant |
| (5) Starting states | Account with no open enquiry (the UI offers it there) |
| (6) Changes | `crm_follow_ups` (no `opportunity_id`) |
| (7) Side effects | **No reminders are generated for it** (the reminder function joins enquiries) |
| (8) Verify | Account page Follow-ups; the Follow-ups page row "Account follow-up (no inquiry)" |
| (9) STOP | No |
| (10) Retry | **Duplicate risk** |
| (11) Surface | UI over DB function |

#### `sales.reminder.mark_read`
| Field | Entry |
|---|---|
| (1) Reached | `markRemindersRead` (`crm.ts`); `crm_mark_reminder_read`; buttons Dismiss and Mark all read on Follow-ups (`sales/mark-reminders-read.tsx`) |
| (2) Record | The person's own `crm_reminders` rows |
| (3) Inputs | One reminder id, **or several (2026-11-14 branch, PR #96: one database call per id, at most 100, duplicates removed)**, or none for all. An empty list marks nothing (it never widens to all). Dismiss on Follow-ups passes every unread row behind the one reminder shown for a follow-up ([follow-ups 7](./sales-followups.md)) |
| (4) Permissions | Own rows only |
| (5) Starting states | Unread rows |
| (6) Changes | `read_at` |
| (7) Side effects | None |
| (8) Verify | Reminders card count. The action now returns `{ error, marked, failed }`: a partial failure is reported ("Only partly dismissed: X of Y reminder records were marked read. Try again to clear the rest."), never swallowed |
| (9) STOP | No |
| (10) Retry | Idempotent (a retry after a partial failure marks the rest) |
| (11) Surface | UI over DB function |

#### `sales.handover_notice.dismiss`
Added 2026-11-12 (merged as PR #86, merge `5b75ade`; commit `d9e8338`, read at `16d6f42`). App only: no SQL and no new migration; it reuses a Projects function that already existed. Reference: [follow-ups](./sales-followups.md) section 2.1.

| Field | Entry |
|---|---|
| (1) Reached | **Dismiss** on a "Handover accepted" row of the Handover card on `/sales/follow-ups` (`components/sales/dismiss-handover-notice.tsx`); `dismissHandoverNotice` (`apps/web/src/lib/actions/crmHandoverNotice.ts`); `proj_mark_notifications_read` (`supabase/migrations/20261120000400_proj_plans_site_calendar_discussion.sql`) |
| (2) Record | One row of `notifications`: the person's own `project_handover_accepted` notice for that handover (sent at acceptance by `proj_notify`, `20261120000200_proj_projects_handover_functions.sql`), identified by its id |
| (3) Inputs | Exactly one notice id (a UUID). The action refuses anything else before calling the database: the function called with no ids would mark **every** Project notice of the person read |
| (4) Permissions | The signed-in person, on their own row only: the function filters on `user_id = auth.uid()`, unread, and Project notice types. It asks for no Sales or Projects access beyond being signed in. Someone else's notice id changes nothing (0 rows) |
| (5) Starting states | The notice is unread. The button is offered only on a "Handover accepted" row that carries an unread notice; a row with no notice has no Dismiss |
| (6) Changes | `read_at` on that one notice |
| (7) Side effects | The row leaves Sales Follow-ups and the "Handover accepted" line of My Day's Also open for that person, on every device. Nothing on the handover, the project or the other person's notice. No notice or message is sent. Because it is the same notice, the row also goes when the person presses Mark all read on My Work (`projects.notice.mark_all_read`, action 9 of the Projects catalogue) |
| (8) Verify | The row is gone from `/sales/follow-ups` after the refresh; the other person (owner or preparer) still sees theirs. Database test: `packages/rls-tests/test/ops-phase2b.rls.test.ts`, "the Sales owner dismisses their own 'handover accepted' notice..." |
| (9) STOP | No. It hides a piece of news for the person themselves. A worker should still not dismiss a person's notices unasked: it removes something they may not have read |
| (10) Retry | Idempotent: a second call changes 0 rows and is reported as done. A failed save is reported ("Could not dismiss it. Try again.") and can be retried |
| (11) Surface | UI over DB function |

### 3.4 Proposals, availability, approval and Zoho references (reference: [proposals and Zoho](./sales-proposals-and-zoho.md))

#### `sales.proposal.add_version`
| Field | Entry |
|---|---|
| (1) Reached | `addProposal` (`crm.ts`); `crm_add_proposal` |
| (2) Record | New `crm_proposals` row on an enquiry (version assigned) |
| (3) Inputs | Note, optional file already on this enquiry. **2026-11-14 branch (PR #96):** the form can upload the document in the same step; that is two writes, `sales.enquiry.upload_file` then this action, and a retry after the second fails reuses the uploaded file ([proposals 5.1](./sales-proposals-and-zoho.md)) |
| (4) Permissions | Owner/founder |
| (5) Starting states | Enquiry not Won/Lost |
| (6) Changes | `crm_proposals` (status `draft`) |
| (7) Side effects | Event `proposal` "vN draft"; nothing is sent |
| (8) Verify | Proposal versions list |
| (9) STOP | No |
| (10) Retry | **Duplicate risk** (the next version number each time) |
| (11) Surface | UI over DB function |

#### `sales.proposal.record_sent`
| Field | Entry |
|---|---|
| (1) Reached | `setProposalStatus` with status `sent` (`crm.ts`); `crm_set_proposal_status` |
| (2) Record | `crm_proposals` row by id |
| (3) Inputs | The date it was actually sent (not in the future) |
| (4) Permissions | Owner/founder |
| (5) Starting states | Proposal `draft` (or already `sent`); open enquiry; **not an estimate** (the app refuses, and trigger `crm_proposals_estimate_sent_guard` refuses with EST01) |
| (6) Changes | `status sent`, `sent_on`; **every other `sent` proposal of the enquiry becomes `superseded`** |
| (7) Side effects | Event `proposal`; it unlocks the Proposal sent stage move; **nothing is sent to the client by the system** |
| (8) Verify | "Sent" badge, "Latest sent", date |
| (9) STOP | **Yes**: records that a proposal went to the client and supersedes the earlier one. Approver: the enquiry owner, with the real send date |
| (10) Retry | Not safely repeatable: a repeat on a sent version re-sets `sent_on` and supersedes others again; read first |
| (11) Surface | UI over DB function |

#### `sales.proposal.record_accepted`
| Field | Entry |
|---|---|
| (1) Reached | `setProposalStatus` with status `accepted`; `crm_set_proposal_status` |
| (2) Record | `crm_proposals` row |
| (3) Inputs | None |
| (4) Permissions | Owner/founder |
| (5) Starting states | Proposal `sent`; allowed on a Won enquiry; not on Lost |
| (6) Changes | `status accepted` |
| (7) Side effects | Event `proposal`; does NOT make the enquiry Won; feeds the handover "accepted proposal" |
| (8) Verify | "Accepted" badge; handover page "Accepted proposal" |
| (9) STOP | **Yes**: records the client's acceptance. Approver: the enquiry owner, from evidence of the client's answer |
| (10) Retry | Safe: second call refused ("Only a sent proposal can be recorded as accepted") |
| (11) Surface | UI over DB function |

#### `sales.proposal.supersede`
| Field | Entry |
|---|---|
| (1) Reached | `setProposalStatus` with status `superseded`; `crm_set_proposal_status` |
| (2) Record | `crm_proposals` row |
| (3) Inputs | None |
| (4) Permissions | Owner/founder |
| (5) Starting states | `draft` or `sent` only: the UI offers it for those, and the database now refuses `accepted` and already `superseded` versions (SQLSTATE `23514`; migration `20261222000100`, **applied on hosted V2 per the owner (owner-run verification, owner-reported 2026-11-09)**; a database without the migration still accepts any starting status). The enquiry must be open |
| (6) Changes | `status superseded` |
| (7) Side effects | Event `proposal` |
| (8) Verify | "Superseded" badge |
| (9) STOP | **Yes**: retires a proposal version (history only, but visible to the team). Approver: the enquiry owner |
| (10) Retry | Refused on repeat (an already superseded version cannot be superseded again), so safe |
| (11) Surface | UI over DB function |

#### `sales.zoho.save_references`
| Field | Entry |
|---|---|
| (1) Reached | `saveZohoReference` (`crm.ts`); `crm_save_zoho_reference` (migration `20261222000100`, **applied on hosted V2 per the owner (owner-run verification, owner-reported 2026-11-09)**); **there is no fallback**: with the old database the app shows "Saving Zoho Books references is temporarily unavailable" and writes nothing (references stay readable) |
| (2) Record | `crm_zoho_references` row (one per enquiry) |
| (3) Inputs | Quote reference, quote sent on, invoice reference, invoice issued on, payment received on, amount paid. **Only the fields the person changed are sent**, each with the value they saw; an emptied field is an intentional clear, an untouched field is never sent (so never cleared) |
| (4) Permissions | Owner/founder |
| (5) Starting states | Open, on-hold and Won enquiries; **a Lost enquiry is refused** (SQLSTATE `23514`). **Decision B: clearing an existing quote reference is refused at Quote sent, Negotiation and Won (and on hold from Quote sent or Negotiation)**, SQLSTATE `23514`; correcting it to another non-blank value, other fields (invoice and payment on Won), an omitted quote reference and a first value are allowed; records at those stages with a missing reference are not backfilled and not blocked (`../../sales-crm-write-rules-deployment.md`) |
| (6) Changes | The changed fields of the row (field-level merge under the opportunity row lock); `updated_by`, `updated_at` |
| (7) Side effects | A non-blank quote reference unlocks the Quote sent stage move; reports show the references; **nothing is sent to or read from Zoho Books** |
| (8) Verify | Commercial tab shows the saved values and "Last updated"; Reports invoice and payment table |
| (9) STOP | **Yes**: records references and can unlock a stage gate. Approver: the enquiry owner, with the Zoho Books quote number from the accounting record. The Zoho side is `Unverified` |
| (10) Retry | Safe: a repeat sets the same fields to the same values; a change made by someone else to another field is kept; a stale edit of the same field is refused ("Someone else changed ... Reload to see their change"), so read the Commercial tab again before retrying that. A refused clear of the quote reference is not retried: enter the correct reference instead. **Unavailable state:** if the database function is not installed, nothing is written and retrying does not help until the migration is applied |
| (11) Surface | UI over DB function |

#### `sales.availability.request`
| Field | Entry |
|---|---|
| (1) Reached | `requestAvailability` (`crm.ts`); `crm_request_availability` |
| (2) Record | `crm_opportunities` availability columns |
| (3) Inputs | Enquiry id |
| (4) Permissions | Owner/founder |
| (5) Starting states | Open enquiry |
| (6) Changes | `availability_state = awaiting`, requester, time, `version + 1` |
| (7) Side effects | Event `availability`; appears in Inventory's "Sales checks" queue (`04` section 1.1 row 4) |
| (8) Verify | Commercial tab "Check requested by X on ..." |
| (9) STOP | No |
| (10) Retry | Repeats (resets the request time and logs again); read first |
| (11) Surface | UI over DB function |

#### `sales.availability.record_result`
| Field | Entry |
|---|---|
| (1) Reached | `confirmAvailability` (`crm.ts`); `crm_confirm_availability` |
| (2) Record | `crm_opportunities` availability columns |
| (3) Inputs | Result (confirmed or unavailable), note (required) |
| (4) Permissions | `confirm_availability` capability (founder implies); not the owner as such |
| (5) Starting states | Open enquiry |
| (6) Changes | State, who, when, note, `availability_covers` (dates and technologies the check covered), `version + 1` |
| (7) Side effects | Event `availability`; later date or technology edits show "needs repeating" |
| (8) Verify | Commercial tab Result, Checked by, "The check covered" |
| (9) STOP | **Yes**: a recorded warehouse/founder fact about stock for given dates; only the capability holder, from their own check. Approver: the person holding `confirm_availability` |
| (10) Retry | Overwrites the previous check; read first |
| (11) Surface | UI over DB function |

#### `sales.approval.request`
| Field | Entry |
|---|---|
| (1) Reached | `requestApproval` (`crm.ts`); `crm_request_approval` |
| (2) Record | New `crm_approvals` row |
| (3) Inputs | Enquiry id (the newest proposal version is attached if any) |
| (4) Permissions | Owner/founder |
| (5) Starting states | Company policy `required` (else refused); no other `pending` request |
| (6) Changes | `crm_approvals` (`pending`) |
| (7) Side effects | Event `approval` "requested"; founders see it on My Day |
| (8) Verify | Commercial tab "Waiting for a founder's decision" |
| (9) STOP | No (it asks; it decides nothing) |
| (10) Retry | Safe: a second call is refused while one is pending |
| (11) Surface | UI over DB function |

#### `sales.approval.decide`
| Field | Entry |
|---|---|
| (1) Reached | `decideApproval` (`crm.ts`); `crm_decide_approval` |
| (2) Record | `crm_approvals` row |
| (3) Inputs | Decision approved or changes_requested; instruction (required for changes) |
| (4) Permissions | **A Sales founder only**. An approval bound to an estimate cannot be approved through this function (trigger `crm_approvals_quote_guard`) |
| (5) Starting states | `pending`; policy `required` |
| (6) Changes | `state`, `decided_by`, `decided_at`, `instruction` |
| (7) Side effects | Event `approval` |
| (8) Verify | Requests-so-far list shows the decision and who decided |
| (9) STOP | **Yes**: a founder's decision; a worker must never decide. Approver: the founder |
| (10) Retry | Safe: second call refused ("already been decided") |
| (11) Surface | UI over DB function |

### 3.5 Handover (reference: [close and handover](./sales-close-and-handover.md); Projects-side steps are not catalogued here, see section 7)

#### `sales.handover.save_draft`
| Field | Entry |
|---|---|
| (1) Reached | `saveHandover` (`apps/web/src/lib/actions/projectsCore.ts`); `proj_save_handover` |
| (2) Record | `proj_handovers` row for the enquiry (one active row; created on first save) |
| (3) Inputs | Project name, client, location, site time zone, dates, scope, exclusions, risks, notes, technologies; expected version |
| (4) Permissions | Owner or a Sales founder |
| (5) Starting states | Enquiry Won; handover absent, or `draft`, `submitted`, `clarification_requested` |
| (6) Changes | The brief (created from the enquiry's non-commercial facts on first save), `version + 1` |
| (7) Side effects | None (no notice until submitted) |
| (8) Verify | Handover page panel shows status Draft and the brief |
| (9) STOP | No |
| (10) Retry | Safe through the version check on later saves; the first save creates the one active row (a second first-save updates it) |
| (11) Surface | UI over DB function |

#### `sales.handover.save_and_submit`
| Field | Entry |
|---|---|
| (1) Reached | `saveAndSubmitHandover` (`projectsCore.ts`); `proj_save_handover` then `proj_submit_handover` |
| (2) Record | `proj_handovers` row |
| (3) Inputs | As save, plus a non-empty scope |
| (4) Permissions | Save: owner or Sales founder; submit: the preparer, the sales owner, or a Sales founder |
| (5) Starting states | `draft` or `clarification_requested`; a repeat on `submitted`, `pm_assigned`, `accepted` is a no-op |
| (6) Changes | `status submitted` (or `pm_assigned` if a Project Manager is named), `submitted_at`, `revision + 1` |
| (7) Side effects | **In-app notices** `project_handover_submitted` to every founder and `assign_pm` holder, or `project_handover_resubmitted` to the named Project Manager; starts delivery. No e-mail |
| (8) Verify | Reread the saved brief: status `submitted` (or `pm_assigned` when a Project Manager is named), `submitted_at` set, revision and version moved; Projects > Handovers for the assigners (Projects screen). Distinct from Mark Won (which only creates the empty brief row) and from Accept handover (below), which is what creates the project |
| (9) STOP | **Yes**: starts delivery work and notifies people. Approver: the enquiry owner |
| (10) Retry | **Read first.** `proj_submit_handover` returns without changes when the handover is already `submitted`, `pm_assigned` or `accepted` (`20261120000200_proj_projects_handover_functions.sql:248`), but this combined action SAVES first (`saveHandoverCore`) and can bump the brief's version before submitting (`saveAndSubmitHandover`, `projectsCore.ts:83`). After an unclear result, reread the saved brief, its status and its version before retrying; a retry made with the old version is expected to be refused as a stale edit (`Unverified`: not exercised). If the submit step was refused the changes stay saved as a draft ("Your changes are saved as a draft, but it was not submitted"): read the status, do not assume it was submitted |
| (11) Surface | UI over DB functions |

#### `sales.handover.withdraw`
| Field | Entry |
|---|---|
| (1) Reached | `withdrawHandover` (`projectsCore.ts`); `proj_withdraw_handover` |
| (2) Record | `proj_handovers` row |
| (3) Inputs | Reason (required) |
| (4) Permissions | Sales (preparer or owner with Sales access) or a Projects founder |
| (5) Starting states | Not `accepted`; `withdrawn` again is a no-op |
| (6) Changes | `status withdrawn`; notes get "Withdrawn: <reason>" |
| (7) Side effects | None found (no notice) |
| (8) Verify | Panel shows no active handover (a new brief can be started) |
| (9) STOP | **Yes**: cancels delivery preparation. Approver: the enquiry owner |
| (10) Retry | Idempotent |
| (11) Surface | UI over DB function |

#### `sales.handover.update_legacy`
| Field | Entry |
|---|---|
| (1) Reached | `updateHandover` (`crm.ts`); `crm_update_handover`; only when Projects & Tasks is not installed |
| (2) Record | `crm_handovers` row |
| (3) Inputs | Status draft, ready or handed_over; Project Manager (active user; required for handed_over); notes |
| (4) Permissions | Owner/founder |
| (5) Starting states | Enquiry Won |
| (6) Changes | Status, PM, notes, `prepared_by/at`, `handed_over_at` |
| (7) Side effects | Event `handover`; **no notice, no project** |
| (8) Verify | Handover page "Project Manager and status" |
| (9) STOP | **Yes** (`handed_over` marks delivery handed over; fallback path only) |
| (10) Retry | Idempotent; repeats the event |
| (11) Surface | UI over DB function |

### 3.6 Settings and company (reference: [settings](./sales-settings.md))

#### `sales.settings.save_company`
| Field | Entry |
|---|---|
| (1) Reached | `saveCrmSettings` (`crm.ts`); `crm_upsert_settings` |
| (2) Record | `crm_company_settings` (one row per company) |
| (3) Inputs | Reference code (2 to 5 capitals, unique), default currency (3 letters), response target, calendar (days, start, end, holidays; all or none), duplicate window 1 to 1095, owner e-mail tick, approval policy and note |
| (4) Permissions | `manage_settings` (founder implies); the approval policy additionally `manage_approval_rules` |
| (5) Starting states | Company active; none otherwise |
| (6) Changes | The row (upsert); omitted policy leaves the stored one |
| (7) Side effects | Affects new references, duplicate warnings, Timeliness, the next-working-day suggestion, owner e-mails (with the environment switches), who may request and decide approvals and estimate finalising |
| (8) Verify | Reload `/sales/settings`: values and "Last changed" |
| (9) STOP | **Yes**: company-wide policy. Approver: a founder (policy: a founder or `manage_approval_rules`) |
| (10) Retry | Idempotent; overwrites whatever else was changed meanwhile |
| (11) Surface | UI over DB function |

#### `sales.settings.save_vat_choice`
| Field | Entry |
|---|---|
| (1) Reached | `saveVatChoice` (`apps/web/src/lib/actions/quotations.ts`); `crm_save_vat_choice` |
| (2) Record | `crm_quote_vat_choices` |
| (3) Inputs | Company, name (max 60), rate in percent (kind `rate`) |
| (4) Permissions | `manage_settings` (founder implies) |
| (5) Starting states | None; the screen only adds |
| (6) Changes | New choice (the function can also edit or hide; no screen does) |
| (7) Side effects | Offered on new estimates |
| (8) Verify | Estimates card list |
| (9) STOP | **Yes** (company list used on client-facing estimates). Approver: a founder |
| (10) Retry | **Duplicate risk** when adding (no unique key) |
| (11) Surface | UI over DB function |

#### `sales.company.save_issuer_details`
| Field | Entry |
|---|---|
| (1) Reached | `updateCompanyIssuerDetails` (`apps/web/src/lib/actions/companies.ts`), Admin > Companies; reference [Q section 2.4](./sales-estimates-and-quotations.md#24-admin-companies-appswebsrcappappadmincompanies) |
| (2) Record | `companies` row (issuer fields) |
| (3) Inputs | Legal name, TRN, address, phone, e-mail, website |
| (4) Permissions | System Administrator |
| (5) Starting states | None |
| (6) Changes | Issuer columns |
| (7) Side effects | Printed on **new** estimate exports; finalised ones keep their frozen issuer |
| (8) Verify | Admin Companies card; a draft export header |
| (9) STOP | **Yes**: client-visible company identity. Approver: a System Administrator / owner |
| (10) Retry | Idempotent |
| (11) Surface | UI over DB function (the update is a table write guarded by `companies_write`: `Unverified` the exact mechanism, see the Estimates reference) |

#### `sales.company.upload_logo`
| Field | Entry |
|---|---|
| (1) Reached | `uploadCompanyLogo` (`companies.ts`); `crm_set_company_logo` |
| (2) Record | `companies.logo_path` and a private storage object |
| (3) Inputs | PNG, JPEG or WebP under 900 KB (bytes checked) |
| (4) Permissions | System Administrator |
| (5) Starting states | None |
| (6) Changes | Logo path (a new path each time) |
| (7) Side effects | Printed on new estimate exports; pinned copies on finalise |
| (8) Verify | Admin Companies card; draft export |
| (9) STOP | **Yes** (client-visible) |
| (10) Retry | New path each call: leaves unused objects; read first |
| (11) Surface | UI over DB function |

### 3.7 Accounts, import and outreach (reference: [clients and agencies](./sales-clients-and-agencies.md); entries link there instead of repeating)

#### `sales.account.create`
| Field | Entry |
|---|---|
| (1) Reached | `createAccount` (`clients-agencies.ts`) -> `crm_create_organisation_profile`; [C section 2.1](./sales-clients-and-agencies.md#21-directory-appswebsrcappappsalesaccountspagetsx) |
| (2) Record | New `crm_organisations` + this company's `crm_account_profiles` + optional contacts, all or nothing |
| (3) Inputs | Name (required); roles, country, place, website, lead source, exhibition, notes, first contact, owner (only with `assign_owner`) |
| (4) Permissions | Any Sales grant; owner needs `assign_owner` and an eligible person |
| (5) Starting states | None |
| (6) Changes | The rows listed |
| (7) Side effects | Audit trail |
| (8) Verify | Account page opens; directory row |
| (9) STOP | No |
| (10) Retry | **Duplicate risk**; search the directory first |
| (11) Surface | UI over DB function |

#### `sales.account.save_profile`
| Field | Entry |
|---|---|
| (1) Reached | `saveAccountProfile` -> `crm_update_organisation`, `crm_save_account_profile`; [C section 2.2](./sales-clients-and-agencies.md#22-account-page-appswebsrcappappsalesaccountsidpagetsx) |
| (2) Record | `crm_organisations` (shared) and `crm_account_profiles` (this company) |
| (3) Inputs | Name, roles, country, website, VAT number, trade licence (max 40), place, notes, lead source, exhibition |
| (4) Permissions | Creator of the organisation, a Sales founder, or the owner of an open enquiry it is on (`crm_can_edit_organisation`); the account owner and follow-up assignee have no edit right |
| (5) Starting states | None |
| (6) Changes | The named columns; a partial result is reported ("the shared record saved but the company profile did not") |
| (7) Side effects | Changed roles can make existing enquiries inconsistent only for new edits (trigger checks on change) |
| (8) Verify | Account page shows the values |
| (9) STOP | **Conditional yes** for a name or role change (shared by all companies). Approver: the organisation's creator or a founder |
| (10) Retry | Idempotent; a partial-save message means read first |
| (11) Surface | UI over DB functions |

#### `sales.account.assign_owner`
| Field | Entry |
|---|---|
| (1) Reached | `assignAccountOwner` -> `crm_assign_account_owner`; [C section 2.2](./sales-clients-and-agencies.md#22-account-page-appswebsrcappappsalesaccountsidpagetsx) |
| (2) Record | `crm_account_profiles.owner_id` for (organisation, company) |
| (3) Inputs | Person or Unassigned; company |
| (4) Permissions | `assign_owner` or founder, in that company; the person needs an active grant |
| (5) Starting states | None |
| (6) Changes | The owner label (touches no enquiry and no follow-up) |
| (7) Side effects | Audit trail |
| (8) Verify | Account page "Account owner"; directory column |
| (9) STOP | **Yes**: assigns responsibility. Approver: a founder or the `assign_owner` holder |
| (10) Retry | Idempotent |
| (11) Surface | UI over DB function |

#### `sales.import.apply`
| Field | Entry |
|---|---|
| (1) Reached | `POST /api/sales/accounts/import` (confirm step, `apps/web/src/app/api/sales/accounts/import/route.ts`) -> `crm_import_apply`; [C sections 8.1 and 9.1](./sales-clients-and-agencies.md#91-import-safety-in-the-database) |
| (2) Record | Many `crm_organisations`, profiles, contacts, owners in one batch (up to 2000 organisations) |
| (3) Inputs | The company, the `.xlsx` workbook (4 MB, 2000 rows) and the preview's per-row fingerprints. **The caller supplies no batch key**: the server derives it as a SHA-256 of the company ID, the file hash and the sorted fingerprints (`batchKeyFor`, `apps/web/src/lib/crm/clients-agencies/import/apply.ts:44`, called from `import/service.ts:131`) and passes it to `crm_import_apply` as `p_batch_key` |
| (4) Permissions | Sales grant for the company; per row the edit rules; owner assignment needs `assign_owner` |
| (5) Starting states | The preview must still match: otherwise **nothing** is applied (`preview_stale`) |
| (6) Changes | Creates new organisations, fills only empty fields, adds contacts, assigns verified owners; never overwrites |
| (7) Side effects | One `crm_import_batches` row; advisory locks per name and website domain |
| (8) Verify | The Result screen counts; directory search for sample rows; re-running a preview shows "nothing to change" |
| (9) STOP | **Yes**: bulk change of many shared records. Approver: a founder or the data owner; only after the person has seen the preview counts |
| (10) Retry | **Replaying the exact same request** (same company, same workbook bytes, same fingerprints), for example after a timeout, derives the same key, so the database returns the first result (`repeated: true`) and changes nothing more. **A fresh preview is not a replay**: it recomputes the fingerprints against the database as it is now and may describe a new batch (a different key). If the confirm answers `preview_stale`, nothing was applied: get a fresh preview and have a person review its counts before confirming again; do not resubmit the stale request. After an unclear result, read the Result screen or search the directory before acting again |
| (11) Surface | UI/API over DB function |

#### `sales.outreach.assign`
| Field | Entry |
|---|---|
| (1) Reached | `assignOutreach` (`apps/web/src/lib/actions/outreach.ts`) -> `crm_assign_outreach`; [C section 10.1](./sales-clients-and-agencies.md#101-control-reference) |
| (2) Record | `crm_outreach` rows (one open per account per company) |
| (3) Inputs | Up to 200 accounts, assignee, target date (required), objective (500 chars) |
| (4) Permissions | `assign_owner` (founder implies); assignee needs a grant |
| (5) Starting states | Account not archived; a second assignment REASSIGNS the open outreach |
| (6) Changes | `crm_outreach` + `crm_outreach_events` ("assigned" or "reassigned") |
| (7) Side effects | The new assignee reads the full history, the former assignee loses access to it; no notification |
| (8) Verify | `/sales/outreach` All outreach and the account page |
| (9) STOP | **Yes**: bulk assignment of work to a person. Approver: a founder or the `assign_owner` holder |
| (10) Retry | Idempotent per account ("already" for the same person) under an advisory lock |
| (11) Surface | UI over DB function |

#### `sales.outreach.log_activity`
| Field | Entry |
|---|---|
| (1) Reached | `logOutreachActivity` -> `crm_outreach_log`; [C section 10.1](./sales-clients-and-agencies.md#101-control-reference) |
| (2) Record | `crm_outreach_events` |
| (3) Inputs | Kind (call, email, meeting), date (not in the future), outcome that fits the kind (required), note (1000), optional next action and due date |
| (4) Permissions | The assignee or an `assign_owner` holder |
| (5) Starting states | Outreach not closed |
| (6) Changes | Event row; last contact; the first activity moves Not started to In progress |
| (7) Side effects | None external |
| (8) Verify | Account page Outreach history |
| (9) STOP | No |
| (10) Retry | **Duplicate risk** |
| (11) Surface | UI over DB function |

#### `sales.outreach.set_next_action`
| Field | Entry |
|---|---|
| (1) Reached | `setOutreachNextAction` -> `crm_outreach_set_next` |
| (2) Record | `crm_outreach` |
| (3) Inputs | Text (300), due date |
| (4) Permissions | The assignee or an `assign_owner` holder |
| (5) Starting states | Not closed |
| (6) Changes | Next action and due; history entry |
| (7) Side effects | None |
| (8) Verify | Outreach card "Next action" |
| (9) STOP | No |
| (10) Retry | Idempotent (repeats the history entry) |
| (11) Surface | UI over DB function |

#### `sales.outreach.set_status`
| Field | Entry |
|---|---|
| (1) Reached | `setOutreachStatus` -> `crm_outreach_set_status` |
| (2) Record | `crm_outreach` |
| (3) Inputs | Status (not started, in progress, waiting for reply, meeting booked, closed); closing needs a reason (500) |
| (4) Permissions | The assignee or an `assign_owner` holder |
| (5) Starting states | Not closed; Enquiry raised can only be followed by Closed |
| (6) Changes | Status; history entry; Closed is final |
| (7) Side effects | None |
| (8) Verify | Status badge |
| (9) STOP | **Conditional yes** for Closed (final). Approver: the assignee or a lead |
| (10) Retry | Idempotent (same status returns without change) |
| (11) Surface | UI over DB function |

#### `sales.outreach.link_inquiry`
| Field | Entry |
|---|---|
| (1) Reached | `linkOutreachInquiry` -> `crm_outreach_link_inquiry` (also called by `createOpportunity` for "Create enquiry") |
| (2) Record | `crm_outreach` |
| (3) Inputs | An enquiry of the same company on which the account is agency or end client |
| (4) Permissions | The assignee or an `assign_owner` holder |
| (5) Starting states | Outreach open |
| (6) Changes | `opportunity_id`; status Enquiry raised |
| (7) Side effects | Events `inquiry_linked` and a status event |
| (8) Verify | Outreach card shows the linked enquiry |
| (9) STOP | No |
| (10) Retry | Repeats the event; sets the same link: read first |
| (11) Surface | UI over DB function |

### 3.8 Estimates (reference: [estimates](./sales-estimates-and-quotations.md); entries link there)

All estimate edits go through `crm_quote_load_editable` (owner/founder, estimate not finalised, enquiry open: "An issued quotation cannot be edited. Create a revision instead." errcode 55000; "A closed opportunity cannot change quotations"). Server actions are in `apps/web/src/lib/actions/quotations.ts`.

#### `sales.estimate.create`
| Field | Entry |
|---|---|
| (1) Reached | `createQuotation`; `crm_quote_create` then `crm_quote_save_header` (format marker) |
| (2) Record | New `crm_proposals` row + `crm_quotations` extension; reference `EST-<code>-<year>-<nnnn>` |
| (3) Inputs | Enquiry id |
| (4) Permissions | Owner/founder |
| (5) Starting states | Enquiry not Won/Lost; company Sales settings exist |
| (6) Changes | The two rows; `crm_quote_counters` |
| (7) Side effects | Event `proposal` "vN estimate draft"; **nothing is sent** |
| (8) Verify | Estimates tab; the estimate page opens in Details |
| (9) STOP | No |
| (10) Retry | **Duplicate risk** (another estimate and number) |
| (11) Surface | UI over DB functions |

#### `sales.estimate.save_draft`
| Field | Entry |
|---|---|
| (1) Reached | `saveEstimateDraft` -> `crm_quote_save_header`, `crm_quote_save_section`, `crm_quote_save_line` |
| (2) Record | The draft estimate header, sections and lines |
| (3) Inputs | Details, items (description, unit, quantity, unit price, VAT), optional blocks |
| (4) Permissions | Owner/founder |
| (5) Starting states | Draft estimate; open enquiry |
| (6) Changes | Header, sections, lines (last write wins; content hash changes) |
| (7) Side effects | A pending approval bound to the old content is withdrawn when approval is requested again; that withdrawal writes one `approval` timeline entry ("Commercial approval request superseded", with the request, reason and actor; `20270126001900`) |
| (8) Verify | Reload the estimate page; totals |
| (9) STOP | No |
| (10) Retry | Idempotent for the same content; may create a section if a retry runs after a partial failure: read first |
| (11) Surface | UI over DB functions |

#### `sales.estimate.save_section`
| Field | Entry |
|---|---|
| (1) Reached | `saveQuotationSection` -> `crm_quote_save_section` (`apps/web/src/lib/actions/quotations.ts`) |
| (2) Record | A section of the draft estimate (new when no id is given) |
| (3) Inputs | Section title (and section id to rename) |
| (4) Permissions | Owner/founder (`crm_quote_load_editable`) |
| (5) Starting states | Draft estimate; open enquiry (refused: finalised, Won, Lost) |
| (6) Changes | Creates or renames a `crm_quotation_sections` row |
| (7) Side effects | Content hash changes (an approval requested earlier no longer matches); none external |
| (8) Verify | Section heading on the estimate page |
| (9) STOP | No |
| (10) Retry | Rename with an id: idempotent; create without an id: **duplicate risk** |
| (11) Surface | UI over DB function |

#### `sales.estimate.delete_section`
| Field | Entry |
|---|---|
| (1) Reached | `deleteQuotationSection` -> `crm_quote_delete_section` (`apps/web/src/lib/actions/quotations.ts`) |
| (2) Record | One `crm_quotation_sections` row by id |
| (3) Inputs | Section id |
| (4) Permissions | Owner/founder (`crm_quote_load_editable`) |
| (5) Starting states | Draft estimate; open enquiry (refused: finalised, Won, Lost) |
| (6) Changes | Deletes the section **and all its items** (`crm_quote_delete_section` deletes `crm_quotation_lines` of the section first) |
| (7) Side effects | Content hash changes (an approval requested earlier no longer matches); none external |
| (8) Verify | The section is gone from the estimate page |
| (9) STOP | **Conditional yes**: deletes the section's items too; confirm with the person |
| (10) Retry | Second call refused (not found) |
| (11) Surface | UI over DB function |

#### `sales.estimate.delete_line`
| Field | Entry |
|---|---|
| (1) Reached | `deleteQuotationLine` -> `crm_quote_delete_line` (`apps/web/src/lib/actions/quotations.ts`) |
| (2) Record | One `crm_quotation_lines` row by id |
| (3) Inputs | Line id |
| (4) Permissions | Owner/founder (`crm_quote_load_editable`) |
| (5) Starting states | Draft estimate; open enquiry (refused: finalised, Won, Lost) |
| (6) Changes | Deletes the item from the draft |
| (7) Side effects | Content hash changes (an approval requested earlier no longer matches); none external |
| (8) Verify | The item is gone; totals change |
| (9) STOP | Conditional yes: confirm with the person |
| (10) Retry | Second call refused (not found) |
| (11) Surface | UI over DB function |

#### `sales.estimate.set_line_image`
| Field | Entry |
|---|---|
| (1) Reached | `setQuotationLineImage` -> `crm_quote_save_line` (patch `image_file_id`) (`apps/web/src/lib/actions/quotations.ts`) |
| (2) Record | One `crm_quotation_lines` row |
| (3) Inputs | Line id, section id, an enquiry file id (uploaded first with `sales.enquiry.upload_file`) or none |
| (4) Permissions | Owner/founder (`crm_quote_load_editable`) |
| (5) Starting states | Draft estimate; open enquiry (refused: finalised, Won, Lost) |
| (6) Changes | Sets or clears the item's picture |
| (7) Side effects | Content hash changes (an approval requested earlier no longer matches); none external |
| (8) Verify | The picture shows on the line and in a draft export |
| (9) STOP | No |
| (10) Retry | Idempotent |
| (11) Surface | UI over DB function |

#### `sales.estimate.reorder`
| Field | Entry |
|---|---|
| (1) Reached | `reorderQuotation` -> `crm_quote_reorder` (`apps/web/src/lib/actions/quotations.ts`) |
| (2) Record | Sections or lines of a draft estimate |
| (3) Inputs | Kind (sections or lines), scope, ordered ids |
| (4) Permissions | Owner/founder (`crm_quote_load_editable`) |
| (5) Starting states | Draft estimate; open enquiry (refused: finalised, Won, Lost) |
| (6) Changes | Positions |
| (7) Side effects | Content hash changes (an approval requested earlier no longer matches); none external |
| (8) Verify | The new order on the page |
| (9) STOP | No |
| (10) Retry | Idempotent |
| (11) Surface | UI over DB function |

#### `sales.estimate.request_approval`
| Field | Entry |
|---|---|
| (1) Reached | `requestQuotationApproval` -> `crm_quote_request_approval` -> `crm_request_approval` |
| (2) Record | New `crm_approvals` row bound to the estimate's content hash |
| (3) Inputs | Estimate id |
| (4) Permissions | Owner/founder |
| (5) Starting states | Draft estimate; policy `required`; none pending (an older pending request for different content is withdrawn automatically). **No inherited terms** (refused by the app, and by the database since `20270111000100_crm_quote_terms_guard.sql`) |
| (6) Changes | `crm_approvals` (`pending`, `quote_content_hash`) |
| (7) Side effects | Event `approval`; founders see it on My Day |
| (8) Verify | Estimate page "Waiting for a founder" |
| (9) STOP | No |
| (10) Retry | Safe: refused while one is pending for the same content |
| (11) Surface | UI over DB function |

#### `sales.estimate.decide_approval`
| Field | Entry |
|---|---|
| (1) Reached | `decideQuotationApproval` -> `crm_quote_decide_approval` -> `crm_decide_approval` |
| (2) Record | `crm_approvals` row |
| (3) Inputs | Decision, instruction, and the content hash the reviewer's screen was rendered with |
| (4) Permissions | A Sales founder only |
| (5) Starting states | `pending`, and the content unchanged since the request and since the screen was opened (else refused: "changed after you opened it") |
| (6) Changes | `state`, `decided_by`, `decided_at` |
| (7) Side effects | Event `approval` |
| (8) Verify | Estimate page approval line |
| (9) STOP | **Yes**: founder decision. A worker must never decide |
| (10) Retry | Safe: second call refused |
| (11) Surface | UI over DB function |

#### `sales.estimate.finalise`
| Field | Entry |
|---|---|
| (1) Reached | `issueQuotation` -> `crm_quote_issue` (UI word: Finalise); pinned pictures are copied first by the server |
| (2) Record | The estimate: `crm_quotations.issued_at`, a frozen `crm_quotation_snapshots` row |
| (3) Inputs | Complete estimate: currency, VAT, bill-to, at least one item, no empty section, valid dates, milestones adding up; issuing company has a legal name |
| (4) Permissions | Owner/founder; if policy `required`, a founder's approval of this exact content |
| (5) Starting states | Draft estimate; open enquiry; **the draft carries no inherited terms** (app: `ensureEstimateFormat`; database since `20270111000100_crm_quote_terms_guard.sql`, applied on hosted by the owner, owner-confirmed: "Replace the terms carried over into this draft with the current estimate format before finalising it (estimate page, Details step). Nothing was changed"; do `sales.estimate.replace_inherited_terms` first, which is itself stop-and-ask) |
| (6) Changes | `issued_at`, `issued_by`, `issue_date`; snapshot (immutable); **earlier revisions of the same reference that were draft or sent become superseded** |
| (7) Side effects | Event `proposal` "<ref> rev N issued"; **changes no stage and creates no reservation or Zoho row; sends nothing**; exports now come from the frozen snapshot |
| (8) Verify | Estimate page shows "finalised"; the PDF download carries no DRAFT marking; the Estimates tab badge |
| (9) STOP | **Yes**: freezes a client-facing document and supersedes earlier revisions; irreversible (a change needs a new revision). Approver: the enquiry owner (and a founder where policy requires) |
| (10) Retry | **Read first.** The database refuses a second finalisation (`crm_quote_issue` loads the estimate through `crm_quote_load_editable`, which refuses a finalised one), but the server copies the logo and item pictures (`pinAssets` in `issueQuotation`, `apps/web/src/lib/actions/quotations.ts`) BEFORE it calls the function, so a repeat can repeat that copying. After an unclear result (timeout, error page), reread the estimate and check whether its frozen snapshot exists (the page shows "finalised", the badge, a download without DRAFT marking) before retrying; retry only while it is still a draft. Clean-up of pinned copies made before a failed finalise: `Unverified`. Finalising sends nothing, reserves nothing and does not move the enquiry stage (see rows 6 and 7) |
| (11) Surface | UI over DB function |

#### `sales.estimate.create_revision`
| Field | Entry |
|---|---|
| (1) Reached | `createQuotationRevision` -> `crm_quote_create_revision` |
| (2) Record | New draft revision (same reference, revision + 1) |
| (3) Inputs | A finalised estimate |
| (4) Permissions | Owner/founder |
| (5) Starting states | Estimate finalised; no unissued revision exists; enquiry open |
| (6) Changes | New `crm_proposals` + `crm_quotations` + copied sections and lines |
| (7) Side effects | Event `proposal` "<ref> rev N draft"; the copy needs its own approval and its own finalise |
| (8) Verify | New version in the list |
| (9) STOP | No |
| (10) Retry | Safe: a second call is refused ("already an unissued revision") |
| (11) Surface | UI over DB function |

#### `sales.estimate.replace_inherited_terms`
Added 2026-11-15 (PR #98 from `claude/pr1-quotation-revisions-estimate-stage`: **merged** as `5063812` (2026-11-15); required CI green on head `6c5d207`; hosted migrations (install-order rows 39 and 40) applied and verified, owner-confirmed, not run by Claude; Production not verified by Claude). It uses the existing `crm_quote_save_header`; the database then lets the draft be finalised (`20270111000100_crm_quote_terms_guard.sql`).

| Field | Entry |
|---|---|
| (1) Reached | Estimate page of a draft that still carries inherited terms: "Replace with the current estimate format", then the dialog "Yes, replace the terms": `replaceInheritedTerms` (`lib/actions/quotations.ts`); `crm_quote_save_header(p_proposal, {terms_label, terms})` |
| (2) Record | `crm_quotations` row of that draft |
| (3) Inputs | The fingerprint of the terms the screen showed (`termsReviewFingerprint`) |
| (4) Permissions | Owner/founder (`crm_require_owner_or_founder` inside the function), Sales access to the company |
| (5) Starting states | A draft (not finalised) whose `terms_label` is not an estimate marker or whose `terms` hold a clause other than Assumptions and Next steps; the stored terms still equal what was shown (otherwise refused, nothing written) |
| (6) Changes | `terms_label` becomes the current estimate marker; `terms` keeps only the person's Assumptions and Next steps. Nothing else. **The revision it was copied from, its snapshot and its files are not touched** |
| (7) Side effects | The content hash changes, so an approval requested before it is void (none can exist: approval is refused while the terms are inherited) |
| (8) Verify | The page shows "Terms: current estimate format (selected)"; `crm_quotations.terms_label = 'estimate-format:2'` |
| (9) STOP | **Yes**: it decides what terms a client document will carry. Approver: the enquiry owner, having read the carried-over clauses |
| (10) Retry | Safe: a second call finds nothing to replace and writes nothing |
| (11) Surface | UI over DB function. Not a JARVIS action |

#### `sales.estimate.record_sent`
**Changed 2026-11-15 (PR #98 from `claude/pr1-quotation-revisions-estimate-stage`: **merged** as `5063812` (2026-11-15); required CI green on head `6c5d207`; hosted migrations (install-order rows 39 and 40) applied and verified, owner-confirmed, not run by Claude; Production not verified by Claude; migration `20270111000200`): it never moves the enquiry's stage.** Fields (3), (5), (6), (7) and (8) below are rewritten; history: added (2026-11-11, branch `claude/events-first-edition-calendar`, PR #79 not merged at the time of writing; migration `20261228000100_crm_estimate_sent_stage.sql`, **not applied by Claude, hosted status `Unverified`**).

| Field | Entry |
|---|---|
| (1) Reached | Estimates tab, "Record estimate as sent" on a finalised revision: `recordEstimateSent` (`crm.ts`); `crm_record_estimate_sent(p_proposal, p_sent_on, p_move, p_expected_version)` |
| (2) Record | New `crm_estimate_sends` row (one per estimate revision; `proposal_id` is the exact revision) |
| (3) Inputs | The date it was actually sent (not in the future, not before the estimate was finalised). `p_move` is always sent as `false` and the function ignores it |
| (4) Permissions | Owner/founder, with Sales access to the enquiry's company |
| (5) Starting states | The estimate is finalised and not replaced by a later revision; not yet recorded; the enquiry is not Won or Lost (On hold is allowed: only the record is made) |
| (6) Changes | The record only (`proposal_id` = the exact revision, `reference`, `revision`, `sent_on`, `recorded_by`, `recorded_at`). The enquiry's stage, `stage_changed_at` and version are not changed. **The estimate's proposal row is not changed** (it never becomes `sent`; no proposal is superseded) |
| (7) Side effects | Event `proposal` ("Estimate <ref> rev N recorded as sent on <date>", the revision id in `reason`). No stage event. It unlocks no stage: it is evidence for neither Proposal sent nor Quote sent. **Nothing is sent to the client by the system** |
| (8) Verify | "Sent to client <date>", "recorded <date and time> by <name>" on the revision's row; the timeline line; the stage unchanged |
| (9) STOP | **Yes**: records that an estimate went to the client. Approver: the enquiry owner, with the real send date |
| (10) Retry | Safe: a second call for the same revision is refused ("already recorded as sent") |
| (11) Surface | UI over DB function. **Not a JARVIS action**: JARVIS neither records an estimate as sent nor moves an enquiry to or from Estimate sent |

### 3.9 JARVIS actions (reference: [JARVIS](./jarvis.md); surface "JARVIS action")

JARVIS is the Enginious OS assistant (OFF by default, owner-switched pilot; **not** hosted-applied). A JARVIS action is a **typed, registered** action reached only from the JARVIS panel's review card: `propose` never writes, a server-issued **proof** (a keyed MAC over the person, company, action, target, version, expiry, proof id and the exact payload text) binds the reviewed values, and the write goes through ONE definer function that **verifies that proof inside the database first** (a confirmation id and hash invented by a caller write nothing; no proof key set = fail closed), then records a ledger row and calls the existing function in the same transaction ([`jarvis.md`](./jarvis.md) section 6.1). Worker rule 4 applies unchanged: **stop-and-ask is "yes" for every write**: the person reviews and presses the button. "Disabled" actions are registered (so the panel lists them as "Not available yet") and refuse every call.

**Stages 2 to 4 (PR #77, merged 2026-11-11 as `720f785`):** three more JARVIS capabilities exist and **none of them changes data, so none is a catalogue action**: `jarvis.sales.lookup.run` (follow-ups, open enquiries, enquiries with no recorded activity, one enquiry's status, what needs attention), `jarvis.sales.summary.run` (count-based summaries for a period and a summary of one enquiry) and `jarvis.sales.estimate.scope_draft` (scope wording to copy; no prices, no estimate created). Reference: [`jarvis.md`](./jarvis.md) section 15; rules: [`jarvis-rulebook.md`](./jarvis-rulebook.md) sections 2 and 3. The six write and draft entries below are unchanged in what they may do. **Every other action in this catalogue is NOT a JARVIS tool**: Won, Lost, hold, resume, reopen, handover, owner and access changes, shared-contact edits, imports, file removal, financial approval and everything about estimates and proposals except scope wording stay on their screens; JARVIS explains and links. For the entries below, the provider rule is now provenance: a working price, budget, rate or cost the person supplies goes with their text; nothing from the record is attached by these six actions.

**Milestone 3 (PR #74, merged 2026-11-10 as `b7fc31e`):** the rules for every JARVIS capability are now in [`jarvis-rulebook.md`](./jarvis-rulebook.md), enforced by the server. Two capabilities were added that change no data and are therefore not catalogue actions: `jarvis.sales.chat.reply` (general answers and drafts to copy; reads no record) and `jarvis.sales.followups.overdue` (a read-only list of the signed-in person's own open overdue follow-ups for the selected company; see [`sales-followups.md`](./sales-followups.md) for the page it mirrors). `jarvis.sales.help.answer` now answers only from the published staff guidance and calls no provider. For the entries below (rulebook section 3): the text a person submits for the task goes to the provider as written, prices, rates and client budgets included; nothing from the enquiry record is attached (`draft_reply` and `update` send only the pasted text or the request); genuinely restricted material and a brief marked as not for external sharing are not sent; `create_from_brief` puts the model's **summary** in the Brief field of the review card (accepted only when it is a summary: the pasted text handed back is refused and a sentence instructing JARVIS is dropped); **when there is no usable summary the card says so and the Brief field holds the person's own text, explicitly labelled as not a summary** (empty when it does not fit); the pasted text itself is not saved; the value is filled only from one clearly stated client budget, and "Agency call (outbound)" is kept as the source only when the text shows Enginious made the contact (rulebook section 3.1; `apps/web/src/lib/jarvis/sales/brief-outbound.ts`, `enquiry-create-from-brief.ts`).

#### `jarvis.sales.enquiry.create_from_brief`
| Field | Entry |
|---|---|
| (1) Reached | The JARVIS panel (launcher, right edge): paste a brief, review the card, press **Create enquiry**. Server actions `jarvisSend`, `jarvisReview`, `jarvisConfirm`, `jarvisStatus` (`apps/web/src/lib/actions/jarvis.ts`); action `apps/web/src/lib/jarvis/sales/enquiry-create-from-brief.ts`; database wrapper `jarvis_create_enquiry` (`20261223000100_jarvis_platform.sql`), which verifies the database proof (issued by the server only inside the confirmation request, never given to the browser) and then calls `crm_create_opportunity` |
| (2) Record | New `crm_opportunities` row (same as `sales.enquiry.create`); a `jarvis_action_ledger` row keyed by the confirmation id |
| (3) Inputs | The `sales.enquiry.create` field set (title, source, agency and/or end client, currency, value, budget note, brief summary, dates, location, technologies, scope, waiting on, next action title, date, type). Owner is always the approver. Organisations are chosen from visible, role-correct records: **never created**. Contacts: none (added on the page) |
| (4) Permissions | JARVIS pilot on (global switch, allowlist, company list), write switch on, an active Sales grant for the company, then the existing rules of `crm_create_opportunity` (company settings, organisation roles, technologies). Refused: everyone else, with no side effect; the wrapper adds no privilege |
| (5) Starting states | None (creates). The company must have Sales settings; likely duplicates must be acknowledged on the card |
| (6) Changes | As `sales.enquiry.create` (enquiry, reference counter, first open follow-up for the approver) plus the ledger row |
| (7) Side effects | Events `created` and a second `created` event "created through JARVIS" (actor = the approver). The pasted brief is sent to the AI provider; **nothing is stored of it** (no text in the ledger, no chat history) |
| (8) Verify | The panel shows the real reference only after reading the enquiry back; then as `sales.enquiry.create` (page, stage New enquiry, owner = approver, one open follow-up, two timeline lines) |
| (9) STOP | **Yes**: the person must review the card and press Create enquiry; a chat message can never confirm. Ask if a duplicate is flagged |
| (10) Retry | **Idempotent per confirmation id (the jti in the review token and in every database proof derived from it)**: a repeat of the confirmation request with the same review token (double click, retry after a timeout, restart) within its 15 minutes gets a FRESH short-lived database proof for the SAME confirmation id and returns the ORIGINAL result, creating nothing; any edited value needs a new proposal and a NEW review token (refused by the app as `values_changed`; an old proof cannot be reused with a modified payload and the database refuses it). After an unknown answer use the read-only status ("Checking the original result"); never create again |
| (11) Surface | **JARVIS action** (UI-only, through the panel); not callable by the model or by chat text |

Part 2 added the other six Sales actions, **all enabled when the pilot is on** (simulated provider only; live provider unverified). They share the platform of the entry above: `propose` never writes and returns only a **review token** (verified by the app server alone; useless to the database); the **database proof** (person, company, action, target, the exact payload text, the same confirmation id and (update, status) the record version) is issued by the server only inside the explicit confirmation request, after it re-verified the token, the access and the values, is never returned to the browser, and is **verified inside the database by every write wrapper before anything is written**; every write is ONE definer wrapper (`20261223000100_jarvis_platform.sql`, helpers `jarvis_ledger_enter/_done/_fail`) that records the ledger row and calls the existing function(s) in the same transaction. Stop-and-ask is "yes" for every write. Reference: [`jarvis.md`](./jarvis.md) section 2.

#### `jarvis.sales.draft_reply`
| Field | Entry |
|---|---|
| (1) Reached | JARVIS panel, mode "Draft a reply", on an enquiry page (or with its reference); `apps/web/src/lib/jarvis/sales/draft-reply.ts` |
| (2) Record | None written. Read: the enquiry and its organisation names (the person's own session) |
| (3) Inputs | An authorised enquiry plus the pasted conversation (provider gets the enquiry's reply facts and the text; never the internal value, owner or ids) |
| (4) Permissions | JARVIS pilot on (global switch, allowlist, company list) and an active Sales grant for the company; the enquiry visible in the selected company. No write switch needed (it writes nothing) |
| (5) Starting states | Any enquiry the person can see, not of another company |
| (6) Changes | Nothing |
| (7) Side effects | None. A draft (subject, body) with a Copy button; unconfirmed prices, dates, availability and promises listed above it by code |
| (8) Verify | Panel only |
| (9) STOP | No confirmation exists (nothing to confirm); the person reads and copies. Never sent: JARVIS has no send and no inbox |
| (10) Retry | Not a write: repeat freely (each draft counts one against the daily limit) |
| (11) Surface | **JARVIS action** (UI-only, through the panel); not callable by the model or by chat text |

#### `jarvis.sales.help.answer`
| Field | Entry |
|---|---|
| (1) Reached | JARVIS panel, mode "Ask how something works" or a short how-to sentence; `sales/help-answer.ts`, `help/guidance.ts` |
| (2) Record | None; reads no record |
| (3) Inputs | A question (max 1000 characters). Answered from reviewed guidance (no provider) or, for a general non-app question, by the model with the question alone |
| (4) Permissions | JARVIS pilot on (global switch, allowlist, company list) and an active Sales grant for the company (to open the panel) |
| (5) Starting states | Any |
| (6) Changes | Nothing |
| (7) Side effects | None. Shows the guidance with links to real screens |
| (8) Verify | Panel only |
| (9) STOP | No confirmation (read only) |
| (10) Retry | Read only: repeat freely |
| (11) Surface | **JARVIS action** (UI-only, through the panel); not callable by the model or by chat text |

#### `jarvis.sales.organisation.register`
| Field | Entry |
|---|---|
| (1) Reached | JARVIS panel, mode "Register a client or agency"; `sales/organisation-register.ts`; wrapper `jarvis_register_organisation` |
| (2) Record | New `crm_organisations` row with this company's account profile (same as the Clients & Agencies create); a ledger row |
| (3) Inputs | Name, then (separate step) type (agency, direct, end client, technology; at least one), country, website, place, note. No owner, lead source, exhibition or contacts |
| (4) Permissions | JARVIS pilot on (global switch, allowlist, company list) and an active Sales grant for the company + the write switch; then the existing rules of `crm_create_organisation_profile` |
| (5) Starting states | No same-name or same-website organisation unless the person ticked it as different |
| (6) Changes | As Clients & Agencies create (organisation, profile) |
| (7) Side effects | None beyond the ledger |
| (8) Verify | The panel shows the real name only after reading the organisation back; a link to its account page |
| (9) STOP | **Yes**: the details card has its own button; a same-name organisation needs an explicit "different" tick |
| (10) Retry | **Idempotent per confirmation id (jti)**: a repeat returns the ORIGINAL result; N parallel calls create one; after an unknown answer use the read-only status |
| (11) Surface | **JARVIS action** (UI-only, through the panel); not callable by the model or by chat text |

#### `jarvis.sales.enquiry.update`
| Field | Entry |
|---|---|
| (1) Reached | JARVIS panel, mode "Update an enquiry", on an enquiry page; `sales/enquiry-update.ts`; wrapper `jarvis_update_enquiry` |
| (2) Record | The enquiry (existing row); a ledger row |
| (3) Inputs | ONLY: title, brief, event start, event end, installation, location, technologies, scope, waiting on, budget note (the allowlist, in code and SQL). Not: owner, stage, agency, end client, value, currency, payment terms, exclusions, risks, evidence, files, proposals, Zoho, handover, closure |
| (4) Permissions | JARVIS pilot on (global switch, allowlist, company list) and an active Sales grant for the company + the write switch; then `crm_update_opportunity`: the owner or a Sales founder; refused for a Lost enquiry |
| (5) Starting states | The record version must still be the reviewed one |
| (6) Changes | As `sales.enquiry.edit_details` for those fields (version +1) |
| (7) Side effects | The usual "Details changed" event plus one "Changed through JARVIS" event (actor = approver) |
| (8) Verify | Read back; the card showed before -> after |
| (9) STOP | **Yes**: Save changes; a changed enquiry needs a fresh review |
| (10) Retry | **Idempotent per confirmation id (jti)**; a repeat returns the original although the version moved on; a stale version is refused (by the app and by the database, which writes nothing for it) and shown; an edited value needs a new proof |
| (11) Surface | **JARVIS action** (UI-only, through the panel); not callable by the model or by chat text |

#### `jarvis.sales.enquiry.change_stage`
| Field | Entry |
|---|---|
| (1) Reached | JARVIS panel, mode "Change status", on an enquiry page; `sales/enquiry-stage.ts`; wrapper `jarvis_change_stage` |
| (2) Record | The enquiry; a ledger row |
| (3) Inputs | The stage, ONE step in either direction among the six working stages JARVIS knows (New enquiry to Negotiation, **without Estimate sent**: JARVIS does not move an enquiry to or from it, and `jarvis_change_stage` refuses it since `20261228000100`). Proposal sent only with a proposal recorded as sent or accepted; Quote sent only with the Zoho quote reference. Won, Lost, On hold, reopen, handover: never (see `jarvis.md` section 2.2) |
| (4) Permissions | JARVIS pilot on (global switch, allowlist, company list) and an active Sales grant for the company + the write switch; then `crm_move_stage`: the owner or a Sales founder; closed or on-hold refused |
| (5) Starting states | The record version must still be the reviewed one |
| (6) Changes | As `sales.enquiry.move_stage` (stage, stage_changed_at, version +1) |
| (7) Side effects | The usual "Stage changed" event plus one JARVIS event; the open follow-up is untouched |
| (8) Verify | Read back; the card showed current and proposed stage, the evidence and the effects |
| (9) STOP | **Yes**: Move; a changed enquiry needs a fresh review |
| (10) Retry | **Idempotent per confirmation id (jti)**; stale version refused (nothing written); the database's own gates apply and are shown |
| (11) Surface | **JARVIS action** (UI-only, through the panel); not callable by the model or by chat text |

#### `jarvis.sales.meeting.record`
| Field | Entry |
|---|---|
| (1) Reached | JARVIS panel, mode "Meeting notes", on an enquiry page; `sales/meeting-record.ts`; wrapper `jarvis_record_meeting` |
| (2) Record | A `crm_activities` row and (optionally) a `crm_follow_ups` row on the enquiry; a ledger row |
| (3) Inputs | Notes (provider gets only the notes). Activity: type, text, optional date, internal flag. Follow-up: title, date, time, type, assigned to the approver. A date is accepted only if the notes state it; otherwise the card asks |
| (4) Permissions | JARVIS pilot on (global switch, allowlist, company list) and an active Sales grant for the company + the write switch; then `crm_add_activity` (any Sales access; Lost refused) and `crm_create_follow_up` (a Won or Lost enquiry has none) |
| (5) Starting states | Not Lost; no follow-up on a Won enquiry |
| (6) Changes | As Add update with Plan the next step, in one transaction |
| (7) Side effects | One "through JARVIS" event |
| (8) Verify | Read back; the card showed both items |
| (9) STOP | **Yes**: ONE button saves both or neither (no half-state) |
| (10) Retry | **Idempotent per confirmation id (jti)**; both writes commit together or not at all |
| (11) Surface | **JARVIS action** (UI-only, through the panel); not callable by the model or by chat text |

### 3.10 Operations planning (references: [enquiries 4.6](./sales-enquiries.md), [Operations](./operations.md) section 7; Projects & Tasks Phase 2B, merged as PR #86, merge `5b75ade`; migration `20270102000100` not applied by Claude)

All three are one database function, `crm_set_ops_planning(id, flag, fields, expected_version)` (`supabase/migrations/20270102000100_ops_phase2b.sql` section 2). None books, reserves or creates anything. Operations never sees value, currency, budget, payment terms, the brief, scope, exclusions, risks, estimates, proposals, files or activity notes, flagged or not.

#### `sales.ops.set_planning`
| Field | Entry |
|---|---|
| (1) Reached | `setOpsPlanning` (`apps/web/src/lib/actions/crmOps.ts`) from **Flag for Operations planning** and **Edit planning details** on the enquiry's Overview tab, panel Operations planning; function `crm_set_ops_planning` with flag true |
| (2) Record | The enquiry (`crm_opportunities`), identified by its id; version checked |
| (3) Inputs | Expected decision date (optional), dismantling date (optional), **Dates are tentative** (tick, on by default), expected teams (any of Engineering, Content, Programming, Installation, Warehouse), Still to confirm (up to 1000), Note for Operations (up to 1000). Every field of the dialog is sent, so an emptied field is cleared |
| (4) Permissions | Owner/founder (`crm_require_owner_or_founder`). Refused: anyone else with a Sales grant (they see the panel without buttons); an unknown field name; a value in the wrong form ("Check the planning details: ..."; a date that is not a real date is refused in the form with "Use a valid date") |
| (5) Starting states | Any stage except Lost ("A lost enquiry cannot be flagged for Operations planning"). Allowed on a Won enquiry |
| (6) Changes | `crm_opportunities`: `ops_flagged_at` and `ops_flagged_by` (kept if already set), `ops_decision_date`, `ops_dates_tentative`, `ops_dismantle_date`, `ops_teams`, `ops_to_confirm`, `ops_note`; `version` plus one |
| (7) Side effects | On first flagging (or flagging again after a removal): event `details_changed` with the note "Flagged for Operations planning", and the in-app notice `project_ops_enquiry_flagged` ("Sales flagged <reference> for Operations planning") to each holder of the Operations Manager right for that company. The enquiry appears in Operations > Upcoming Work with the allowlisted fields. Editing details later sends no notice |
| (8) Verify | The panel shows "Flagged on <date>" and the saved fields; the timeline shows "Flagged for Operations planning"; an Operations Manager sees the enquiry in `/operations/upcoming` |
| (9) STOP | Conditional: ask before flagging for the first time unless the person asked for it. It shows the enquiry's dates, place, technologies and linked edition to Operations Managers and notifies them. Never put prices or commercial terms in the two text fields |
| (10) Retry | Safe: the version check refuses a stale repeat; an identical repeat rewrites the same values, keeps the flag date and sends no second notice (it is sent only when the enquiry was not flagged before) |
| (11) Surface | UI over DB function |

#### `sales.ops.remove`
| Field | Entry |
|---|---|
| (1) Reached | `removeOpsPlanning` from **Remove from Operations planning** (confirmation dialog); function `crm_set_ops_planning` with flag false and no fields |
| (2) Record | The enquiry; version checked |
| (3) Inputs | None |
| (4) Permissions | Owner/founder |
| (5) Starting states | Flagged; any stage, Lost included |
| (6) Changes | `ops_flagged_at` and `ops_flagged_by` cleared; `version` plus one. The planning fields Sales entered and the row Operations recorded are kept |
| (7) Side effects | Event `details_changed` with the note "Removed from Operations planning". The enquiry leaves Upcoming Work on the next read. No notice. Nothing was booked, so nothing is released |
| (8) Verify | The panel returns to "Operations cannot see this enquiry until it is flagged."; the timeline shows the removal |
| (9) STOP | No |
| (10) Retry | Safe: the version check refuses a stale repeat; removing an unflagged enquiry changes only the version |
| (11) Surface | UI over DB function |

#### `sales.ops.answer_question`
| Field | Entry |
|---|---|
| (1) Reached | `answerOpsQuestion` from **Send answer to Operations** / **Replace the answer** under Question from Operations; function `crm_set_ops_planning` with flag null (the flag is left as it is: an answer never flags an enquiry) and the one field `answer` |
| (2) Record | The enquiry (version checked) and its `ops_enquiry_planning` row |
| (3) Inputs | The answer (required, up to 1000) |
| (4) Permissions | Owner/founder |
| (5) Starting states | Flagged, not Lost, and Operations has asked a question (the screen offers the box only then; the function stores the answer only where a question exists) |
| (6) Changes | `ops_enquiry_planning`: `answer`, `answered_by`, `answered_at`; the enquiry's `version` plus one |
| (7) Side effects | In-app notice `project_ops_sales_answered` ("Sales answered your question on <reference>") to the Operations Managers of the company, only when a question existed and the answer was stored. Operations reads the answer in Upcoming Work. No timeline event |
| (8) Verify | The panel shows "Answer from Sales, <time>" with the text |
| (9) STOP | No. The answer is read by Operations: no prices or commercial terms |
| (10) Retry | Safe: a repeat replaces the answer with the same text; a second notice is not added while the first is unread. The version check refuses a stale repeat |
| (11) Surface | UI over DB function |

### 3.11 Added on the branch `claude/pr2-sales-ops-projects-handover` (2026-11-15; PR #99 from `claude/pr2-sales-ops-projects-handover`: **merged** as `b1d1cdd` (2026-11-15); required CI green on head `c32163a`; hosted migrations (install-order rows 44 to 48) applied and their verifiers passed, owner-confirmed, not run by Claude; Production not verified by Claude)

Five actions. Each needs its migration (install-order rows 44 to 48); without it the control is not offered or says it is not available.

#### `sales.handover.set_site_contact`
| Field | Entry |
|---|---|
| (1) Reached | The **Site contact** select of the delivery brief form, saved with **Save draft**, **Save and submit** or **Save changes** (`saveHandoverCore`, `apps/web/src/lib/actions/projectsCore.ts`); `proj_set_handover_site_contact` |
| (2) Record | `proj_handover_site_contacts` row of the handover (one per handover; a copy of the Sales contact) |
| (3) Inputs | The handover; one of the enquiry's linked contacts, or none |
| (4) Permissions | The enquiry's owner or a Sales founder. Others: refused |
| (5) Starting states | Handover `draft`, `submitted` (no Project Manager yet) or `clarification_requested`. With the Project Manager, accepted or withdrawn: "This handover can no longer be edited" |
| (6) Changes | The copy (name, role, phone, e-mail), or its removal; handover `version + 1` when the contact changed |
| (7) Side effects | None (no notice). The copy is taken again at submission |
| (8) Verify | Handover page: Ready for handover, line Site contact; the brief preview |
| (9) STOP | No. Ask when it is unclear which contact is the site contact: do not guess one |
| (10) Retry | Safe: choosing the same contact again changes nothing |
| (11) Surface | UI over DB function |

#### `sales.ops_question.dismiss`
| Field | Entry |
|---|---|
| (1) Reached | **Dismiss** on a row of **Questions from Operations** (Follow-ups) (`dismissHandoverNotice`, `apps/web/src/lib/actions/crmHandoverNotice.ts`); `proj_mark_notifications_read` |
| (2) Record | The person's own `notifications` row of type `project_ops_question` |
| (3) Inputs | The notice id |
| (4) Permissions | Only the person the notice belongs to (the database changes the caller's own rows only) |
| (5) Starting states | An unread notice |
| (6) Changes | `read_at` on that notice. The question, the answer and the enquiry are untouched |
| (7) Side effects | The row leaves Follow-ups and My Day for that person only |
| (8) Verify | Reload Follow-ups: the row is gone; the question is still on the enquiry |
| (9) STOP | No. Dismissing is not answering: Operations is still waiting |
| (10) Retry | Safe |
| (11) Surface | UI over DB function |

#### `sales.outreach.set_contact`
| Field | Entry |
|---|---|
| (1) Reached | **Contact for this outreach**, **Save contact** on the account's Outreach section (`setOutreachContact`, `apps/web/src/lib/actions/outreach.ts`); `crm_outreach_set_contact` |
| (2) Record | `crm_outreach.contact_id` |
| (3) Inputs | The outreach; one of the account's own contacts, or none |
| (4) Permissions | The outreach's assignee, or `assign_owner` / founder |
| (5) Starting states | Outreach not closed |
| (6) Changes | The contact on the outreach |
| (7) Side effects | None. It is what Create enquiry carries into the New enquiry form |
| (8) Verify | The account page shows the contact chosen |
| (9) STOP | No |
| (10) Retry | Safe |
| (11) Surface | UI over DB function |

#### `sales.settings.set_follow_up_time_zone`
| Field | Entry |
|---|---|
| (1) Reached | **Save time zone** in the panel Follow-up time zone of Sales settings (`setFollowUpTimeZone`, `apps/web/src/lib/actions/crm.ts`); `crm_set_follow_up_time_zone` |
| (2) Record | `crm_company_settings.follow_up_time_zone` of one company |
| (3) Inputs | The company; an IANA zone name (never an offset) |
| (4) Permissions | `manage_settings` or founder of that company |
| (5) Starting states | The company has Sales settings |
| (6) Changes | The zone. **No follow-up is changed**: every stored due moment stays; it is shown on the new clock and Today is the new zone's day |
| (7) Side effects | Every screen of that company's follow-ups shows different clock times for the same moments from then on; audited by the settings table's trigger |
| (8) Verify | Settings shows the zone; a follow-up of that company shows the new place after its time |
| (9) STOP | **Yes: owner decision.** It changes what every Sales person of that company reads. Never set it on a guess from the company's country |
| (10) Retry | Safe (the same zone again changes nothing) |
| (11) Surface | UI over DB function |

#### `sales.enquiry.create` (changed)
The entry in section 3.1 stands, with three differences once migrations `20270112000300` and `20270112000400` are applied: (a) the forms send a submission identifier and the action calls `crm_create_enquiry`, so **retrying the same form is now safe**: it returns the enquiry already saved and creates nothing (the "Duplicate risk" in field (10) remains for a NEW form, a form without an identifier, a database without the function, and JARVIS, which has its own ledger); (b) raised from an outreach, creation and linking are one transaction and a second attempt returns the outreach's existing enquiry; (c) the source list has a ninth value, `outreach`. The next action's time is typed on the clock of the company the enquiry is for.

Other entries whose inputs changed with migration `20270112000500` (the date and time are typed on the company's clock; nothing else): `sales.follow_up.create`, `.reschedule`, `.complete`, `sales.enquiry.add_activity`, `.resume`, `.reopen`, `sales.account.follow_up.create`.

### 3.11 Microsoft-managed enquiry files (branch `claude/sweet-albattani-pojujf`; migration `20270126000100`, install-order row 89, **not installed**; local proof only; every Microsoft behaviour `Unverified`; a documented function is not an approved tool)

Server actions in `apps/web/src/lib/actions/crmCloudFiles.ts` (45 unit tests, stubbed Microsoft). Purposes are only `brief` or `other`: **commercial originals (purchase order, proposal, authorising e-mail, quotation, pricing-bearing files) are never Microsoft-managed** and a cloud file on a purchase-order row is refused in the screen and in the database (`crm_file_request_save`). Reference: `commercial-access-and-file-pilot.md` section 9.

#### `sales.cloud_file.start_upload`
| Field | Entry |
|---|---|
| (1) Reached | `startEnquiryUpload` (`crmCloudFiles.ts`) from Attach file > Upload file on a checklist row; creates a Microsoft upload session |
| (2) Record | The enquiry's Microsoft Working workspace (`file_workspaces`); no database row is written |
| (3) Inputs | Enquiry id, file name, **size in bytes (round 3: required)**, purpose `brief` or `other`. Round 3: returns an `attempt` token (see `register_upload`); with no `JARVIS_CONFIRMATION_SECRET` in a production-mode server no token is issued and every upload ends in the explicit selection |
| (4) Permissions | Gate: All of: environment switches, `file_pilot_enabled` and approved roots, `file_cloud_enabled('enquiry', id)` (a failed read says it could not be checked; false says off; no fallback to Supabase), then authority on the enquiry and `verifyWorkspaceRoot`; no Microsoft contact before all pass (`crmCloudGate`, `lib/m365/crm-gate.ts`) |
| (5) Starting states | Enquiry not Lost; name valid and allowed (`validateMicrosoftFileName`); name not already in the folder (case-insensitive). Refusal codes `commercial`, `name`, `name_conflict` (with `suggestedName`) |
| (6) Changes | Nothing in the database; a one-time upload address goes to the browser only |
| (7) Side effects | None; the address is never stored or logged |
| (8) Verify | The browser uploads, then `registerEnquiryUpload` finds the item; no Supabase Storage object exists |
| (9) STOP | No |
| (10) Retry | Safe to repeat; a name clash offers "name (2)" |
| (11) Surface | UI (`MicrosoftUpload` in `file-checklist-list.tsx`); no file bytes pass through the server action |

#### `sales.cloud_file.register_upload`
| Field | Entry |
|---|---|
| (1) Reached | `registerEnquiryUpload`; `crm_cloud_file_record` (service role, acts for the named person) |
| (2) Record | `crm_files` row of kind `cloud`: workspace, item id, revision, eTag, name, size, purpose, origin `uploaded` |
| (3) Inputs | Enquiry id, name, size (required with the receipt id), purpose, optional label, the completion receipt's item id, **eTag and cTag of the revision that finished, and the signed `attempt` token returned by `startEnquiryUpload` (round 3; the browser-supplied start time was removed: the start time now comes from the verified token)**. The token (`lib/m365/uploadAttempt.ts`, stateless HMAC under a key derived from `JARVIS_CONFIRMATION_SECRET`, 48 h) binds the signed-in person, the enquiry, the library, the folder, the exact name and size; one for another person, folder, name or size, an altered or expired one, or none proves nothing. The item id is only a hint: `verifyUploadedItem` re-reads it and proves library, folder, exact name and size, a reported revision, a creation time not before the start, **and that the file is still the revision that finished (a receipt without a cTag is `unproven`; a same-size edit after completion is `changed`; both give `unconfirmed` with candidates)** |
| (4) Permissions | Same gate |
| (5) Starting states | The upload finished with a receipt. **No receipt, no valid attempt token, a receipt without a revision tag, or a file changed after completion (lost reply, interruption, round 3) returns `unconfirmed` with the files of that name found in the folder as candidates and records nothing**; a file already recorded by another person is refused (`recorded_by_other`); other codes `not_found`, `size_differs`, `refused`, `stale` |
| (6) Changes | One `crm_files` reference row (same item and revision is one row); no storage path |
| (7) Side effects | No `crm_opportunity_events` row is written by `crm_cloud_file_record` (none in the migration; whether the app adds one is `Unverified`) |
| (8) Verify | Row in the Files list; the checklist row can then select it |
| (9) STOP | No |
| (10) Retry | Safe to repeat; never resends. Round 4: after `unconfirmed` the candidates are shown on the FIRST registration too; the person selects one (`selectEnquiryMicrosoftFile` on a row, `selectEnquiryFileReference` on the Files form) or presses Check again, which lists the folder and does not re-ask the unprovable claim; only a temporary failure (`retry`, `not_found`) re-asks the same claim; `changed` and `stale` are definitive; `incomplete` (folder not read completely) never says the file is absent |
| (11) Surface | UI over a service-only DB function |

#### `sales.cloud_file.select_for_checklist`
| Field | Entry |
|---|---|
| (1) Reached | `selectEnquiryMicrosoftFile`; `crm_cloud_file_record` (origin `selected`) then `crm_file_request_save` (status received) |
| (2) Record | A checklist row (`crm_file_requests`) and the `crm_files` reference |
| (3) Inputs | Enquiry id, row id, expected revision, item id, version id, **optional `replace` (round 3; honoured only on a Received row, set only by Add latest file)** |
| (4) Permissions | Same gate; owner or founder changes the list, as for any checklist change |
| (5) Starting states | Row not removed; revision current (stale screen refused); the row holds no file yet (`slot_full` otherwise: one file per row, enforced here only; `crm_file_request_save` has no single-slot check of its own, but its revision compare-and-swap under a row lock makes two simultaneous saves safe; round 3: `replace` on a Received row is the only way to change it); **a file already recorded on the enquiry as another purpose chosen for the Client brief row is refused as `purpose_mismatch`, nothing saved and its purpose not changed (no silent promotion)**; not a purchase-order row; item in the enquiry folder and an allowed type |
| (6) Changes | The row points at the file by reference and moves to received; no bytes are copied |
| (7) Side effects | As the existing `crm_file_request_save` (unchanged by the migration except refusing a cloud file on a purchase-order row) |
| (8) Verify | Row shows the file with Open |
| (9) STOP | No |
| (10) Retry | Stale revision refused with the latest shown; repeating selects the same reference. Round 4: a loser of a simultaneous save gets `row_changed` and the message that the file was recorded in the enquiry's file list, not deleted, and not linked to the row; "Add latest file" is offered only for `changed` or `missing` (never for `unknown`) |
| (11) Surface | UI over DB functions |

#### `sales.cloud_file.select_reference`
| Field | Entry |
|---|---|
| (1) Reached | `selectEnquiryFileReference` (`lib/actions/crmCloudFiles.ts`) from Add file (was Add a file or link; `file-forms.tsx`, the select adapter of `MicrosoftUpload`; round 4); `crm_cloud_file_record` (service role, origin `selected`) |
| (2) Record | A `crm_files` reference of kind `cloud` (item, revision, eTag, name, size, purpose, uploader = the selector) and its observation (`file_item_refs`, written by `crm_cloud_file_record` since row 91) |
| (3) Inputs | Enquiry id, item id, version id (the revision shown), purpose (`brief` or `other`), optional label |
| (4) Permissions | Gate `provision` (the same as an upload); commercial purposes are refused (`commercial`) before anything else |
| (5) Starting states | A fresh read by id: a file (not a folder or shortcut) in the workspace's drive, under this enquiry's root, supported name, size above zero, a reported revision equal to the one shown (`changed` otherwise, nothing recorded; `retry` when Microsoft could not be read); a file already recorded here as another purpose is refused `purpose_mismatch` and its purpose is never changed |
| (6) Changes | One reference row (the same item and revision is one row: the first record, its origin, purpose and uploader are kept; a later selection returns the same id). No checklist row is touched, nothing is set Received, no byte is read or copied, no second upload |
| (7) Side effects | Best-effort observation of the item (Check now records it again); the enquiry's file list changes |
| (8) Verify | The file appears in the Files list with Open; the record's origin is `selected` unless this exact revision was already recorded by its upload (then `uploaded`, kept as it was) |
| (9) STOP | No |
| (10) Retry | Safe to repeat; a stale screen is refused with the latest shown. Two people selecting the one candidate give one record |
| (11) Surface | UI over a server action and a service-only DB function |

#### `sales.cloud_file.upload_route`
| Field | Entry |
|---|---|
| (1) Reached | `getEnquiryUploadRoute` (`lib/actions/crmFiles.ts`) from Add file (was Add a file or link; `file-forms.tsx`); database function `file_cloud_enabled('enquiry', id)` via `lib/m365/uploadRoute.ts` |
| (2) Record | None |
| (3) Inputs | Enquiry id |
| (4) Permissions | Signed-in person; the database answers for the record |
| (5) Starting states | Any enquiry |
| (6) Changes | Nothing |
| (7) Side effects | None; no Microsoft contact |
| (8) Verify | `cloud` shows the Microsoft upload for a brief or other file; `legacy` the normal upload; `unknown` (a failed read) a warning and no upload. The existing private upload action (`prepareCrmUpload`, not a new entry) refuses a `brief` or `other` file for a Microsoft-managed enquiry before any storage authority and says to use the Microsoft upload; commercial purposes are never asked |
| (9) STOP | No |
| (10) Retry | Safe to repeat |
| (11) Surface | UI read |

#### `sales.cloud_file.open_address`
| Field | Entry |
|---|---|
| (1) Reached | `openEnquiryMicrosoftFile`; `crm_cloud_file_open`; folder: `openEnquiryMicrosoftFolder` (wraps the existing folder open); project side: `openHandoverMicrosoftInput` / `getHandoverInputUrl` |
| (2) Record | A `crm_files` cloud row (or a handover input) |
| (3) Inputs | File id (or input id) |
| (4) Permissions | Same gate plus the file's own visibility; handover: `proj_handover_input_access` rechecks clearance on the exact item and revision each time |
| (5) Starting states | **Which rule applies is decided on the server** (`lib/m365/workingPolicy.ts` `enquiryFilePolicy`, trusted connection): a standalone file (purpose `other`, on no checklist row) opens the **latest saved content of the same item** (`openLatestSavedContent`: same item id, drive and the **whole canonical workspace** (`verifyWorkspaceRoot`: recorded ancestry, inside Working, apart from Protected) plus folder ancestry (`isUnderRoot`) proved before AND after the address is issued (FC-1: a folder moved or renamed while the address is made refuses and returns no address); a change during issue is looked at again once, then refused as busy). A client brief, a checklist document, an unknown purpose or an unreadable classification keeps the **exact recorded revision** (content identity: revision, cTag, size; a rename still opens) under the enquiry folder, and a change says (recovery pass; neutral because this server message cannot know the person's controls or whether a row holds the file) "This file was changed in Microsoft after it was recorded, so only the recorded version can be opened. Nothing was opened. Use Check now to update the note beside the file, which says what can be done"; the note beside the file names Add latest file only for a document a Received row holds and only to the owner or a founder. Handover: under that enquiry's workspace root, the input, file and workspace proven the same in the database first; always the recorded clearance (unchanged); otherwise `changed`, "Ask Sales to clear the current version". Distinct refusals: missing (identity, never name), access refused, could not be checked (status unchanged), moved out of the folder |
| (6) Changes | Nothing is changed or stored: one temporary address returned once, issued together with the metadata it is bound to (`openLatestSavedContent` for a standalone file, `openRecordedRevision` for a recorded document) and a `notice` (a standalone file opened at a newer version says so) that an opened address may keep working until it expires |
| (7) Side effects | None; the address is not logged |
| (8) Verify | Browser opens or downloads at once |
| (9) STOP | No |
| (10) Retry | Safe to repeat; a changed recorded document on a Received row needs Add latest file on its row (owner or founder); a changed client brief that is on no row is not replaced by any screen step (the owner or a founder reviews it in Microsoft); a changed handover input needs a new clearance; nothing is relinked, approved or duplicated by an edit |
| (11) Surface | UI; read-like (mints an address) |

## 4. Actions that communicate outside the system

| Action or job | Reaches outside? | What leaves, to whom |
|---|---|---|
| **No automatic e-mail exists in the estimate flow.** Creating, approving, finalising or exporting an estimate sends nothing; `sendMailAsUser` is called only from `apps/web/src/lib/crm/reminders.ts` among Sales files (HR leave and approval mail is separate: `lib/actions/leave.ts`, `approvals.ts`) | No | Staff download the PDF or Excel and share it themselves. A person doing so is the external communication; it is outside the system and not recorded by it |
| Estimate PDF / Excel download (section 5) | Only when a person shares the file | The file contains the client's name, prices and the issuer's details |
| Accounts export (section 5) | Only when a person shares the file | Names, e-mail addresses and phone numbers of contacts |
| `sales.proposal.record_sent`, `sales.enquiry.move_stage` to Proposal sent or Quote sent | **No**; they record that a person sent something | Nothing is sent by the system |
| `sales.zoho.save_references` | **No**. Zoho Books is a recorded reference only: no Zoho API host or setting exists in the repository. The Zoho side is `Unverified` (hosted, outside the app) | Nothing |
| `sales.enquiry.add_link` | No | The app stores the address and never fetches it |
| Reminder e-mail (internal job, section 6) | **Yes, to Enginious staff only, never to clients**, when `CRM_REMINDER_EMAILS=on`, `CRM_REMINDER_FROM_EMAIL` is set and the company switch is on | A "Follow-up due / overdue / Hold review due / No next action" message to the enquiry owner or assignee through Microsoft Graph. Hosted state `Unverified` |
| In-app notices from handover steps | Inside the system | Rows in `notifications` for founders, `assign_pm` holders, the Project Manager, the sales owner and the preparer. `sales.handover_notice.dismiss` marks one of them read for its own receiver and sends nothing |

## 5. Read-only actions (no catalogue risk beyond data exposure)

| Read-only action | Reached through | Who can run it | What it exposes | Notes |
|---|---|---|---|---|
| Accounts export, filtered or all | `GET /api/sales/accounts/export?scope=filtered|all` (`routes.test.ts`) | Any Sales grant for the company | One row per contact: organisation columns, contact name, job title, e-mail, phone; sheet "Summary (read-only)" with counts; the owner column shows the work e-mail **only when the database shows e-mail addresses to the exporter (a Sales founder)**, otherwise the owner's name labelled "not imported" | 401 signed out, 403 without a grant, 503 on a failed read (never a partial or silently unfiltered file); text starting with `=`, `+`, `-`, `@` is neutralised against spreadsheet formulas ([C section 8.1](./sales-clients-and-agencies.md#81-control-reference)) |
| Import template | `GET /api/sales/accounts/import/template` | Any Sales grant | Headers and three clearly fictional example rows | |
| Import preview | `POST /api/sales/accounts/import` (preview mode) | Any Sales grant for the company | Counts and the matches it found against existing organisations | Writes nothing; `crm_import_fingerprints` is read-only |
| Estimate PDF / Excel | `GET /api/sales/quotations/[proposalId]/pdf` and `/xlsx` | Any Sales grant for the estimate's company | A finalised revision only from its frozen snapshot; a draft from the live draft and marked DRAFT everywhere; **never** internal notes, costs, margin, supplier prices, approvals or audit data ([Q Export](./sales-estimates-and-quotations.md#export-pdf-and-excel)) | `Content-Disposition: attachment`, `Cache-Control: private, no-store`; 404 if unreadable, 403 without a grant for that company, 503 if the issued copy cannot be read (never a fallback to live data) |
| Open a stored file | `getCrmFileUrl` (`crmFiles.ts`) | Any Sales grant who can read the file row | A 60-second signed link to the file; the link is never stored | Anyone holding the link can download it during that minute: do not paste it elsewhere |
| Enquiry list, board, reports, follow-ups, proposals list, accounts directory, outreach worklists, side panel | The pages in the coverage index | Any Sales grant (outreach: assignee or lead) | Values, owners, contacts of the person's companies | Reports and list views have no download; a worker's screenshot or copy is a disclosure |

## 6. Internal functions (not tools)

**No worker should call any function in this section directly.** They are called only by database policies, triggers, other functions or the app's own server code, under rules the app sets.

| Function / job | Purpose | Called by | Source |
|---|---|---|---|
| `crm_has_access`, `crm_has_capability`, `crm_is_founder`, `crm_has_any_access`, `crm_is_any_founder`, `crm_accessible_company_ids`, `crm_capability_list` | Access tests used by every policy and function | RLS policies, other functions | `20261115000000_crm_access_audit_settings.sql` |
| `crm_audit_trigger` | Writes the Sales audit trail | Triggers on tables | same |
| `crm_require_user`, `crm_today_dubai`, `crm_lock_opportunity`, `crm_check_version`, `crm_require_owner_or_founder`, `crm_log_event`, `crm_user_has_company_access`, `crm_validate_technologies`, `crm_stage_index`, `crm_require_follow_up_actor`, `crm_can_edit_contact` | Definer helpers inside the workflow functions | The functions in section 3 | `20261115000200_crm_workflow_functions.sql` |
| `crm_find_similar_organisations`, `crm_find_duplicate_candidates`, `crm_people`, `crm_staff_directory` | Read-only helpers for hints and pickers | Server actions `findSimilarOrganisations`, `checkDuplicates`, `getCrmContext`, handover page | `20261115000200`, `20261115000300` |
| `crm_availability_needs_recheck`, `crm_allowed_mime_types`, `crm_file_name_blocked` | Core-table triggers and checks | Table triggers and CHECKs | `20261115000100_crm_core_tables.sql` |
| `crm_generate_reminders`, `crm_claim_reminder_emails`, `crm_finish_reminder_email` | The reminder sweep and e-mail queue (service role only) | `runCrmReminders` (cron `GET /api/cron/crm-reminders`) and `generateRemindersThrottled` | `20261115000300_crm_proposals_files_reminders.sql`, `apps/web/src/lib/crm/reminders.ts` |
| `crm_mark_upload_intent`, `crm_expire_upload_intents` | Upload quarantine bookkeeping and the daily sweep (service role) | `finalizeCrmUpload`, `purgeExpiredUploads` | same, `lib/crm/upload-cleanup.ts` |
| `crm_register_file`, `crm_create_upload_intent`, `crm_get_upload_intent`, `crm_register_uploaded_file` | File registration steps | Only via `addLink` and the two upload server actions | same |
| `crm_organisations_sync_kind`, `crm_opportunities_check_party_roles` (trigger `crm_opportunities_party_roles`), `crm_organisation_roles`, `crm_can_edit_organisation`, `crm_require_account_follow_up_actor`, `crm_outreach_acting_on`, `crm_outreach_events_guard` | Role sync, role guard, edit-right helpers, outreach guards | Triggers and the account and outreach functions | `20261219000100_crm_clients_agencies.sql` |
| `crm_import_name_key`, `crm_import_domain`, `crm_import_candidates`, `crm_import_fingerprint`, `crm_import_fingerprints`, `crm_import_clean_contacts`, `crm_import_apply_item` | Import matching and per-row apply | `crm_import_apply` and the preview route | same, `20261220000100` |
| `crm_estimate_sent_guard` (trigger `crm_proposals_estimate_sent_guard`) | Database refusal: an estimate cannot be marked sent | Trigger on `crm_proposals` | `20261221000100_crm_estimates_only_guards.sql` |
| `crm_quotation_frozen`, `crm_quotation_guard`, `crm_quotation_body_guard`, `crm_quotation_assets_guard`, `crm_approval_quote_guard` | Freeze and approval guards, pinned-asset delete guard | Triggers | `20261220000100_crm_estimates_quotations.sql` |
| `crm_quote_load_editable`, `crm_quote_touch`, `crm_quote_default_terms`, `crm_quote_minor_units`, `crm_quote_build_content`, `crm_quote_check_asset`, `crm_quote_content_hash`, `crm_quote_seed_company` (trigger `companies_quote_seed`) | Estimate helpers and seeding | The estimate functions and a trigger on `companies` | same |
| `crm_quote_save_header`, `crm_quote_save_section`, `crm_quote_delete_section`, `crm_quote_save_line`, `crm_quote_delete_line`, `crm_quote_reorder` | Per-part estimate writes | Only the estimate server actions (section 3.8) | same |
| `crm_save_terms_template` | Standard-terms template save; **no app caller exists** (removed from the editor) | Nothing | same |
| `crm_grant_access`, `crm_revoke_access` | Sales access grants | People & Access (not a Sales screen) | `20261115000000`, `20261215000000_access_grant_rules.sql` |
| `proj_notify`, `proj_lock_handover`, `proj_require_user`, `proj_next_reference`, `proj_user_eligible` | Projects helpers used inside the handover functions | The `proj_*` functions | `20261120000200_proj_projects_handover_functions.sql` |
| `inv_proj_after_insert`, `inv_import_handover_requirements` (trigger `inv_proj_projects_import`) | Draft equipment request created when a client project is inserted | Trigger on `proj_projects` | `20261201000400_inv_planning_functions.sql` |
| `runCrmReminders`, `generateRemindersThrottled`, `purgeExpiredUploads` and every use of `createAdminClient` | App-side service-role jobs | The cron route and the Follow-ups page | `apps/web/src/lib/crm/reminders.ts`, `upload-cleanup.ts` |

## 7. Projects-side actions triggered from this flow (not catalogued here)

After a handover is submitted, the next steps are Projects screens and functions: `proj_assign_handover_pm`, `proj_request_handover_clarification`, `proj_accept_handover` (creates the project; section 3 of [`sales-close-and-handover.md`](./sales-close-and-handover.md)), and everything in Projects, Inventory and Budget. They have their own owners and rules ([`../04-flows-sales-to-warehouse-and-others.md`](../04-flows-sales-to-warehouse-and-others.md) section 1.2). A Sales worker must not take them. A catalogue for those modules is not written yet.

**Accept handover is a separate Projects action, not part of Mark Won or Save and submit** (documented here only so the boundary is clear; it is not a Sales action and not catalogued as one): `acceptHandover` (`apps/web/src/lib/actions/projectsCore.ts:141`) -> `proj_accept_handover` (`20261120000200_proj_projects_handover_functions.sql:360`). Only the assigned Project Manager can accept; the handover must be `pm_assigned` and the Sales enquiry still Won. **The project is created on acceptance** (one `proj_projects` row with its details, the PM member, Sales links, handover set to `accepted` with `project_id`, notices `project_handover_accepted`): Mark Won creates only an empty brief, and Save and submit creates no project. A repeat click by the accepting PM returns the same project (idempotent); read the handover status first anyway. Stop and ask: yes (creates a project and notifies people); a Sales worker never takes it. Verify: the handover shows `accepted` with a project id and the project opens. Its permissions and side effects are `Unverified` beyond this read of the function (Projects-side, see the named gap "Projects-side handover steps" in [`sales-coverage-index.md`](./sales-coverage-index.md)).

## 8. Totals and gaps

* **Round 4 recount: 74 actions** (73 + 1 `sales.cloud_file.select_reference`, which changes data; `register_upload` and `select_for_checklist` reworded for round 4: candidates on the initial registration, Check again lists the folder, result codes `changed`, `stale`, `incomplete`, `row_changed` for a race loser whose file stays recorded and unlinked, and the checklist state that Add latest file depends on is the row 91 `crm_file_cloud_states`, see coverage row 115). The line below is the round-3 count, kept as history.
* **Round 3 recount: 73 actions, unchanged** (no action added or removed; `start_upload`, `register_upload` and `select_for_checklist` reworded for round 3). The line below is the round-2 count, kept as history.
* **Round 2 recount: 73 actions** (72 + 1 `sales.cloud_file.upload_route`, a read; the four earlier entries are reworded for round 2, none removed). The line below is the earlier count, kept as history.
* **Recount with section 3.11 (Microsoft-managed enquiry files): 72 actions** (68 + 4 `#### \`sales.cloud_file.` headings: start_upload, register_upload, select_for_checklist, open_address; the folder open and the handover open are the same entry). Of the four, two change data (register_upload, select_for_checklist), one creates an external Microsoft upload session (start_upload) and one mints a temporary address. All `Unverified` for real Microsoft behaviour. The earlier counts below are unchanged history.
* **69 actions** catalogued in section 3 since 2026-11-15 (`sales.estimate.replace_inherited_terms` added: estimates 13; stop-and-ask 35, of which 26 unconditional; it is safely retryable, so the not-safely-retryable count stays 23 and the others are 46). The lines below are the earlier counts, kept as history.
* **68 actions** catalogued in section 3 (plus one enabled JARVIS action and six disabled ones in section 3.9, counted separately: they sit on top of the actions below) (enquiries, contacts and files 13; stage changes 6; follow-ups, reminders and the handover notice 8, with `sales.handover_notice.dismiss` added 2026-11-12; proposals, availability, approval and Zoho 9; handover 4; settings and company 4; accounts, import and outreach 9; estimates 12, with `sales.estimate.record_sent` added 2026-11-11; Operations planning 3, section 3.10, added 2026-11-12 on branch `claude/projects-phase-2b-operations`). Plus 6 read-only action groups (section 5), the external-communication table (section 4) and the internal list (section 6).
* **Flagged stop-and-ask: 34** (25 unconditional, `sales.estimate.record_sent` added 2026-11-11; 9 conditional, `sales.ops.set_planning` added 2026-11-12: `sales.enquiry.edit_details`, `.move_stage`, `sales.followup.complete`, `.reassign`, `sales.account.save_profile`, `sales.outreach.set_status`, `sales.estimate.delete_section`, `.delete_line`, `sales.ops.set_planning`). Unconditional: `sales.enquiry.assign_owner`, `.mark_won`, `.mark_lost`, `.reopen`, `.remove_file`, `sales.contact.update_shared`, `sales.proposal.record_sent`, `.record_accepted`, `.supersede`, `sales.zoho.save_references`, `sales.availability.record_result`, `sales.approval.decide`, `sales.handover.save_and_submit`, `.withdraw`, `.update_legacy`, `sales.settings.save_company`, `.save_vat_choice`, `sales.company.save_issuer_details`, `.upload_logo`, `sales.account.assign_owner`, `sales.import.apply`, `sales.outreach.assign`, `sales.estimate.decide_approval`, `.finalise`.
* **Not safely retryable without reading first: 23** (was 24: `sales.zoho.save_references` moved out after the merge fix). Duplicate risk (15): `sales.enquiry.create`, `.add_activity`, `.contact_create_and_link`, `.add_link`, `.upload_file`, `sales.contact.create`, `sales.organisation.create_simple`, `sales.followup.create`, `.create_on_account`, `sales.proposal.add_version`, `sales.settings.save_vat_choice`, `sales.account.create`, `sales.outreach.log_activity`, `sales.estimate.create`, `.save_section` (without an id). Repeats a side effect or overwrites (8): `sales.estimate.finalise` (repeats the asset copying; the database itself refuses a second finalisation), `sales.proposal.record_sent`, `sales.availability.request`, `.record_result`, `sales.settings.save_company`, `sales.company.upload_logo`, `sales.contact.update_shared`, `sales.outreach.link_inquiry`. The other 45 (68 less the 23 above; the three Operations planning actions and `sales.handover_notice.dismiss` are among them; this line read 40 while the total was 64, one short since `sales.estimate.record_sent` was added, and 44 while the total was 67) are idempotent, refused on repeat, or protected by a version check (the strongest guards: `sales.import.apply` by batch key and advisory lock, `sales.enquiry.*` stage actions by the version check and by refusing a repeat).
* **Recount, 2026-11-14 (Sales & CRM upgrade, PR #96, merged as `0dffeba` on 2026-11-14; code read at `d016c28`): still 68 actions** (`#### \`sales.` headings counted: 13 + 6 + 8 + 9 + 4 + 4 + 9 + 12 + 3). The upgrade adds **no** action that changes data: it changes how existing actions are reached and worded, and four entries were edited in place (`sales.enquiry.create`: two refusals before the database and the outreach guard; `sales.enquiry.add_activity`: no second Note on a completion; `sales.reminder.mark_read`: several ids and a reported partial failure; `sales.proposal.add_version`: upload in the same step). The active Sales company is a browser cookie (`sales_company`), not a record, and is not an action. Stop-and-ask (34) and not-safely-retryable (23) are unchanged: `sales.enquiry.create` stays a duplicate risk. No migration, no SQL. **A documented function is still not an approved tool.**
* **Gap named 2026-11-14:** the Events & Exhibitions actions (add an event with its first edition, add or edit an edition, edit an event, archive an event or edition, record an observation, import events, set the outreach priority) have **no entries in this catalogue**; they are described only in [`sales-events-and-exhibitions.md`](./sales-events-and-exhibitions.md). They were not added in this pass because their functions were not re-read (`Unverified`); a worker must treat them as not catalogued and stop and ask.
* **Entries whose permission or starting state was not fully confirmed:** `sales.enquiry.add_link` (the Lost-enquiry refusal of `crm_register_file` was not read), `sales.company.save_issuer_details` (the exact write mechanism behind the System Administrator rule), `sales.estimate.finalise` (clean-up of pinned copies after a failed finalise), `sales.estimate.save_draft` (partial-failure behaviour), `sales.enquiry.upload_file` (the storage side needs a running stack). Hosted state of every action is `Unverified` (nothing was run against any hosted project).

* **Recount, 2026-11-15, confirmed against `main` `5063812` (PR #99, **merged** as `b1d1cdd`; hosted SQL applied and verified, owner-confirmed): 73 actions.** The 69 on `main` plus the four of section 3.11 (`sales.handover.set_site_contact`, `sales.ops_question.dismiss`, `sales.outreach.set_contact`, `sales.settings.set_follow_up_time_zone`). `sales.enquiry.create` is changed, not new: its "(changed)" note in section 3.11 is a 74th heading, not a 74th action. New internal functions that are not tools: `crm_create_opportunity_json`, `crm_outreach_one_enquiry`, `ops_question_recipients`, `ops_question_notify`, `crm_valid_time_zone`, `crm_default_time_zone`, `crm_company_settings_time_zone`, and the five `proj_handover_*` triggers and helpers. `crm_create_enquiry` and `crm_create_enquiry_from_outreach` are reached only through `sales.enquiry.create`. No new action communicates outside the system: the Operations question notice is in-app only.

> **Pointer (added 2026-12-23, local candidate, no action above changed):** the job-folder and required-file actions (prepare, move, assign, outcome, exception) are catalogued in [`microsoft-folder-lifecycle-and-file-accountability.md`](./microsoft-folder-lifecycle-and-file-accountability.md) section 7. They are not approved tools for JARVIS or any automation.

## Batch 2 notes (2026-12-25, local only)
* `sales.approval.decide` (generic and estimate path): first decision wins; repeat is a no-op; a conflicting decision is refused with who and when (`crm_decide_approval`, `crm_quote_decide_approval`, row 99). `sales.estimate.request_approval`: a blocked request names the blocking estimate and the editor links to it.
* `sales.handover.save_and_submit` and the withdraw action: the Sales founder of the company (no Projects grant) may resubmit and withdraw with a reason (row 98). Counts in the catalogue are unchanged (no new action).

### Checklist file history and interrupted add (R3 correction, `20270126001900_sales_file_and_approval_history.sql`)

* **File history** (read only, no action). Every change of the file on a checklist row (linked, replaced, taken off including by Needs revision, or removed with the row) is written by a database trigger to `crm_file_request_history` with the person and time. Members with Sales access to the company read it (`crm_has_access`); no one can write it directly. Shown under each row (`file-checklist-list.tsx`, `lib/crm/file-request-history.ts`); a failed read says it could not load. Nothing before the migration is reconstructed, and the history of a removed row is kept but not shown.
* **Add to checklist, save, owner and remove** with a dropped connection: the form keeps the typed name and type, says the result is unconfirmed and stays held until the page has been re-read (`useWritesHeld`). Check the list before repeating; a repeated name is refused. The row's attach control does not use this wrapper.
