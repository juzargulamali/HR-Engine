# Microsoft 365 capability diagnostic: what it is and how to remove it

Status: **Unverified. Not run.** The diagnostic exists only as code and FakeDrive/stubbed tests. It has never been run against Microsoft, Production or any hosted database. Every Microsoft behaviour it is meant to check stays Unverified until the owner runs it and reports the result.

## What it is
A temporary, founder-only, default-OFF set of steps that checks the Microsoft capabilities the file-management design relies on, on one fictional enquiry, in fixed folders. It is independent of the active pilot: the pilot gates apply on top, but the diagnostic is not enabled by the pilot.

Gate (all must hold, checked in this order before any Microsoft contact; each refusal is generic): Production (`VERCEL_ENV=production`) and `M365_DIAGNOSTIC=1` (also read by `config.ts` into `diagnostic`), the enquiry title starts with `FICTIONAL - M365 PILOT` and is owned by the signed-in person, that person is an active founder (`crm_is_founder`), the existing pilot answer (`file_pilot_enabled` through `store.isEnabled`: company switch, listed person, enquiry listed in `file_pilot_scopes`, approved roots), provision authority, and the recorded workspace still where it was prepared. The browser sends the enquiry id only; no path, address or item id is accepted.

Fixed folders (created by the server): `<enquiry working folder>/_diagnostic/diagnostic-seed.bin` and `<Protected root>/_diagnostic/diagnostic-seed-copy.bin`. The test file is 1,310,720 deterministic bytes (two 655,360-byte slices) generated identically in the browser.

Steps (separate server actions, triggered in order by the founder): start (refuses when diagnostic names exist, creates an upload session), browser direct upload with a deliberately lost reply to force the resume query, verify upload (size, eTag, cTag, version, created time, hash presence), duplicate-name refusal (the final browser PUT must be refused, the original unchanged), server-side copy into the diagnostic Protected folder with bounded monitoring and "Check again", revision metadata, temporary download address and a browser byte comparison (SHA-256 computed in the browser), permission visibility (categories and counts only), manual cleanup guidance. The report is pass/fail with a generic reason, returned to the founder and kept nowhere; no token, address or principal id is logged or persisted.

## Removal plan
1. Production: delete the `M365_DIAGNOSTIC` environment variable and redeploy. With it absent the diagnostic is already off; this is the first step whenever the founder is done.
2. SharePoint owner (by hand; the app never deletes): delete only the two disposable test files, `diagnostic-seed.bin` inside `_diagnostic` in the fictional enquiry's working folder and `diagnostic-seed-copy.bin` inside `_diagnostic` in the Protected area. Delete a `_diagnostic` folder only once it is empty; if it holds anything else leave it and tell the founder (the test refuses to run while a diagnostic folder holds anything but the test files). Do not delete anything else and do not permanently delete or purge anything: SharePoint's ordinary retention handles the deleted test files.
3. Delete the code, in one PR with a change-log entry in `06-change-log.md`:
   - `apps/web/src/lib/m365/diagnostic.ts` and `diagnostic.test.ts`
   - `apps/web/src/lib/m365/diagnostic-payload.ts`
   - `apps/web/src/lib/actions/m365Diagnostic.ts` and `m365Diagnostic.test.ts`
   - `apps/web/src/components/files/m365-diagnostic-panel.tsx`
   - the place where the panel is mounted (see the hook point in the implementation notes; remove the one import and the one `<M365DiagnosticPanel opportunityId=...>` line)
   - `diagnostic` from `apps/web/src/lib/m365/config.ts` (the `M365_DIAGNOSTIC` read and the `diagnostic` field) and from `runtime.ts` (the `diagnostic` field of `Runtime` and the value returned by `getRuntime`)
   - this file, once the removal has merged (leave a dated line in the change log instead).
4. Run `npm run lint`, `npm run typecheck` and the web tests; confirm `grep -rn "M365_DIAGNOSTIC\|m365Diagnostic\|diagnostic-payload" apps docs` finds only history.
5. Remove the `FICTIONAL - M365 PILOT` enquiry from `file_pilot_scopes` through the owner pack if it was enrolled only for this test (owner action; Claude never runs hosted SQL).

The diagnostic adds no migration, table, column, Storage object or permission, so there is nothing to roll back in the database.

## Round 2 corrections (what the steps now refuse or report)
- Unrelated content: start, duplicate, copy and verify refuse when a `_diagnostic` folder holds anything except its one expected test file (any other name, a folder or a shortcut). The app never touches those items.
- Duplicate check: the server returns a baseline of the original item (id, parent, revision, eTag, cTag, size, created time) before the duplicate attempt and compares the actual item and revision with it afterwards. A version count is not used (the current revision is a synthetic entry). A missing baseline is inconclusive, never a pass.
- Permissions: when the listing works but the expected Owner principals are not visible, the result is Inconclusive (not a pass, not a failure of the folder); a visible conflict (sharing link, unexpected principal, outside inheritance) still fails.
- Cleanup text names only the two test files and never instructs emptying a recycle bin.
