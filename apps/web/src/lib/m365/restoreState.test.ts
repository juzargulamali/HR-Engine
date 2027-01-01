import { describe, expect, it } from "vitest";
import { providerStateOf, RESTORE_MESSAGES } from "./restoreState";
import { CloudError, type CloudItem } from "./types";

const item = (o: Partial<CloudItem> = {}): CloudItem => ({ id: "i1", name: "plan.pdf", parentId: "root", isFolder: false, isShortcut: false, driveId: "d1", size: 1, etag: "e1", contentTag: null, versionId: null, modifiedAt: null, ...o });
const port = (r: () => Promise<CloudItem | null>) => ({ getItem: r });
const inside = async () => true;

describe("D9 provider state of a removed file", () => {
  it("names each cause separately", async () => {
    expect(await providerStateOf(port(async () => item()), "d1", { itemId: "i1" }, inside)).toBe("present");
    expect(await providerStateOf(port(async () => null), "d1", { itemId: "i1" }, inside)).toBe("missing");
    expect(await providerStateOf(port(async () => { throw new CloudError("not_found", "x"); }), "d1", { itemId: "i1" }, inside)).toBe("missing");
    expect(await providerStateOf(port(async () => { throw new CloudError("forbidden", "x"); }), "d1", { itemId: "i1" }, inside)).toBe("denied");
    expect(await providerStateOf(port(async () => item()), "d1", { itemId: "i1" }, async () => false)).toBe("moved");
    expect(await providerStateOf(port(async () => item({ driveId: "other" })), "d1", { itemId: "i1" }, inside)).toBe("changed");
    expect(await providerStateOf(port(async () => item({ isFolder: true })), "d1", { itemId: "i1" }, inside)).toBe("changed");
    expect(await providerStateOf(port(async () => item({ etag: "e2" })), "d1", { itemId: "i1", etag: "e1", exactRevision: true }, inside)).toBe("changed");
  });
  it("an ordinary working file whose content moved on is still present (latest saved content policy)", async () => {
    expect(await providerStateOf(port(async () => item({ etag: "e2" })), "d1", { itemId: "i1", etag: "e1" }, inside)).toBe("present");
  });
  it("a failed read is unreadable, never missing; a failed folder check is unreadable too", async () => {
    for (const k of ["timeout", "throttled", "unavailable"] as const) expect(await providerStateOf(port(async () => { throw new CloudError(k, "x"); }), "d1", { itemId: "i1" }, inside)).toBe("unreadable");
    expect(await providerStateOf(port(async () => { throw new Error("boom"); }), "d1", { itemId: "i1" }, inside)).toBe("unreadable");
    expect(await providerStateOf(port(async () => item()), "d1", { itemId: "i1" }, async () => { throw new Error("x"); })).toBe("unreadable");
  });
  it("every refusal has a plain message with no internal words", () => {
    for (const m of Object.values(RESTORE_MESSAGES)) expect(m).not.toMatch(/etag|drive|token|graph|rpc|null/i);
  });
});
