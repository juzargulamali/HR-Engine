import { beforeEach, describe, expect, it, vi } from "vitest";
vi.mock("server-only", () => ({}));

const rpc = vi.fn(); const from = vi.fn();
vi.mock("@/lib/supabase/server", () => ({ createClient: async () => ({ rpc: (...a: unknown[]) => rpc(...a), from: (...a: unknown[]) => from(...a) }) }));
import { loadProjectFileChoices } from "./data";

const P = "11111111-1111-4111-8111-111111111111";
beforeEach(() => { rpc.mockReset(); from.mockReset(); });

describe("loadProjectFileChoices (R4: the database decides what the plan will accept)", () => {
  it("asks proj_plan_file_choices as the signed-in user and reads no table", async () => {
    rpc.mockResolvedValue({ data: [{ id: "a", kind: "file", name: "Layout.pdf" }, { id: "b", kind: "cloud", name: "Site.dwg" }, { id: "c", kind: "link", name: "Board" }], error: null });
    expect(await loadProjectFileChoices(P)).toEqual([{ id: "a", kind: "file", name: "Layout.pdf" }, { id: "b", kind: "cloud", name: "Site.dwg" }, { id: "c", kind: "link", name: "Board" }]);
    expect(rpc).toHaveBeenCalledWith("proj_plan_file_choices", { p_project_id: P });
    expect(from).not.toHaveBeenCalled();
  });
  it("an empty answer is an empty list (distinct from a failure)", async () => {
    rpc.mockResolvedValue({ data: [], error: null });
    expect(await loadProjectFileChoices(P)).toEqual([]);
  });
  it("a failed call, a denied call and a malformed answer are null (could not load), never an empty list", async () => {
    for (const r of [{ data: null, error: { message: "boom", code: "XX000" } }, { data: null, error: { message: "Project not found", code: "P0002" } }, { data: null, error: null }, { data: { id: "a" }, error: null }, { data: "x", error: null }]) {
      rpc.mockResolvedValueOnce(r);
      expect(await loadProjectFileChoices(P)).toBeNull();
    }
    expect(from).not.toHaveBeenCalled();
  });
  it("drops malformed entries (no id, unknown kind, no name) instead of offering them", async () => {
    rpc.mockResolvedValue({ data: [null, { id: "a", kind: "file", name: "ok" }, { kind: "file", name: "no id" }, { id: "x", kind: "weird", name: "w" }, { id: "y", kind: "file" }], error: null });
    expect(await loadProjectFileChoices(P)).toEqual([{ id: "a", kind: "file", name: "ok" }]);
  });
  it("on a database without the new function (older schema) it falls back to ordinary files and links only, never a cloud row", async () => {
    rpc.mockResolvedValue({ data: null, error: { code: "42883", message: "function proj_plan_file_choices does not exist" } });
    const q: Record<string, unknown> = {}; for (const m of ["select", "eq", "is", "order", "limit"]) q[m] = () => q;
    q.then = (res: (v: unknown) => unknown) => res({ data: [{ id: "a", kind: "file", label: "L", original_name: null, url: null }, { id: "b", kind: "cloud", label: "C", original_name: null, url: null }], error: null });
    from.mockReturnValue(q);
    expect(await loadProjectFileChoices(P)).toEqual([{ id: "a", kind: "file", name: "L" }]);
  });
});
