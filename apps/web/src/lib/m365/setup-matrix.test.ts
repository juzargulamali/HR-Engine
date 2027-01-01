import { describe, expect, it } from "vitest";
import { setupMatrix } from "./setup-matrix";

const CO = [{ id: "c1", name: "Fictional UAE" }, { id: "c2", name: "Fictional KSA" }, { id: "c3", name: "Fictional Poland" }];
const lib = (n: string, tenant = "T") => ({ tenant_ref: tenant, site_ref: `s-${n}`, drive_ref: `d-${n}`, root_item_id: `r-${n}` });
function admin(over: (co: string, g: string) => unknown, mode: unknown = { data: false, error: null }) {
  return { rpc: async (fn: string, a: Record<string, string>) => fn === "file_private_library_get" ? (over(a.p_company!, a.p_group!) as never) : (mode as never) } as never;
}
const all = (co: string, g: string) => ({ data: [lib(`${co}-${g}`)], error: null });

describe("D1 setup matrix (read only)", () => {
  it("three companies by three groups, each with its own destination, is ready", async () => {
    const m = await setupMatrix(admin(all), { tenantId: "T" }, CO);
    expect(m.cells).toHaveLength(9); expect(m.readyToSwitch).toBe(true); expect(m.blockers).toEqual([]);
  });
  it("one missing cell blocks the whole switch and is named in plain words", async () => {
    const m = await setupMatrix(admin((co, g) => (co === "c2" && g === "hr" ? { data: [], error: null } : all(co, g))), { tenantId: "T" }, CO);
    expect(m.readyToSwitch).toBe(false); expect(m.blockers).toEqual(["Fictional KSA: People & HR has no approved destination"]);
  });
  it("another tenant's library, a shared destination and an unreadable cell each block", async () => {
    const wrong = await setupMatrix(admin((co, g) => ({ data: [lib(`${co}-${g}`, co === "c1" && g === "shared" ? "OTHER" : "T")], error: null })), { tenantId: "T" }, CO);
    expect(wrong.blockers).toEqual(["Fictional UAE: shared is approved for a different Microsoft tenant"]);
    const twin = await setupMatrix(admin((co, g) => ({ data: [lib(g === "hr" ? "same" : `${co}-${g}`)], error: null })), { tenantId: "T" }, CO);
    expect(twin.readyToSwitch).toBe(false); expect(twin.blockers.length).toBe(2);                       // the second and third company's HR cell reuse the first's folder
    const bad = await setupMatrix(admin((co, g) => (co === "c3" && g === "commercial" ? { data: null, error: { message: "x" } } : all(co, g))), { tenantId: "T" }, CO);
    expect(bad.blockers).toEqual(["Fictional Poland: private commercial could not be read"]);
  });
  it("an unreadable storage setting blocks; so does an empty company list", async () => {
    const m = await setupMatrix(admin(all, { data: null, error: { message: "x" } }), { tenantId: "T" }, CO);
    expect(m.mode).toBe("unreadable"); expect(m.readyToSwitch).toBe(false);
    expect((await setupMatrix(admin(all), { tenantId: "T" }, [])).readyToSwitch).toBe(false);
  });
  it("the answer carries no site, library or item identifier", async () => {
    const m = await setupMatrix(admin(all), { tenantId: "T" }, CO);
    expect(JSON.stringify(m)).not.toMatch(/s-c1|d-c1|r-c1/);
  });
});
