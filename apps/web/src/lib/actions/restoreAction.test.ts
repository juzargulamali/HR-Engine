import { beforeEach, describe, expect, it, vi } from "vitest";
import { CloudError, type CloudItem } from "@/lib/m365/types";

// The REAL restore action with the REAL provider-state check (nothing in restoreState is replaced). Only the provider port and the database are in-memory. Fictional ids.
const P = "11111111-1111-4111-8111-111111111111", F = "22222222-2222-4222-8222-222222222222", U = "33333333-3333-4333-8333-333333333333";
const h = vi.hoisted(() => ({ item: null as unknown, getItem: null as unknown as (id: string) => Promise<unknown>, inFolder: true, protectedFile: false, refsFail: false, restoreCalls: [] as unknown[], dbOutcome: (st: string) => ({ outcome: st === "present" ? "restored" : "refused", reason: st }) }));
vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));
vi.mock("@/lib/m365/service", () => ({ isUnderRoot: async () => h.inFolder, verifyWorkspaceRoot: async () => null }));
vi.mock("@/lib/m365/context", () => ({
  db: async () => ({ rpc: async () => ({ data: [], error: null }), auth: { getUser: async () => ({ data: { user: { id: "33333333-3333-4333-8333-333333333333" } } }) } }),
  adminClient: () => ({
    from: (t: string) => {
      const q: Record<string, unknown> = {};
      for (const k of ["select", "eq", "is", "limit"]) q[k] = () => q;
      q.maybeSingle = async () => ({ data: { project_id: "11111111-1111-4111-8111-111111111111", kind: "cloud", deleted_at: "x", cloud_item_id: "it1", cloud_etag: "etag-1", cloud_origin: "selected" }, error: null });
      q.then = (ok: (v: unknown) => unknown) => ok({ data: t === "proj_completions" && h.protectedFile ? [{ id: "c1" }] : [], error: null });
      return q;
    },
    rpc: async (fn: string, a: Record<string, unknown>) => {
      if (fn === "proj_file_references") return h.refsFail ? { data: null, error: { message: "denied" } } : { data: [], error: null };
      h.restoreCalls.push(a); return { data: h.dbOutcome(a.p_provider_state as string), error: null };
    },
  }),
  scopeOf: async () => ({ kind: "project", id: "11111111-1111-4111-8111-111111111111", companyId: "c", ref: "r", segments: [] }),
  runtimeFor: async () => ({ deps: { driveId: "d1", port: { getItem: (id: string) => h.getItem(id) }, store: { getWorkspace: async () => ({ id: "w", driveRef: "d1", rootItemId: "root", pathKey: "k" }) } } }),
}));
import { restoreProjectFile } from "./projectFileGovernance";

const item = (o: Partial<CloudItem> = {}): CloudItem => ({ id: "it1", name: "plan.pdf", driveId: "d1", etag: "etag-1", isFolder: false, isShortcut: false, ...o }) as CloudItem;
const run = async () => { const r = await restoreProjectFile(P, F); return { r, state: (h.restoreCalls.at(-1) as { p_provider_state?: string } | undefined)?.p_provider_state }; };
beforeEach(() => { h.restoreCalls = []; h.inFolder = true; h.protectedFile = false; h.refsFail = false; h.getItem = async () => item(); });

describe("restoreProjectFile: the provider rule is applied with the inputs it needs", () => {
  it("a working file whose content was saved again since the removal is restored as the latest content (same item, same folder)", async () => {
    h.getItem = async () => item({ etag: "etag-2" });
    expect(await run()).toMatchObject({ state: "present", r: { error: null, message: expect.stringMatching(/back in the project/) } });
  });
  it("a PROTECTED file comes back only as the exact recorded revision: a newer save is refused as changed", async () => {
    h.protectedFile = true; h.getItem = async () => item({ etag: "etag-2" });
    expect(await run()).toMatchObject({ state: "changed", r: { error: expect.stringMatching(/replaced by a different one/) } });
    h.getItem = async () => item({ etag: "etag-1" });
    expect(await run()).toMatchObject({ state: "present" });
  });
  it("when protection cannot be read it counts as protected (fail safe), so a newer save is not silently accepted", async () => {
    h.refsFail = true; h.getItem = async () => item({ etag: "etag-2" });
    expect((await run()).state).toBe("changed");
  });
  it.each([
    ["the item is gone", async () => { throw new CloudError("not_found", "x"); }, "missing", /can no longer be found/],
    ["access is refused", async () => { throw new CloudError("forbidden", "x"); }, "denied", /not allowed to read/],
    ["the provider cannot be read just now", async () => { throw new CloudError("timeout", "x"); }, "unreadable", /could not be checked just now/],
    ["the item became a folder", async () => item({ isFolder: true }), "changed", /replaced by a different one/],
    ["the item is a shortcut", async () => item({ isShortcut: true }), "changed", /replaced by a different one/],
    ["the item is in another drive", async () => item({ driveId: "d2" }), "changed", /replaced by a different one/],
  ])("%s", async (_n, get, state, msg) => {
    h.getItem = get as () => Promise<unknown>;
    expect(await run()).toMatchObject({ state, r: { error: expect.stringMatching(msg) } });
  });
  it("an item that left the project's folder is refused as moved, even if it is the same name", async () => {
    h.inFolder = false;
    expect(await run()).toMatchObject({ state: "moved", r: { error: expect.stringMatching(/no longer in this project's working folder/) } });
  });
  it("the database's own refusals (a live duplicate, a missing version) come back in plain words", async () => {
    h.dbOutcome = (st) => ({ outcome: "refused", reason: st === "present" ? "duplicate" : st });
    expect((await run()).r).toEqual({ error: expect.stringMatching(/already in the project under another entry/) });
    h.dbOutcome = () => ({ outcome: "already_live", reason: "" });
    expect((await run()).r).toEqual({ error: null, message: expect.stringMatching(/already in the project/) });
  });
});
void U;
