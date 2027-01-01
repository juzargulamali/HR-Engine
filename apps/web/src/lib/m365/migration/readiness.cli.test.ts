import { describe, expect, it } from "vitest";
import { runPhaseCli } from "./phasesCli";

const CO = ["c1", "c2", "c3"].map((id) => ({ id, legal_name: `Fictional ${id}` }));
const admin = (libs: (co: string, g: string) => unknown = (co, g) => [{ tenant_ref: "T", site_ref: `s${co}${g}`, drive_ref: `d${co}${g}`, root_item_id: `r${co}${g}` }]) => {
  const q: Record<string, unknown> = {}; for (const k of ["select", "eq", "is", "order"]) q[k] = () => q; q.then = (ok: (v: unknown) => unknown) => ok({ data: CO, error: null });
  return { from: () => q, rpc: async (fn: string, a: Record<string, string>) => (fn === "file_private_library_get" ? { data: libs(a.p_company!, a.p_group!), error: null } : { data: false, error: null }) } as never;
};
async function run(readiness: Parameters<typeof runPhaseCli>[1] extends infer H ? (H extends { readiness?: infer R } ? R : never) : never, env: Record<string, string> = {}) {
  const out: string[] = []; const code = await runPhaseCli(["readiness"], { log: (l: string) => out.push(l), env, readiness } as never);
  return { code, out };
}
describe("owner command: readiness (read only)", () => {
  it("prints fixed words and counts only; mapping alone is not ready, a passing probe is", async () => {
    const a = await run({ admin: admin(), tenantId: "T" });
    expect(a.code).toBe(1); const j = JSON.parse(a.out[0]!);
    expect(j).toMatchObject({ configuredReady: true, effectiveAccess: "not_checked", readyToSwitch: false }); expect(j.cells).toHaveLength(9);
    expect(a.out.join("\n")).not.toMatch(/sc1|dc1|rc1/); expect(a.out.at(-1)).toMatch(/READ-ONLY/);
    const b = await run({ admin: admin(), tenantId: "T", probe: async () => true });
    expect(b.code).toBe(0); expect(JSON.parse(b.out[0]!)).toMatchObject({ readyToSwitch: true });
  });
  it("one missing destination exits 1 and names it; missing settings refuse with no read at all", async () => {
    const m = await run({ admin: admin((co, g) => (co === "c1" && g === "hr" ? [] : [{ tenant_ref: "T", site_ref: "s", drive_ref: `d${co}${g}`, root_item_id: "r" }])), tenantId: "T", probe: async () => true });
    expect(m.code).toBe(1); expect(JSON.parse(m.out[0]!).blockers[0]).toMatch(/People & HR has no approved destination/);
    const refused = await run(undefined as never, {});
    expect(refused.code).toBe(2); expect(refused.out[0]).toMatch(/^Refused/);
  });
});
