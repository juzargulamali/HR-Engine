import { describe, expect, it } from "vitest";
import { CHANGED_MESSAGE, openRecordedRevision } from "./boundOpen";
import { CloudError, OPEN_REASONS, type CloudFilePort, type CloudItem } from "./types";

// The shared Open/Download rule (Sales, Projects, protected copies, cleared handover inputs): fictional items, a port double. No Microsoft service is contacted.
const ITEM: CloudItem = { id: "i1", name: "brief.pdf", parentId: "p", isFolder: false, isShortcut: false, driveId: "drive-1", size: 27000, etag: "E1", contentTag: "C1", versionId: "current:C1", modifiedAt: null, isRoot: false, webUrl: null, createdAt: null, quickXorHash: null };
const REC = { itemId: "i1", revision: "current:C1", ctag: "C1", size: 27000 };
const port = (o: { first?: CloudItem | null; bound?: () => Promise<{ address: string; expiresAt: string | null; item: CloudItem }> }) =>
  ({ getItem: async () => (o.first === undefined ? ITEM : o.first), issueBoundAddress: o.bound ?? (async () => ({ address: "https://contoso.sharepoint.com/dl?tempauth=SECRET", expiresAt: null, item: ITEM })) }) as unknown as CloudFilePort;
const here = async () => null;

describe("openRecordedRevision", () => {
  it("opens exactly the recorded revision in the right place and returns the address once", async () => {
    const r = await openRecordedRevision(port({}), "drive-1", REC, here);
    expect(r).toMatchObject({ ok: true, address: expect.stringContaining("contoso.sharepoint.com") });
  });
  it("refuses a changed revision, content tag or size, before and after the address is issued, and returns no address", async () => {
    for (const changed of [{ versionId: "current:C2", contentTag: "C2" }, { size: 5 }] as Partial<CloudItem>[]) {
      expect(await openRecordedRevision(port({ first: { ...ITEM, ...changed } }), "drive-1", REC, here)).toEqual({ ok: false, state: "changed", message: CHANGED_MESSAGE });
      const late = await openRecordedRevision(port({ bound: async () => ({ address: "https://contoso.sharepoint.com/dl", expiresAt: null, item: { ...ITEM, ...changed } }) }), "drive-1", REC, here);
      expect(late).toEqual({ ok: false, state: "changed", message: CHANGED_MESSAGE });
    }
    expect(await openRecordedRevision(port({ bound: async () => { throw new CloudError("conflict", "no longer the recorded revision"); } }), "drive-1", REC, here)).toMatchObject({ ok: false, state: "changed" });
  });
  it("refuses an item outside the library, a folder, a missing item and a place the caller does not accept (permissions and folder boundaries stay with the caller)", async () => {
    expect(await openRecordedRevision(port({ first: { ...ITEM, driveId: "other" } }), "drive-1", REC, here)).toMatchObject({ ok: false, state: "refused" });
    expect(await openRecordedRevision(port({ first: { ...ITEM, isFolder: true } }), "drive-1", REC, here)).toMatchObject({ ok: false, state: "refused" });
    expect(await openRecordedRevision(port({ first: null }), "drive-1", REC, here)).toMatchObject({ ok: false, state: "refused" });
    let asked = false;
    const r = await openRecordedRevision(port({ bound: async () => { asked = true; throw new Error("must not be asked"); } }), "drive-1", REC, async () => "This file is no longer in the enquiry's folder.");
    expect(r).toEqual({ ok: false, state: "refused", message: "This file is no longer in the enquiry's folder." }); expect(asked).toBe(false);
  });
  it("a Microsoft failure is recoverable and shows ONLY an allowlisted reason code; exception text, client names, addresses and tokens are never displayed", async () => {
    const r = await openRecordedRevision(port({ bound: async () => { throw new CloudError("unavailable", "the answer carried no address", "no_address"); } }), "drive-1", REC, here);
    expect(r).toMatchObject({ ok: false, state: "retry" }); expect((r as { message: string }).message).toBe("Microsoft could not issue an address just now (unavailable, reason: no_address). Nothing was opened. Try again.");
    const hostile = ["Acme Holdings brief.pdf", "https://contoso.sharepoint.com/dl?tempauth=SECRET", "Bearer abc", "metadata_incomplete extra Acme"];
    for (const text of hostile) {
      for (const detail of [undefined, text, "Acme Holdings"] as const) {
        const m = ((await openRecordedRevision(port({ bound: async () => { throw new CloudError("unavailable", text, detail as never); } }), "drive-1", REC, here)) as { message: string }).message;
        expect(m).toBe("Microsoft could not issue an address just now (unavailable). Nothing was opened. Try again.");
      }
    }
    expect(((await openRecordedRevision(port({ bound: async () => { throw new Error("Acme boom https://x/y?tempauth=SECRET"); } }), "drive-1", REC, here)) as { message: string }).message).not.toMatch(/Acme|SECRET|boom/);
    for (const code of OPEN_REASONS) expect(((await openRecordedRevision(port({ bound: async () => { throw new CloudError("unavailable", "x", code); } }), "drive-1", REC, here)) as { message: string }).message).toContain(`reason: ${code}`);
  });
  it("an initial item lookup failure and a location check failure have distinct fixed reasons, and nothing else from the failure is shown", async () => {
    const lookup = await openRecordedRevision({ getItem: async () => { throw new CloudError("timeout", "Acme Holdings brief.pdf"); }, issueBoundAddress: async () => { throw new Error("must not be asked"); } } as unknown as CloudFilePort, "drive-1", REC, here);
    expect((lookup as { message: string }).message).toBe("Microsoft could not issue an address just now (timeout, reason: item_lookup_failed). Nothing was opened. Try again.");
    const loc = await openRecordedRevision(port({}), "drive-1", REC, async () => { throw new Error("Acme Holdings secret folder"); });
    expect((loc as { message: string }).message).toBe("Microsoft could not issue an address just now (unavailable, reason: location_check_failed). Nothing was opened. Try again.");
    const net = await openRecordedRevision(port({ bound: async () => { throw new CloudError("unavailable", "x", "address_request_failed"); } }), "drive-1", REC, here);
    expect((net as { message: string }).message).toContain("reason: address_request_failed");
  });
});
