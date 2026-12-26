import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));
vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));
vi.mock("@/lib/m365/commercial-private", () => ({ storedLookup: async () => "none", storedOpen: async () => ({ url: null, error: "x" }), storedEnd: async () => true, storedPictureAddress: async () => ({ state: "none" }), readStoredBytes: async (_b: string, _p: string, legacy: () => Promise<Uint8Array | null>) => legacy() }));

const P = "11111111-1111-4111-8111-111111111111";
const F = "22222222-2222-4222-8222-222222222222";
const T = "33333333-3333-4333-8333-333333333333";
const LINK = "44444444-4444-4444-8444-444444444444";
const SECRET_NAME = "Contract scan (restricted)";

type AnyFn = (...a: unknown[]) => unknown;
const calls: string[] = [];
const fileRow = vi.fn<AnyFn>();
const userRpc = vi.fn<AnyFn>();
const signed = vi.fn<AnyFn>();
vi.mock("@/lib/supabase/admin", () => ({ createAdminClient: () => ({ storage: { from: () => ({ createSignedUrl: (...a: unknown[]) => { calls.push("admin.sign"); return signed(...a); } }) } }) }));
vi.mock("@/lib/supabase/server", () => ({
  createClient: async () => ({
    rpc: (...a: unknown[]) => { calls.push(`rpc:${String(a[0])}`); return userRpc(...a); },
    from: () => { const q: Record<string, unknown> = {}; q.select = () => q; q.eq = () => q; q.maybeSingle = () => { calls.push("read:proj_files"); return fileRow(); }; return q; },
  }),
}));

const cloudAddress = vi.fn<AnyFn>();
vi.mock("@/lib/actions/fileWorkspace", () => ({ getCloudFileAddress: (...a: unknown[]) => { calls.push("cloud.address"); return cloudAddress(...a); } }));
import { getPlanFilePreview, linkPlanFile, unlinkPlanFile } from "./projectsMedia";

const fd = (o: Record<string, string>) => { const f = new FormData(); for (const [k, v] of Object.entries(o)) f.set(k, v); return f; };
const good = { projectId: P, targetType: "item", targetId: T, fileId: F, role: "reference" };
const pdf = { id: F, kind: "file", label: "Layout", original_name: "layout.pdf", url: null, storage_path: "p/layout.pdf", mime_type: "application/pdf", deleted_at: null };

beforeEach(() => { cloudAddress.mockReset(); calls.length = 0; fileRow.mockReset(); userRpc.mockReset(); signed.mockReset(); });

describe("linkPlanFile", () => {
  it("links through the database function with ids only and refreshes", async () => {
    userRpc.mockResolvedValue({ data: { id: LINK, created: true }, error: null });
    const r = await linkPlanFile({ error: null }, fd(good));
    expect(r).toMatchObject({ error: null, id: LINK, notice: "File attached." });
    expect(userRpc).toHaveBeenCalledWith("proj_dp_link_file", { p_project_id: P, p_target_type: "item", p_target_id: T, p_file_id: F, p_role: "reference" });
  });
  it("tells the person when the file is already there (a double submit is not an error)", async () => {
    userRpc.mockResolvedValue({ data: { id: LINK, existing: true }, error: null });
    expect(await linkPlanFile({ error: null }, fd(good))).toMatchObject({ error: null, notice: "That file is already attached here." });
  });
  it("refuses bad input before calling the database", async () => {
    expect((await linkPlanFile({ error: null }, fd({ ...good, fileId: "" }))).error).toBe("Choose a file.");
    expect((await linkPlanFile({ error: null }, fd({ ...good, role: "passport" }))).error).toMatch(/Choose reference/);
    expect((await linkPlanFile({ error: null }, fd({ ...good, targetType: "x" }))).error).toMatch(/belongs to/);
    expect(userRpc).not.toHaveBeenCalled();
  });
  it("passes the database's refusal through in plain words", async () => {
    userRpc.mockResolvedValue({ data: null, error: { message: "You cannot attach files here" } });
    expect((await linkPlanFile({ error: null }, fd(good))).error).toBe("You cannot attach files here");
    userRpc.mockResolvedValue({ data: null, error: { message: "permission denied for function" } });
    expect((await linkPlanFile({ error: null }, fd(good))).error).toBe("You are not allowed to do that.");
  });
});

describe("unlinkPlanFile", () => {
  it("removes one link only", async () => {
    userRpc.mockResolvedValue({ data: { id: LINK, removed: true }, error: null });
    expect(await unlinkPlanFile(LINK)).toEqual({ error: null });
    expect(userRpc).toHaveBeenCalledWith("proj_dp_unlink_file", { p_link_id: LINK });
  });
  it("rejects a bad id and reports a refusal", async () => {
    expect((await unlinkPlanFile("nope")).error).toBe("Missing file link.");
    userRpc.mockResolvedValue({ data: null, error: { message: "You cannot change this file link" } });
    expect((await unlinkPlanFile(LINK)).error).toBe("You cannot change this file link");
  });
});

describe("getPlanFilePreview (access is checked BEFORE a URL is minted)", () => {
  const linkedExtras = { file_links: [{ file_id: F }], inputs: [] };
  it("mints a 60 second URL for a linked file the caller can read, inline for the dialog", async () => {
    fileRow.mockResolvedValue({ data: pdf, error: null });
    userRpc.mockResolvedValue({ data: linkedExtras, error: null });
    signed.mockResolvedValue({ data: { signedUrl: "https://s.test/sign?token=t" }, error: null });
    const r = await getPlanFilePreview(F, P);
    expect(r).toEqual({ kind: "pdf", url: "https://s.test/sign?token=t", name: "Layout", mime: "application/pdf", error: null });
    expect(signed).toHaveBeenCalledWith("p/layout.pdf", 60, undefined);
    expect(calls).toEqual(["read:proj_files", "rpc:proj_dp_os_extras", "admin.sign"]);
  });
  it("asks for a download name only when the Download button is used", async () => {
    fileRow.mockResolvedValue({ data: pdf, error: null });
    userRpc.mockResolvedValue({ data: linkedExtras, error: null });
    signed.mockResolvedValue({ data: { signedUrl: "https://s.test/x" }, error: null });
    await getPlanFilePreview(F, P, { download: true });
    expect(signed).toHaveBeenCalledWith("p/layout.pdf", 60, { download: "layout.pdf" });
  });
  it("a file of another project, a restricted file and a deleted file are the same refusal: no URL, no name, and no signing", async () => {
    for (const row of [null, { ...pdf, deleted_at: "2027-01-01" }]) {
      fileRow.mockResolvedValue({ data: row, error: null });
      const r = await getPlanFilePreview(F, P);
      expect(r).toEqual({ kind: null, url: null, name: null, mime: null, error: "This file is not available to you here." });
    }
    expect(userRpc).not.toHaveBeenCalled();
    expect(signed).not.toHaveBeenCalled();
  });
  it("never reveals a restricted file's name, even when the caller's own read somehow returned it but the plan does not list it", async () => {
    fileRow.mockResolvedValue({ data: { ...pdf, label: SECRET_NAME }, error: null });
    userRpc.mockResolvedValue({ data: { file_links: [], inputs: [] }, error: null });
    const r = await getPlanFilePreview(F, P);
    expect(JSON.stringify(r)).not.toContain(SECRET_NAME);
    expect(r.url).toBeNull();
    expect(signed).not.toHaveBeenCalled();
  });
  it("refuses a file that is in the project but not linked in the plan", async () => {
    fileRow.mockResolvedValue({ data: pdf, error: null });
    userRpc.mockResolvedValue({ data: { file_links: [{ file_id: "other" }], inputs: [] }, error: null });
    expect((await getPlanFilePreview(F, P)).url).toBeNull();
    expect(signed).not.toHaveBeenCalled();
  });
  it("accepts an input's received file and an input event's file", async () => {
    fileRow.mockResolvedValue({ data: pdf, error: null });
    signed.mockResolvedValue({ data: { signedUrl: "https://s.test/x" }, error: null });
    userRpc.mockResolvedValue({ data: { file_links: [], inputs: [{ received_file_id: F, events: [] }] }, error: null });
    expect((await getPlanFilePreview(F, P)).error).toBeNull();
    userRpc.mockResolvedValue({ data: { file_links: [], inputs: [{ received_file_id: null, events: [{ file_id: F }] }] }, error: null });
    expect((await getPlanFilePreview(F, P)).error).toBeNull();
  });
  it("a summary-only user (the plan read says not found) gets the same refusal", async () => {
    fileRow.mockResolvedValue({ data: pdf, error: null });
    userRpc.mockResolvedValue({ data: null, error: { message: "Project not found" } });
    expect((await getPlanFilePreview(F, P)).error).toBe("This file is not available to you here.");
    userRpc.mockResolvedValue({ data: null, error: { message: "timeout" } });
    const r = await getPlanFilePreview(F, P);
    expect(r.error).toMatch(/could not be checked/);
    expect(signed).not.toHaveBeenCalled();
  });
  it("returns a stored link's address without signing, and reports a signing failure", async () => {
    userRpc.mockResolvedValue({ data: linkedExtras, error: null });
    fileRow.mockResolvedValue({ data: { ...pdf, kind: "link", url: "https://files.example.test/a", storage_path: null, mime_type: null }, error: null });
    expect(await getPlanFilePreview(F, P)).toMatchObject({ kind: "link", url: "https://files.example.test/a" });
    expect(signed).not.toHaveBeenCalled();
    fileRow.mockResolvedValue({ data: pdf, error: null });
    signed.mockResolvedValue({ data: null, error: { message: "x" } });
    expect((await getPlanFilePreview(F, P)).error).toBe("The file could not be opened.");
  });
  it("rejects malformed ids without any read", async () => {
    expect((await getPlanFilePreview("x", P)).error).toBe("Missing file.");
    expect(calls).toEqual([]);
  });
  it("never puts a URL in the link results (links are ids only)", async () => {
    userRpc.mockResolvedValue({ data: { id: LINK, created: true }, error: null });
    const r = await linkPlanFile({ error: null }, fd(good));
    expect(JSON.stringify(r)).not.toMatch(/https?:|token=/);
  });
});

describe("R4: a Microsoft file linked in the plan opens through the exact-revision open (never Storage)", () => {
  const cloudRow = { id: F, kind: "cloud", label: "Site layout", original_name: "layout.dwg", url: null, storage_path: null, mime_type: null, deleted_at: null };
  const linked = { file_links: [{ file_id: F, kind: "cloud" }], inputs: [] };
  it("a linked Microsoft file gets a temporary address from getCloudFileAddress; no Storage signing, no storage path needed", async () => {
    fileRow.mockResolvedValue({ data: cloudRow, error: null });
    userRpc.mockResolvedValue({ data: linked, error: null });
    cloudAddress.mockResolvedValue({ ok: true, address: "https://t.sharepoint.com/download?x", expiresAt: null, name: "layout.dwg", sizeBytes: 5, notice: "n" });
    const r = await getPlanFilePreview(F, P, { download: true });
    expect(r).toMatchObject({ url: "https://t.sharepoint.com/download?x", name: "Site layout", error: null });
    expect(cloudAddress).toHaveBeenCalledWith(P, F);
    expect(signed).not.toHaveBeenCalled();
    expect(calls).toEqual(["read:proj_files", "rpc:proj_dp_os_extras", "cloud.address"]);
  });
  it("a Microsoft file the plan does not list for this reader (not on the pilot, switch off, other link) is the plain refusal and Microsoft is never asked", async () => {
    fileRow.mockResolvedValue({ data: cloudRow, error: null });
    userRpc.mockResolvedValue({ data: { file_links: [], inputs: [] }, error: null });
    expect(await getPlanFilePreview(F, P)).toEqual({ kind: null, url: null, name: null, mime: null, error: "This file is not available to you here." });
    expect(cloudAddress).not.toHaveBeenCalled();
  });
  it("a changed or unavailable revision says so and returns no address", async () => {
    fileRow.mockResolvedValue({ data: cloudRow, error: null });
    userRpc.mockResolvedValue({ data: linked, error: null });
    cloudAddress.mockResolvedValue({ ok: false, state: "changed", message: "This file was changed in Microsoft after it was attached." });
    expect(await getPlanFilePreview(F, P)).toEqual({ kind: null, url: null, name: null, mime: null, error: "This file was changed in Microsoft after it was attached." });
  });
  it("a malformed open answer is a plain failure, never an address", async () => {
    fileRow.mockResolvedValue({ data: cloudRow, error: null });
    userRpc.mockResolvedValue({ data: linked, error: null });
    for (const bad of [null, undefined, {}, { ok: true }, { ok: true, address: "" }]) {
      cloudAddress.mockResolvedValueOnce(bad);
      const r = await getPlanFilePreview(F, P);
      expect(r.url).toBeNull(); expect(r.error).toBeTruthy();
    }
  });
});
