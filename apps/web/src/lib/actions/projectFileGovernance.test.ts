import { beforeEach, describe, expect, it, vi } from "vitest";

const P = "11111111-1111-4111-8111-111111111111", F = "22222222-2222-4222-8222-222222222222", U = "33333333-3333-4333-8333-333333333333", CREW = "44444444-4444-4444-8444-444444444444";
const h = vi.hoisted(() => ({ rpcUser: vi.fn(), rpcAdmin: vi.fn(), row: vi.fn(), state: vi.fn(), runtime: vi.fn(), latest: vi.fn(), exact: vi.fn(), policy: vi.fn(), tables: vi.fn() }));
vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));
vi.mock("@/lib/m365/context", () => ({
  db: async () => ({ rpc: h.rpcUser, auth: { getUser: async () => ({ data: { user: { id: U } } }) } }),
  adminClient: () => ({ rpc: h.rpcAdmin, from: (t: string) => ({ select: () => { const q: any = { eq: () => q, maybeSingle: () => (h.tables(t) ?? h.row()) }; return q; } }) }),
  scopeOf: async () => ({ kind: "project", id: P, companyId: "c", ref: "r", segments: [] }),
  runtimeFor: h.runtime,
}));
vi.mock("@/lib/m365/boundOpen", () => ({ openLatestSavedContent: h.latest, openRecordedRevision: h.exact }));
vi.mock("@/lib/m365/workingPolicy", () => ({ projectFilePolicy: h.policy }));
vi.mock("@/lib/m365/service", () => ({ isUnderRoot: async () => true, verifyWorkspaceRoot: async () => null }));
vi.mock("@/lib/m365/restoreState", async (orig) => ({ ...(await orig<typeof import("@/lib/m365/restoreState")>()), providerStateOf: h.state }));

import { findFileColleagues, getRemovalImpact, listRemovedFiles, openSiteFile, restoreProjectFile, selectSiteFiles, setFileAssignee } from "./projectFileGovernance";

const liveRt = () => ({ deps: { driveId: "d1", port: {}, store: { getWorkspace: async () => ({ id: "w", driveRef: "d1", rootItemId: "root", pathKey: "k" }) } } });
beforeEach(() => { Object.values(h).forEach((m) => m.mockReset()); h.rpcUser.mockResolvedValue({ data: [], error: null }); h.runtime.mockResolvedValue(liveRt()); });

describe("project file governance actions", () => {
  it("checks the ids before any call", async () => {
    expect(await getRemovalImpact("x", [F])).toEqual({ error: "Choose the files first." });
    expect(await restoreProjectFile(P, "x")).toEqual({ error: "Missing file." });
    expect(await selectSiteFiles(P, CREW, Array(21).fill(F))).toEqual({ error: "Choose up to 20 files." });
    expect(await setFileAssignee(P, "x", true)).toEqual({ error: "Choose a person first." });
    expect(h.rpcUser).not.toHaveBeenCalled();
  });
  it("a failed read of the removed list says so, and is not an empty list", async () => {
    h.rpcUser.mockResolvedValueOnce({ data: null, error: { message: "boom" } });
    expect(await listRemovedFiles(P)).toEqual({ error: "The removed files could not be loaded. Try again." });
  });
  it("restore: a person who is not the manager never reaches the provider or the service function", async () => {
    h.rpcUser.mockResolvedValueOnce({ data: null, error: { message: "Not allowed" } });
    expect((await restoreProjectFile(P, F)).error).toMatch(/Only the Project Manager/);
    expect(h.state).not.toHaveBeenCalled(); expect(h.rpcAdmin).not.toHaveBeenCalled();
  });
  it("restore of a Microsoft file reads its state first and passes exactly that state to the database", async () => {
    h.row.mockResolvedValue({ data: { project_id: P, kind: "cloud", deleted_at: "x", cloud_workspace_id: "w", cloud_item_id: "i1", cloud_etag: "e", cloud_origin: "selected" }, error: null });
    h.state.mockResolvedValue("present"); h.rpcAdmin.mockResolvedValue({ data: { outcome: "restored" }, error: null });
    expect(await restoreProjectFile(P, F)).toEqual({ error: null, message: "The file is back in the project." });
    expect(h.rpcAdmin).toHaveBeenCalledWith("proj_file_restore", { p_actor: U, p_file: F, p_provider_state: "present" });
  });
  it.each([["moved"], ["denied"], ["missing"], ["unreadable"]])("restore refused when the database reports %s", async (reason) => {
    h.row.mockResolvedValue({ data: { project_id: P, kind: "cloud", deleted_at: "x", cloud_item_id: "i1" }, error: null });
    h.state.mockResolvedValue(reason); h.rpcAdmin.mockResolvedValue({ data: { outcome: "refused", reason }, error: null });
    const r = await restoreProjectFile(P, F);
    expect(r.error).toBeTruthy(); expect(r.error).not.toMatch(/etag|drive|rpc/i);
  });
  it("restore of a file from another project is not found; a provider failure becomes unreadable, never a guess", async () => {
    h.row.mockResolvedValue({ data: { project_id: "55555555-5555-4555-8555-555555555555", kind: "cloud", cloud_item_id: "i" }, error: null });
    expect(await restoreProjectFile(P, F)).toEqual({ error: "File not found." });
    h.row.mockResolvedValue({ data: { project_id: P, kind: "cloud", cloud_item_id: "i1" }, error: null });
    h.state.mockRejectedValue(new Error("network")); h.rpcAdmin.mockResolvedValue({ data: { outcome: "refused", reason: "unreadable" }, error: null });
    await restoreProjectFile(P, F);
    expect(h.rpcAdmin).toHaveBeenLastCalledWith("proj_file_restore", { p_actor: U, p_file: F, p_provider_state: "unreadable" });
  });
  it("restore of an uploaded (non Microsoft) file needs no provider check", async () => {
    h.row.mockResolvedValue({ data: { project_id: P, kind: "file", cloud_item_id: null }, error: null });
    h.rpcAdmin.mockResolvedValue({ data: { outcome: "restored" }, error: null });
    expect((await restoreProjectFile(P, F)).error).toBeNull();
    expect(h.runtime).not.toHaveBeenCalled(); expect(h.state).not.toHaveBeenCalled();
  });
  it("impact, assignee and site selection pass the database's answer through in plain words", async () => {
    h.rpcUser.mockResolvedValueOnce({ data: [{ file_id: F, name: "plan.pdf", blocked_by: ["completion evidence"] }], error: null });
    expect(await getRemovalImpact(P, [F])).toEqual({ error: null, impact: [{ fileId: F, name: "plan.pdf", blockedBy: ["completion evidence"] }] });
    h.rpcUser.mockResolvedValueOnce({ data: { added: 2 }, error: null });
    expect(await selectSiteFiles(P, CREW, [F], undefined)).toEqual({ error: null, added: 2 });
    h.rpcUser.mockResolvedValueOnce({ data: {}, error: null });
    expect(await setFileAssignee(P, U, true, "  cover  ")).toEqual({ error: null });
    expect(h.rpcUser).toHaveBeenLastCalledWith("proj_file_assignee_set", { p_project: P, p_user: U, p_active: true, p_reason: "cover" });
  });

  it("searching for a colleague needs two letters, passes only the search text, and a failed search says so", async () => {
    expect(await findFileColleagues(P, " a ")).toEqual({ error: null, people: [] }); expect(h.rpcUser).not.toHaveBeenCalled();
    h.rpcUser.mockResolvedValueOnce({ data: [{ user_id: U, name: "Fictional Ada", company: "Fictional Poland" }], error: null });
    expect(await findFileColleagues(P, "Ada")).toEqual({ error: null, people: [{ userId: U, name: "Fictional Ada", company: "Fictional Poland" }] });
    expect(h.rpcUser).toHaveBeenLastCalledWith("proj_file_assignee_candidates", { p_project: P, p_query: "Ada" });
    h.rpcUser.mockResolvedValueOnce({ data: null, error: { message: "x" } });
    expect(await findFileColleagues(P, "Ada")).toEqual({ error: "The search could not be done just now. Try again." });
  });

  describe("D5 site technician opens a selected file", () => {
    const grant = { project_id: P, drive_ref: "d1", item_id: "i1", revision: "r1", size: 5, read_only: true };
    const tables = (t: string) => (t === "proj_projects" ? { data: { company_id: "c", reference: "R", created_at: "2027-01-01" }, error: null } : t === "file_workspaces" ? { data: { root_item_id: "root", drive_ref: "d1" }, error: null } : null);
    it("the database refuses first: no provider is asked, and the reason is plain", async () => {
      h.rpcUser.mockResolvedValueOnce({ data: null, error: { message: "Not allowed" } });
      const r = await openSiteFile(F);
      expect(r).toMatchObject({ ok: false, state: "refused" }); expect((r as { message: string }).message).toMatch(/withdrawn or the assignment may have ended/);
      expect(h.runtime).not.toHaveBeenCalled(); expect(h.latest).not.toHaveBeenCalled();
    });
    it("an allowed open issues a temporary address through the same bound open as other working files", async () => {
      h.rpcUser.mockResolvedValueOnce({ data: grant, error: null }); h.tables.mockImplementation(tables); h.policy.mockResolvedValue({ use: "latest" });
      h.latest.mockResolvedValue({ ok: true, address: "https://example.invalid/a", expiresAt: null, item: { name: "plan.pdf", size: 5 } });
      expect(await openSiteFile(F)).toMatchObject({ ok: true, name: "plan.pdf" });
      expect(h.rpcUser).toHaveBeenCalledWith("proj_site_file_open", { p_file: F });
    });
    it("a different configured library, or a switched-off runtime, is refused before any provider call", async () => {
      h.rpcUser.mockResolvedValueOnce({ data: { ...grant, drive_ref: "other" }, error: null }); h.tables.mockImplementation(tables);
      expect((await openSiteFile(F)).ok).toBe(false); expect(h.latest).not.toHaveBeenCalled();
      h.rpcUser.mockResolvedValueOnce({ data: grant, error: null }); h.runtime.mockResolvedValue({ off: true, reason: "Microsoft file management is not switched on." });
      expect(await openSiteFile(F)).toMatchObject({ ok: false, state: "off" });
    });
  });
});
