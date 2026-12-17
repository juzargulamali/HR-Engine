import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));
vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));
vi.mock("next/navigation", () => ({ redirect: (to: string) => { throw new Error(`redirect:${to}`); } }));
const rpc = vi.fn();
vi.mock("@/lib/supabase/server", () => ({ createClient: async () => ({ rpc }) }));
import { releaseDeliveryPlan } from "./projectsDeliveryPlan";

const P = "11111111-1111-4111-8111-111111111111";
const fd = () => { const f = new FormData(); f.append("projectId", P); return f; };
beforeEach(() => rpc.mockReset());

const UNKNOWN = /outcome is not known/i;
const RAW = /fetch failed|TimeoutError|AbortError|ECONN|SQLSTATE|check constraint|RLS|row-level|permission denied|schema cache/i;
const run = async (error: unknown) => { rpc.mockResolvedValue({ data: null, error }); return (await releaseDeliveryPlan({ error: null }, fd())).error ?? ""; };

describe("releaseDeliveryPlan when the database refuses the release", () => {
  it("a proven rejection (retired item) says nothing was released, why in plain words, and that it is safe to release again", async () => {
    for (const code of ["23514", "P0001"]) {
      const e = await run({ code, message: "Panel X is retired and cannot be requested" });
      expect(e).toContain("Nothing was released.");
      expect(e).toMatch(/retired/i);
      expect(e).toMatch(/safe to release again/i);
      expect(e).not.toMatch(UNKNOWN);
      expect(e).not.toMatch(RAW);
    }
  });
  it("a proven rejection with an unreadable database reason still says nothing was released, without raw text", async () => {
    const e = await run({ code: "23514", message: 'new row for relation "proj_plan_lines" violates check constraint "x_chk"' });
    expect(e).toContain("Nothing was released.");
    expect(e).not.toMatch(RAW);
    expect(e).not.toContain("proj_plan_lines");
  });
  it("a permission refusal uses the safe mapping and is a proven rejection", async () => {
    const e = await run({ code: "42501", message: "permission denied for function proj_dp_release" });
    expect(e).toContain("You are not allowed to do that.");
    expect(e).toContain("Nothing was released.");
    expect(e).not.toMatch(RAW);
    expect(e).not.toContain("proj_dp_release");
  });
  it("a missing function uses the safe mapping", async () => {
    const e = await run({ code: "PGRST202", message: "Could not find the function public.proj_dp_release in the schema cache" });
    expect(e).toContain("not installed");
    expect(e).not.toMatch(RAW);
  });
  it("a failed response with no database code has an unknown outcome", async () => {
    for (const error of [{ message: "TypeError: fetch failed", code: "" }, { message: "FetchError: socket hang up" }, { message: "" }]) {
      const e = await run(error);
      expect(e).toMatch(UNKNOWN);
      expect(e).toMatch(/Equipment tab/);
      expect(e).toMatch(/refresh/i);
      expect(e).not.toContain("Nothing was released");
      expect(e).not.toMatch(RAW);
    }
  });
  it("a timeout or abort has an unknown outcome, even when a code is present", async () => {
    for (const error of [{ message: "TimeoutError: The operation was aborted due to timeout" }, { name: "AbortError", message: "AbortError: This operation was aborted" }, { code: "57014", message: "canceling statement due to statement timeout" }, { code: "08006", message: "connection failure" }]) {
      const e = await run(error);
      expect(e).toMatch(UNKNOWN);
      expect(e).not.toContain("Nothing was released");
      expect(e).not.toMatch(RAW);
    }
  });
  it("does not retry on its own", async () => {
    await run({ message: "TypeError: fetch failed" });
    expect(rpc).toHaveBeenCalledTimes(1);
  });
});

describe("releaseDeliveryPlan success", () => {
  it("reports an ordinary release", async () => {
    rpc.mockResolvedValue({ data: { tasks: 2, equipment: 1, external: 0, skipped: [] }, error: null });
    const r = await releaseDeliveryPlan({ error: null }, fd());
    expect(r.error).toBeNull();
    expect(r.notice).toContain("Released: 2 tasks created, 1 line added to the draft equipment request.");
  });
  it("still reports a successful release and skipped lines honestly", async () => {
    rpc.mockResolvedValue({ data: { tasks: 1, equipment: 0, external: 0, skipped: [{ line: "L0002", reason: "no owner" }] }, error: null });
    const r = await releaseDeliveryPlan({ error: null }, fd());
    expect(r.error).toBeNull();
    expect(r.notice).toContain("L0002 (no owner)");
  });
});
