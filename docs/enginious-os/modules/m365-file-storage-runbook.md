# Owner runbook: Microsoft 365 as the only file store

For the owner. Nothing here has been run. The code is local only and every Microsoft behaviour in it is a stub (`Unverified` until you test it in your tenant). Never run a step on Production before its rehearsal passes on an isolated destination. Design: [`m365-file-storage.md`](m365-file-storage.md). References: [selected permissions](https://learn.microsoft.com/en-us/graph/permissions-selected-overview), [upload sessions](https://learn.microsoft.com/en-us/graph/api/driveitem-createuploadsession?view=graph-rest-1.0), [temporary download URLs](https://learn.microsoft.com/en-us/graph/api/driveitem-get-content?view=graph-rest-1.0).

## 0. Prerequisites and blockers
* The Microsoft file pilot (enquiry/project folders) accepted by you on the exact merged build. Migration 102 does not change it.
* Migration row 102 reviewed and installed in order (`docs/launch-refinement-install-order.md`, after the previous row) with its preflight, verify and rollback packs. The migration is additive; the switch stays off.
* **Blockers listed in `m365-file-storage.md` section 5 are open** (commercial originals, working files, logos and quotation assets, the migration wrapper). Do not turn the switch on, and do not retire any old bucket, until they are closed and re-tested.
* A decision on shared paths, orphans and removed records (the tool never decides these).

## 1. Isolated destinations and access
1. Create three libraries, one per group: a dedicated **restricted HR site**; a private commercial site; a shared working site. Do not reuse the pilot library.
2. Grant the app **Sites.Selected** on each library only (write), nothing tenant-wide. Record site id, drive id and root folder id in the approved-library row of step 4 (they are NOT environment variables any more; see `m365-file-storage.md` section 4). Use a test environment first.
3. Verify access by hand: an ordinary employee, a manager and a person with no HR role must NOT be able to open the HR library directly in SharePoint; only the named restricted group can. Record who and when. The OS cannot prove this for you (`protectionOf` is only able to refute).
4. Register each library as approved in `file_private_libraries` (owner SQL, row 102 describes the columns): ONE row per company and access group, each with its own drive. The server reads the destination only from this row; a company without a row cannot upload, and nothing is sent anywhere else.

## 2. Backup and restore
* Before anything: run `m365store_00_preflight_readonly.sql` and `m365store_05_preservation_check_readonly.sql`; export the file-row tables and the storage object list (read-only).
* Back up the old buckets with Supabase's own tooling. Keep them untouched for the whole migration and the retirement waiting period.
* Restore test: restore one sample file and one database row set to a scratch project and open both.

## 3. Rehearsal (isolated destinations, synthetic then a small real sample)
1. Run the local rls file and the web tests (`microsoft_only_file_storage.rls.test.ts`, `hrMicrosoftOnly.test.ts`, `migrate.test.ts`).
2. Dry-run the migration over the inventory: it only reads and reports by module and company (would copy, absent, orphan, removed, in progress, shared). Resolve every non-copy class by decision.
3. Apply on a sample in the test destination. Expect: second run reports `already_migrated`, no extra rows; kill it midway and re-run; confirm a deliberately altered destination copy is reported `mismatch` and gets no reference.
4. Confirm each family once with real eyes: upload, authorised view returns the same bytes, an unrelated person is refused, a changed file in Microsoft is refused.

## 4. Cutover
1. Quiet period; no uploads in flight (the old upload intents expire on their own).
2. Run the migration in apply mode per module and company; keep the report. A `mismatch`, `destination_wrong`, `access_unproven` or `absent` row stays on its old record and blocks retirement.
3. Run `m365store_20_verify_readonly.sql` and `_25_effective_privileges_readonly.sql`.
4. Turn the switch on with `file_storage_set_microsoft_only(true, '<reason>', false)` (owner SQL). It is logged. From this moment the database refuses Supabase Storage writes.
5. To undo: `file_storage_set_microsoft_only(false, ..., true)` (needs the acknowledgement once references exist). `_90_rollback.sql` refuses while references exist.

## 5. Post-cutover checks
* One new file per family appears only in Microsoft (opaque name, right library), none in Storage.
* A migrated old record opens through the OS route with identical bytes; an old record with no reference still opens from its recorded original.
* Stale forms and old upload addresses are refused (plain sentence, no file stored).
* HR files are not visible to anyone outside the restricted group in SharePoint.
* Watch for `retry` outcomes and the orphan report; investigate, never delete automatically.

## 6. Retirement (later, separate decision)
Only after: every row of every module is `migrated` or `already_migrated`, or has an explicit owner decision; the report shows no blocker; verify packs pass; the waiting period you set has passed with no fallback needed. Then, and only by you, export a final backup and remove buckets. The tool never deletes, purges or edits old rows or objects.

## Migration command line (rehearsal tool)

Code: `apps/web/src/lib/m365/migration/` (`cli.ts`, `inventory.ts`, `source.ts`, `checkpoints.ts`, `evidence.ts`, `paths.ts`, `access.ts`, `strict.ts`, `pgRefs.ts`, `simulated.ts`; engine in `migrate.ts`), entry `scripts/m365-migrate.ts`. Tests: `migration/migrate.test.ts`, `rehearsal.test.ts`, `durable.test.ts` (synthetic fixtures; strict stand-in drives) and `packages/rls-tests/test/m365_migration_process.rls.test.ts` (separate processes, disposable local Postgres). **Everything in this section is SIMULATED readiness. It is `Unverified` against a real tenant or database, and it can never clear retirement (see "Simulated readiness versus owner proof" below).**

```
npx tsx scripts/m365-migrate.ts --target fixture --inventory inventory.json --objects ./objects --access-policy access.json --source-listing listing.json --record-facts facts.json [--checkpoint cp.json] [--evidence ev.json] [--apply]
M365_MIGRATE_DATABASE_URL=postgres://...@127.0.0.1/<disposable db> npx tsx scripts/m365-migrate.ts --target simulated --sim-state sim.json (same flags)
```

* **Record facts (required for `--apply`).** `--record-facts` is the owner export of the authoritative record behind each inventory row, read from the OLD tables (not from the inventory): `family`, `recordId`, `companyId`, optional `parentId`, `purpose`, `slot`, `restricted` (required for `proj-files` and `crm-files`), and exactly one of `sourceKey` (plain `bucket/object-key`) or `sourceKeySha256` (64-hex SHA-256 of it). The source tables to read are listed in the inventory guide (section on the migration engine). A row whose bucket, original key, record, company, parent, family, purpose, slot or restriction is not proven is refused before any copy (`invalid_row`, `record_unproven`, `record_mismatch`); two records claiming one original are refused; an apply with a missing or non-matching listing refuses every row (`inventory_unreconciled`); a contradictory readback after registration stops the run (`mapping_conflict`). All are blocking. A private or working file whose path was swapped with a shared one in the inventory is refused here and never reaches the shared library.
* **Dry run is the default.** It reads the recorded originals and re-verifies every existing reference, and reports `would_copy`, `already_migrated`, `absent`, `orphan`, `removed`, `in progress` and `shared` by module and company. It also checks destination readiness for each company without any write: the library is configured, its root is a folder of the approved drive, and the access evidence holds. A destination that is not ready is reported (`library_unready`, `access_unproven`, `destination_wrong`) instead of `would_copy`. It writes no copy, no folder, no reference and no checkpoint. `--apply` is required to copy and is never implied; it also needs `--checkpoint` (so an interrupted run can resume), `--access-policy` and a matching `--source-listing`.
* **Targets.** `--target fixture`: in-memory references and strict stand-in drives. `--target simulated`: durable references in a DISPOSABLE local Postgres (the row 102 `file_private_refs` table and its `file_private_ref_register` / `file_private_ref_current` functions; no new migration) and a simulated Microsoft whose state is kept in `--sim-state` so a new process sees what the last one left. The database is given only through `M365_MIGRATE_DATABASE_URL` and is refused unless it is a loopback address with a database name starting `hr_rls_test_`, `hr_mig_` or `disposable_`; the refusal never prints the address. Any other `--target` is refused before anything is read. A real tenant and database target is deliberately not wired; it needs your rehearsal sign-off and a separate reviewed wiring.
* **Names in Microsoft.** The logical key of a copy (`legacy:<record>:<slot>`) is never a folder name. Each record gets one physical folder `m-<32 hex>` (hash of family, company, record and slot) under `<area>/<company id>/`, and the file is the usual 32-hex opaque name. Every generated segment is checked against SharePoint's rules (reserved characters, trailing dot or space, reserved device names, length, case) before use, and the rehearsal destination (`strict.ts`) refuses unsafe names and folds case the way SharePoint does.
* **Access evidence is positive and per company.** `--access-policy` is the owner's file `{ "version": 1, "companies": { "<company id>": { "hr": ["<Entra group or user object id>"], "commercial": [...], "shared": [...] } } }`. A copy passes only if the permission listing is readable AND complete, names at least one grant, and every grant is a person or group on that company's list. An anonymous or organisation link, an application, a site group, an unlisted principal, an empty, partial or unreadable listing, or no list for the company is `access_unproven`. The live Graph adapter always reports a listing as not complete, so a real tenant cannot pass this check from the listing alone: the owner's own proof is a later step. The fixture target grants nothing unless the access file says so.
* **Every run re-checks the exact place.** For each row, including one that already has a reference and including after a restart, the tool re-checks: the reference is this company's, record's and slot's; it points at the approved tenant, site, drive and the expected file name; the file is a plain file in the expected record folder (a file moved to another folder of the same drive is `destination_wrong`, never `already_migrated`); the recorded version is still the current one; the content length and SHA-256 equal the original; and the access evidence still holds.
* **Inventory** is a JSON export `{ "version": 1, "rows": [ { key, module, family, companyId, recordId, slot?, purpose, mime, bucket, path, state } ] }`. `companyId` and `recordId` must be ids. Unknown fields, signed addresses, climbing paths, a `key` that is not `bucket/path` and duplicate rows are refused. The record a file belongs to comes from the inventory, never from the old path, so an old letter stored under a timestamped template name migrates to the right record.
* **Completeness.** `--source-listing` is a SEPARATE export `{ "version": 1, "keys": ["bucket/path", ...] }` of everything in the old store. If the store holds a key the inventory lacks (`inventory_incomplete`) or the inventory has a key the listing lacks (`inventory_unlisted`), `--apply` is refused and a dry run blocks. With no listing the run is `inventory_unreconciled`. An EMPTY inventory is `empty_inventory_unreconciled` unless an independent empty listing confirms it. Retirement is never cleared by empty or unreconciled input.
* **Old store is read only.** The source port has only `read`; every other call (write, move, delete, sign, list, rpc) throws. The tool never deletes or edits a source row or object. A Supabase adapter exists (`supabaseReadOnlySource`) that can only call `storage.from(bucket).download(path)`. An outage of the old store is a fixed-word `retry`; nothing is replaced and no other store is tried.
* **Resume and restart.** Re-run the same command after an interruption (exit code 3, or the process was killed). The checkpoint file is keyed by a hash of each old key; a corrupt file is refused, not overwritten. The durable references and the destination are the truth, not the checkpoint: after a copy the next process finds the copy by its opaque name and verifies it; after registration it finds the reference and re-verifies it. Re-running a finished migration reports `already_migrated` and adds nothing. A copy altered while the tool was down is `mismatch` and is never replaced.
* **Evidence** (`--evidence`) holds counts, an opaque 16-character id per row, module, company, outcome, a fixed-word reason, `simulated: true` and `ownerProofRequired: true`. It never holds a file name, path, address, exception text or person. The log and checkpoint file are equally free of them.
* **Simulated readiness versus owner proof.** Every result of this tool is a simulated rehearsal. Its evidence always says `retirementBlocked: true` (`engineBlocked` shows what the engine itself found) and its last line says it does not clear retirement. Clearing retirement needs the owner's own proof, later, on the real tenant and database: the real library and its real access list, the real inventory and an independent store listing, hosted verify packs, and the waiting period. None of that is done by this build.
* **Test-only crash switch.** `M365_MIGRATE_SIM_CRASH_AT=copied|verified|registered` (honoured only by `--target simulated`) kills the process right after that stage was saved. It exists so the tests can prove restart across processes.
* **Exit codes.** 0 no blocker; 1 finished with blockers or rows still to copy (retirement stays blocked); 2 refused; 3 interrupted.

## Fully migrated: switching old-store reads off (owner decision, after the migration report is reconciled)
1. While migrating, `legacy_reads_allowed` stays true (default): files not yet moved still open from the old store.
2. When the report shows every live row migrated (no blocked rows) and the owner has spot-checked old letters, receipts, HR documents, Sales and Projects files, logos and a re-exported quotation, run as the database owner: `select file_storage_set_legacy_reads(false, '<reason, at least 10 characters>');` (needs Microsoft-only mode ON; logged in `file_storage_mode_log`).
3. From then on a stored key with no reference, a changed file or an outage is refused and Supabase Storage is not called. To reopen (for a re-run): `select file_storage_set_legacy_reads(true, '<reason>');`.
4. Rollback pack: `file_private_ref_by_source`, `file_storage_legacy_reads_allowed` and `file_storage_set_legacy_reads` are dropped by `m365store_90_rollback.sql` (the by-source function first: it returns the references table's row type).
5. Rehearsal on seeded data: `microsoft_only_row102_seeded.rls.test.ts` (install over legacy data, forced failure leaves nothing, repeat install, rollback then reinstall).

## 6. Owner setup added by Package 6 (instructions only; nothing provisioned)
1. Provision each company site from the template in `modules/sharepoint-filing-plan-and-job-folders.md` section 6 (areas that have no file workflow stay empty); keep HR Medical, Performance, Disciplinary, Compensation and Case records on a narrow audience.
2. Create the restricted Sales index with the fields and saved views in section 7 of that page; keep agency on the index, not on the shared job folder.
3. Before migration of real files, supply the owner evidence the runner needs (including its `pg` dependency); the corrected runner now stops on ownership, ambiguous and conflicting mappings.
4. Confidential bids stay blocked until the owner decides on a confidentiality field.

## Integration notes (Batch 3 local; no SQL)
* The migration runner's `pg` client is a declared dependency of the web package (guard test `migration/cli.wiring.test.ts`). Run it only against a disposable local database or the simulated target; dry run stays the default and originals are retained.
* Still needed before live operation (owner steps, none done here): the real Graph adapters at the tenant, the owner's source export of the old store, the hosted writer identity, owner permission evidence, backup and restore, reconciliation, and cutover approval.
* Working files: an edit in Microsoft to an ordinary working file is picked up the next time it is opened; formal records keep their recorded version. No action is needed from the owner.
