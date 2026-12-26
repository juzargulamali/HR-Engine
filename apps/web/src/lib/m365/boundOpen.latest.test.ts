import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { FakeDrive } from "./fake";
import { CHANGED_MESSAGE, openLatestSavedContent, openRecordedRevision, WORKING_DENIED, WORKING_MISSING } from "./boundOpen";
import { CloudError } from "./types";

// INT-4. The latest-content helper in isolation (SIMULATED Microsoft): identity, place, access, failure wording, change during issuance, and that it never writes.
const B1 = new Uint8Array([1, 2, 3]), B2 = new Uint8Array([4, 5, 6, 7]);
const setup = () => { const drive = new FakeDrive(); const item = drive.put("root", "plan.pdf", B1); const ok = async () => null; return { drive, item, ok }; };
const writes = (d: FakeDrive) => d.requests.filter((r) => ["moveItem", "renameItem", "deleteItem", "putItem", "createUploadSession"].includes(r));

describe("openLatestSavedContent", () => {
  it("opens the newest saved content of the same item, says it is newer than the recorded revision, and writes nothing", async () => {
    const { drive, item, ok } = setup(); const rec = { itemId: item.id, revision: item.versionId! }; drive.edit(item.id, B2);
    const r = await openLatestSavedContent(drive, drive.driveId, rec, ok);
    expect(r).toMatchObject({ ok: true, newerThanRecorded: true }); if (r.ok) expect(drive.handleDownloadRequest(r.address).bytes).toEqual(B2);
    expect(writes(drive)).toEqual([]);
  });
  it("a missing item is 'missing' (with the identity-not-name sentence); access refused is 'denied'; any other failure is 'retry' with only an allowlisted reason", async () => {
    const { drive, item, ok } = setup(); const rec = { itemId: item.id, revision: item.versionId! };
    drive.remove(item.id); drive.put("root", "plan.pdf", B2);
    expect(await openLatestSavedContent(drive, drive.driveId, rec, ok)).toEqual({ ok: false, state: "missing", message: WORKING_MISSING });
    const d2 = setup(); d2.drive.getItem = async () => { throw new CloudError("forbidden", "x"); };
    expect(await openLatestSavedContent(d2.drive, d2.drive.driveId, { itemId: d2.item.id }, d2.ok)).toEqual({ ok: false, state: "denied", message: WORKING_DENIED });
    const d3 = setup(); d3.drive.failNext({ op: "getItem", kind: "timeout", times: 1 });
    const r3 = await openLatestSavedContent(d3.drive, d3.drive.driveId, { itemId: d3.item.id }, d3.ok);
    expect(r3).toMatchObject({ ok: false, state: "retry", message: expect.stringMatching(/could not be checked just now.*Status unchanged/) }); expect(JSON.stringify(r3)).not.toMatch(/https?:|token|Bearer/i);
  });
  it("a folder, a shortcut, another drive, a refused place: refused, no address issued", async () => {
    const { drive, item } = setup(); const folder = await drive.ensureFolder("root", "F");
    expect(await openLatestSavedContent(drive, drive.driveId, { itemId: folder.id }, async () => null)).toMatchObject({ ok: false, state: "refused" });
    expect(await openLatestSavedContent(drive, "other-drive", { itemId: item.id }, async () => null)).toMatchObject({ ok: false, state: "refused" });
    const r = await openLatestSavedContent(drive, drive.driveId, { itemId: item.id }, async () => "Not in this record's folder.");
    expect(r).toEqual({ ok: false, state: "refused", message: "Not in this record's folder." }); expect(drive.requests).not.toContain("issueBoundAddress");
  });
  it("the place is proved again AFTER the address was issued: a folder that moves away during the issue discards the address", async () => {
    const { drive, item } = setup(); let calls = 0;
    const r = await openLatestSavedContent(drive, drive.driveId, { itemId: item.id }, async () => (++calls === 2 ? "It moved away." : null));
    expect(r).toEqual({ ok: false, state: "refused", message: "It moved away." }); expect(calls).toBe(2);
  });
  it("a service that cannot bind the address to its metadata is a retry, never an unbound address", async () => {
    const { drive, item, ok } = setup(); drive.omitAddressWithMetadata = true;
    expect(await openLatestSavedContent(drive, drive.driveId, { itemId: item.id }, ok)).toMatchObject({ ok: false, state: "retry" });
  });
});

describe("INT-4: the formal routes are not relaxed", () => {
  it("SIDE BY SIDE at helper level: after the same item is edited, the working helper opens v2 while the strict recorded-revision helper (the formal route) refuses v1, issuing nothing", async () => {
    const { drive, item, ok } = setup(); const rec = { itemId: item.id, revision: item.versionId! }; drive.edit(item.id, B2); const before = drive.requests.length;
    expect(await openRecordedRevision(drive, drive.driveId, rec, ok)).toEqual({ ok: false, state: "changed", message: CHANGED_MESSAGE }); expect(drive.requests.slice(before)).not.toContain("issueBoundAddress");
    const w = await openLatestSavedContent(drive, drive.driveId, rec, ok); expect(w.ok).toBe(true); if (w.ok) expect(drive.handleDownloadRequest(w.address).bytes).toEqual(B2);
  });
  it("only the two ordinary-file actions may call the latest-content helper; handover, Protected-copy, HR, quotation and private-store routes never import it (an import would be a policy change)", () => {
    const root = new URL("../../", import.meta.url).pathname;
    const importers = ["lib/actions/crmCloudFiles.ts", "lib/actions/fileWorkspace.ts"], never = ["lib/m365/crm-cloud-open.ts", "lib/m365/private-store.ts", "lib/m365/hr-private.ts", "lib/m365/commercial-private.ts", "lib/actions/handoverInputs.ts", "lib/actions/projectsMedia.ts"];
    for (const f of importers) expect(readFileSync(root + f, "utf8")).toMatch(/openLatestSavedContent/);
    for (const f of never) expect(readFileSync(root + f, "utf8"), f).not.toMatch(/openLatestSavedContent/);
    // the strict helper is untouched: it still has no policy parameter
    expect(readFileSync(root + "lib/m365/boundOpen.ts", "utf8")).toMatch(/export async function openRecordedRevision\(port: CloudFilePort, driveId: string, rec: RecordedRevision, locate:/);
  });
});
