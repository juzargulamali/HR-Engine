import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));
vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));
vi.mock("next/navigation", () => ({ redirect: (to: string) => { throw new Error(`redirect:${to}`); } }));
const rpc = vi.fn();
vi.mock("@/lib/supabase/server", () => ({ createClient: async () => ({ rpc }) }));
import { declarePlanLineSame } from "./projectsDeliveryPlan";

const U = (n: number) => `${String(n).repeat(8)}-${String(n).repeat(4)}-4${String(n).repeat(3)}-8${String(n).repeat(3)}-${String(n).repeat(12)}`;
const seen = { plan_version: 3, plan_qty: 6, link: null, request_qty: 6, own_qty: null };
const fd = (extra: Record<string, string> = {}) => { const f = new FormData(); f.append("projectId", U(1)); f.append("lineId", U(2)); f.append("requestLineId", U(3)); f.append("seen", JSON.stringify(seen)); for (const [k, v] of Object.entries(extra)) f.set(k, v); return f; };
beforeEach(() => rpc.mockReset());

describe("declarePlanLineSame (Same requirement)", () => {
  it("sends what the person reviewed with the two ids, so the database can compare it under its locks", async () => {
    rpc.mockResolvedValue({ data: { changed: true, qty: 6 }, error: null });
    await declarePlanLineSame({ error: null }, fd());
    expect(rpc).toHaveBeenCalledWith("proj_dp_declare_same", { p_line_id: U(2), p_request_line_id: U(3), p_expect: seen });
  });
  it("a missing or unreadable review never reaches the database", async () => {
    const f = fd(); f.delete("seen");
    expect((await declarePlanLineSame({ error: null }, f)).error).toMatch(/Nothing was changed/);
    expect((await declarePlanLineSame({ error: null }, fd({ seen: "{not json" }))).error).toMatch(/Review the two lines again.*Nothing was changed/);
    expect(rpc).not.toHaveBeenCalled();
  });
  it("a changed draft leaves both lines unchanged and says to refresh, in plain words", async () => {
    rpc.mockResolvedValue({ data: null, error: { code: "55000", message: "The plan or the request changed after you opened this. Nothing was changed: refresh the page" } });
    const r = await declarePlanLineSame({ error: null }, fd());
    expect(r.error).toMatch(/changed after you opened this.*nothing was changed.*reload the page.*open Same requirement again.*still separate/i);
    expect(r.error).not.toMatch(/40001|SQLSTATE/);
  });
  it("the success message states the quantity actually saved", async () => {
    rpc.mockResolvedValue({ data: { changed: true, duplicate_cancelled: true, qty: 8 }, error: null });
    expect((await declarePlanLineSame({ error: null }, fd())).notice).toMatch(/one requirement of 8/);
    rpc.mockResolvedValue({ data: { changed: false, qty: 6 }, error: null });
    expect((await declarePlanLineSame({ error: null }, fd())).notice).toMatch(/already linked of 6\. Nothing changed|already linked.*6/);
  });
});
