import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));
vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));
// what the data service answers to the update: rows changed (a System Administrator) or none at all (RLS hides the row from anyone else: no error is raised)
let answer: { data: { id: string }[] | null; error: { message: string } | null } = { data: [{ id: "x" }], error: null };
const update = vi.fn();
vi.mock("@/lib/supabase/server", () => ({
  createClient: async () => ({
    auth: { getUser: async () => ({ data: { user: { id: "u1" } } }) },
    from: () => ({ update: (v: unknown) => { update(v); return { eq: () => ({ select: async () => answer }) }; } }),
  }),
}));
import { restoreCompany, softDeleteCompany } from "./companies";

const NOT_ALLOWED = "Only a System Administrator can change company details.";
beforeEach(() => { update.mockClear(); answer = { data: [{ id: "x" }], error: null }; });

describe("deactivate and restore company (fictional ids)", () => {
  it("a System Administrator's change reports success", async () => {
    expect(await softDeleteCompany("c1")).toEqual({ error: null });
    expect(await restoreCompany("c1")).toEqual({ error: null });
    expect(update).toHaveBeenCalledTimes(2);
  });
  it("a change that touched no row (not allowed: RLS hides the row and raises nothing) is reported as refused, never as success", async () => {
    answer = { data: [], error: null };
    expect(await softDeleteCompany("c1")).toEqual({ error: NOT_ALLOWED });
    expect(await restoreCompany("c1")).toEqual({ error: NOT_ALLOWED });
  });
  it("a data service error is reported without its raw text", async () => {
    answer = { data: null, error: { message: "boom" } };
    expect(await softDeleteCompany("c1")).toEqual({ error: "That couldn’t be completed. Reload and check before trying again." });
    expect(await restoreCompany("c1")).toEqual({ error: "That couldn’t be completed. Reload and check before trying again." });
  });
});
