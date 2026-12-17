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

describe("releaseDeliveryPlan when the database refuses a hardware line", () => {
  it("says nothing was released, keeps the database reason, and explains the safe retry", async () => {
    rpc.mockResolvedValue({ data: null, error: { message: "Panel X is retired and cannot be requested" } });
    const r = await releaseDeliveryPlan({ error: null }, fd());
    expect(r.error).toContain("Nothing was released.");
    expect(r.error).toContain("Panel X is retired and cannot be requested");
    expect(r.error).toContain("release again");
  });
  it("still reports a successful release and skipped lines honestly", async () => {
    rpc.mockResolvedValue({ data: { tasks: 1, equipment: 0, external: 0, skipped: [{ line: "L0002", reason: "no owner" }] }, error: null });
    const r = await releaseDeliveryPlan({ error: null }, fd());
    expect(r.error).toBeNull();
    expect(r.notice).toContain("L0002 (no owner)");
  });
});
