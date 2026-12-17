import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));
const revalidatePath = vi.fn();
vi.mock("next/cache", () => ({ revalidatePath: (...a: unknown[]) => revalidatePath(...a) }));
const rpc = vi.fn();
vi.mock("@/lib/supabase/server", () => ({ createClient: async () => ({ rpc }) }));

import { confirmScopeLinks } from "./projectsScopeLinks";

const P = "11111111-1111-4111-8111-111111111111";
const I = "33333333-3333-4333-8333-333333333333";
const fd = (o: Record<string, string>, techs: string[] = ["LED wall", "Media player"]) => { const f = new FormData(); for (const [k, v] of Object.entries(o)) f.append(k, v); for (const t of techs) f.append("technology", t); return f; };
const ok = (data: unknown) => rpc.mockResolvedValue({ data, error: null });
beforeEach(() => { rpc.mockReset(); revalidatePath.mockReset(); });

describe("confirmScopeLinks", () => {
  it("groups several technologies under one existing activation with the revision the person saw, and refreshes the pages", async () => {
    ok({ linked: 2, existing: 0, created_items: 0, items: [{ item_id: I, key: "D001", title: "Welcome wall" }] });
    const r = await confirmScopeLinks({ error: null }, fd({ projectId: P, mode: "existing", itemId: I, expectedRev: "7" }));
    expect(rpc).toHaveBeenCalledWith("proj_dp_confirm_scope_links", { p_project_id: P, p_groups: [{ item_id: I, title: "", technologies: ["LED wall", "Media player"] }], p_expected_rev: 7 });
    expect(r).toEqual({ error: null, notice: "2 technologies grouped under “Welcome wall”." });
    expect(revalidatePath).toHaveBeenCalled();
  });
  it("a new activation is named by the person and the notice says it was created", async () => {
    ok({ linked: 2, existing: 0, created_items: 1, items: [{ item_id: I, key: "D009", title: "Screen 1" }] });
    const r = await confirmScopeLinks({ error: null }, fd({ projectId: P, mode: "new", title: "  Screen 1  ", expectedRev: "0" }));
    expect(rpc).toHaveBeenCalledWith("proj_dp_confirm_scope_links", { p_project_id: P, p_groups: [{ item_id: null, title: "Screen 1", technologies: ["LED wall", "Media player"] }], p_expected_rev: 0 });
    expect(r.notice).toBe("2 technologies grouped under “Screen 1”; a new activation was created.");
  });
  it("RETRY: the same confirm again says so and adds nothing twice", async () => {
    ok({ linked: 0, existing: 2, created_items: 0, items: [{ item_id: I, key: "D001", title: "Welcome wall" }] });
    const r = await confirmScopeLinks({ error: null }, fd({ projectId: P, mode: "existing", itemId: I }));
    expect(r).toEqual({ error: null, notice: "2 technologies grouped under “Welcome wall”, nothing added twice." });
    expect(rpc.mock.calls[0]![1]).toMatchObject({ p_expected_rev: null });
  });
  it("a partly new, partly repeated confirm reports both", async () => {
    ok({ linked: 1, existing: 1, created_items: 0, items: [{ item_id: I, key: "D001", title: "Welcome wall" }] });
    expect((await confirmScopeLinks({ error: null }, fd({ projectId: P, mode: "existing", itemId: I }))).notice).toBe("1 technology grouped under “Welcome wall”. 1 technology was already grouped there, nothing added twice.");
  });
  it("sends a technology once however many times the form lists it, and checks the form before calling the database", async () => {
    ok({ linked: 1, existing: 0, created_items: 0, items: [] });
    await confirmScopeLinks({ error: null }, fd({ projectId: P, mode: "existing", itemId: I }, ["LED wall", "LED wall"]));
    expect((rpc.mock.calls[0]![1] as { p_groups: { technologies: string[] }[] }).p_groups[0]!.technologies).toEqual(["LED wall"]);
    rpc.mockClear();
    expect((await confirmScopeLinks({ error: null }, fd({ projectId: P, mode: "existing", itemId: I }, []))).error).toMatch(/at least one technology/);
    expect((await confirmScopeLinks({ error: null }, fd({ projectId: P, mode: "new", title: "" }))).error).toMatch(/Name the new activation/);
    expect((await confirmScopeLinks({ error: null }, fd({ projectId: P, mode: "existing" }))).error).toMatch(/Choose the activation/);
    expect((await confirmScopeLinks({ error: null }, fd({ projectId: P }))).error).toMatch(/Choose an existing activation/);
    expect((await confirmScopeLinks({ error: null }, fd({ projectId: "nope", mode: "new", title: "x" }))).error).toBeTruthy();
    expect(rpc).not.toHaveBeenCalled();
  });
  it("says the database's refusals in words: a stale plan, an outsider or restricted person, another section's manager, a finished project, a technology grouped elsewhere", async () => {
    const refuse = async (message: string, code?: string) => { rpc.mockResolvedValue({ data: null, error: { message, code } }); return (await confirmScopeLinks({ error: null }, fd({ projectId: P, mode: "existing", itemId: I }))).error; };
    expect(await refuse("The plan changed since you opened it. Reload and check the grouping again", "40001")).toMatch(/plan changed since you opened it/);
    expect(await refuse("Only the Project Manager, a temporary project leader or a founder can confirm how the accepted scope is grouped", "42501")).toMatch(/^Only the Project Manager/);
    expect(await refuse("Project not found", "P0002")).toBe("Project not found");
    expect(await refuse("permission denied for function proj_dp_confirm_scope_links")).toBe("You are not allowed to do that.");
    expect(await refuse("This project is completed, so it can no longer be changed", "23514")).toMatch(/can no longer be changed/);
    expect(await refuse('"LED wall" is already grouped under another activation', "23514")).toMatch(/already grouped under another activation/);
    expect(await refuse("The save did not finish in time: TimeoutError")).toMatch(/Reload the page to see whether it went through/);
    expect(await refuse("could not find the function public.proj_dp_confirm_scope_links in the schema cache")).toBe("Projects & Tasks is not installed in this environment yet.");
  });
});
