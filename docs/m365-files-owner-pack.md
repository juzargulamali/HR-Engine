# Microsoft 365 files: owner pack (rows 132 to 134 and the legacy transfer)

**Everything here is pending separate authority.** Nothing in this pack has been run by Claude against a database, the tenant or Production. FM3, the Microsoft sign-in and domain decisions, the Client Portal and Marketing are out of scope. Read with `docs/enginious-os/modules/m365-file-governance-and-migration.md` and `docs/enginious-os/modules/m365-owner-deployment-and-rollback.md`.

## 1. Destination and responsibility matrix (D1)
Each company has three separate approved destinations; a cell is one approval row (`file_private_library_get`). No two cells may use the same folder.

| Company | People & HR (`hr`) | Private commercial (`commercial`) | Shared (`shared`) | Responsible for the library (owner to name) |
|---|---|---|---|---|
| UAE | own library and root | own library and root | own library and root | to be named |
| KSA | own | own | own | to be named |
| Europe (Poland) | own | own | own | to be named |

Readiness (read only, no Microsoft contact): `setupMatrix` in `apps/web/src/lib/m365/setup-matrix.ts` lists per cell `ready`, `missing`, `wrong_tenant`, `shared_destination` or `unreadable`, and whether the global switch value is readable. One blocked cell blocks the switch for all.

## 2. Permission requirements (to be confirmed on the tenant)
* The app registration keeps its **existing** consent. This release does not widen it and adds no scope.
* Reading and copying between libraries needs the same library-level access already used by rows 92 and 102 for each of the nine destinations; the source side is Supabase Storage read through the service role (read only).
* Outside sharing needs a site policy that lets the app create an expiring, people-restricted link (see the module reference section 6). It stays **off** until the owner records the policy check.
* HR operator: three `hr_admin` rows, one per company. Accountant: three `finance` rows. Remove one row to remove one company.

## 3. Setup and release order
1. Independent backup of the database and of the eleven historical buckets, and an isolated restore proved (FOUND-17). Stop if the restore is not proved.
2. `m365gov_00_preflight_readonly.sql`; every row OK or INFO.
3. Install rows 132, 133, 134 in that order (owner's migration route); `m365gov_20_verify_readonly.sql`; every row OK or INFO.
4. Deploy the web build that carries them. Nothing changes for staff except: removing a file is manager-only, a finished project takes no new file, two manager panels appear.
5. Only then, and only if wanted: add file assignees; choose technician files (no screen yet); keep outside sharing off.
6. The legacy transfer is a separate decision (section 5). The global storage switch is a separate decision after the matrix is ready.

## 4. Stop conditions
Any FAIL in a pack; any unreadable setting; a company or group without its own approved destination; a restore that is not proved; a hash in the manifest that differs from the approval; any drift word from the transfer tool. On a stop, change nothing and send the output.

## 5. Legacy transfer preview and phases (D10)
Before the storage switch, run `readiness` (read only): it reads the three active companies and the nine approved destinations and prints fixed words and counts; it never says ready on the mapping alone. Preview is the default. 1) `inventory` (use `--source-listing fresh` to list the old store now, in pages, so an object added later stops the run) (read only, writes a manifest and its hash). 2) The owner reviews holds and classes and approves one phase for one manifest hash with an expiry. 3) `transfer` copies once, verifies bytes, registers. 4) `transition` switches references. 5) `verify` (needs `--manifest` for the reviewed inventory: it stops, writes no evidence and exits 2 when the old store or the approved libraries no longer match what was reviewed; only a complete, current verification of those exact items counts towards the 30 days; a transfer or transition result alone never does). 6) Global cutover is an owner decision with no command. 7) Legacy read retirement is a separate decision. 8) Deletion is never done by this tooling. Each approved row is bound to its company, record, slot, audience, destination and revision; a changed mapping stops before anything is written. Retention is at least 30 full days from the latest of the verified transition, the accepted cutover and any later change (`--later-change-at`); the report needs complete totals, the number of items open in recovery (`--recovery-open`), and evidence from a real verification run that names the same manifest, covers exactly the reviewed items (no missing, extra or duplicate) and is newer than the clock start; day 30 produces an owner-only eligibility report.

## 6. Recovery
`m365gov_90_forward_recovery.sql` pauses the new access and keeps all history. The earlier text of the restated functions is only changed by a new forward migration. A transfer is undone by keeping the legacy originals (nothing is deleted) and pointing references back through the recovery cases in `migration/recovery.ts`.

## 7. Smallest tenant acceptance list (live; pending authority)
1) The setup matrix reads `ready` for all nine cells. 2) One fictional file is uploaded to each group's destination and not found in any other. 3) An assignee from another company opens one project file and nothing else. 4) A technician selection opens one file read only and stops at expiry. 5) A removed file is restored when present and refused with the cause when moved. 6) The external-share policy check (binding, expiry, revocation) is recorded as pass or fail; sharing stays off unless it passes. 7) A dry-run inventory over the eleven buckets reports counts matching the owner's expectation.
