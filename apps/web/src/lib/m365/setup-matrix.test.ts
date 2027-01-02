import { describe, expect, it } from "vitest";
import { setupMatrix } from "./setup-matrix";

const CO = [{ id: "c1", name: "Fictional UAE" }, { id: "c2", name: "Fictional KSA" }, { id: "c3", name: "Fictional Poland" }];
const lib = (n: string, tenant = "T") => ({ tenant_ref: tenant, site_ref: `s-${n}`, drive_ref: `d-${n}`, root_item_id: `r-${n}` });
type Opt = { companies?: { id: string; legal_name: string }[] | "error"; mode?: unknown };
function admin(over: (co: string, g: string) => unknown, o: Opt = {}) {
  const companies = o.companies ?? CO.map((c) => ({ id: c.id, legal_name: c.name }));
  const q: Record<string, unknown> = {}; for (const k of ["select", "eq", "is", "order"]) q[k] = () => q;
  q.then = (ok: (v: unknown) => unknown) => ok(companies === "error" ? { data: null, error: { message: "x" } } : { data: companies, error: null });
  return { from: () => q, rpc: async (fn: string, a: Record<string, string>) => (fn === "file_private_library_get" ? (over(a.p_company!, a.p_group!) as never) : ((o.mode ?? { data: false, error: null }) as never)) } as never;
}
const all = (co: string, g: string) => ({ data: [lib(`${co}-${g}`)], error: null });
const yes = async () => true;

describe("D1 setup matrix (read only): three authoritative companies by three groups", () => {
  it("nine separate destinations that the app can also open is ready; the mapping alone is not", async () => {
    const mapped = await setupMatrix(admin(all), { tenantId: "T" }, CO);
    expect(mapped.cells).toHaveLength(9); expect(mapped.configuredReady).toBe(true); expect(mapped.effective).toBe("not_checked");
    expect(mapped.readyToSwitch).toBe(false); expect(mapped.blockers).toEqual(["Access to each destination has not been checked yet (the mapping alone is not enough)"]);
    const probed = await setupMatrix(admin(all), { tenantId: "T" }, CO, yes);
    expect(probed).toMatchObject({ configuredReady: true, effective: "verified", readyToSwitch: true, blockers: [] });
  });
  it("a destination that is mapped but cannot be opened blocks, and is named; a throwing probe is a failure", async () => {
    const m = await setupMatrix(admin(all), { tenantId: "T" }, CO, async ({ companyId, group }) => !(companyId === "c2" && group === "commercial"));
    expect(m).toMatchObject({ configuredReady: true, effective: "failed", readyToSwitch: false }); expect(m.blockers).toEqual(["Fictional KSA: private commercial could not be opened by the app"]);
    const t = await setupMatrix(admin(all), { tenantId: "T" }, CO, async () => { throw new Error("x"); });
    expect(t.readyToSwitch).toBe(false);
  });
  it("the matrix size comes from the database, not from the caller: one or two supplied companies cannot make it smaller", async () => {
    for (const given of [[CO[0]!], [CO[0]!, CO[1]!]]) {
      const m = await setupMatrix(admin(all), { tenantId: "T" }, given, yes);
      expect(m.cells).toHaveLength(9); expect(m.readyToSwitch).toBe(false);
      expect(m.blockers.filter((b) => /was left out of the list/.test(b))).toHaveLength(3 - given.length);
    }
  });
  it("a duplicated or unknown supplied company blocks", async () => {
    const dup = await setupMatrix(admin(all), { tenantId: "T" }, [CO[0]!, CO[0]!, CO[1]!, CO[2]!], yes);
    expect(dup.readyToSwitch).toBe(false); expect(dup.blockers).toContain("A company was listed twice");
    const unk = await setupMatrix(admin(all), { tenantId: "T" }, [...CO, { id: "c9", name: "Retired" }], yes);
    expect(unk.readyToSwitch).toBe(false); expect(unk.blockers[0]).toMatch(/not an active company/);
  });
  it("other than exactly three active companies, or an unreadable list, blocks (a retired company is not counted)", async () => {
    const two = await setupMatrix(admin(all, { companies: CO.slice(0, 2).map((c) => ({ id: c.id, legal_name: c.name })) }), { tenantId: "T" }, CO, yes);
    expect(two.readyToSwitch).toBe(false); expect(two.blockers[0]).toBe("Exactly 3 active companies are expected, found 2");
    const four = await setupMatrix(admin(all, { companies: [...CO, { id: "c4", name: "Extra" }].map((c) => ({ id: c.id, legal_name: c.name })) }), { tenantId: "T" }, CO, yes);
    expect(four.blockers[0]).toBe("Exactly 3 active companies are expected, found 4");
    const dupRows = await setupMatrix(admin(all, { companies: [CO[0]!, CO[0]!, CO[1]!].map((c) => ({ id: c.id, legal_name: c.name })) }), { tenantId: "T" }, CO, yes);
    expect(dupRows.blockers[0]).toBe("A company appears twice in the list of companies");
    const bad = await setupMatrix(admin(all, { companies: "error" }), { tenantId: "T" }, CO, yes);
    expect(bad.readyToSwitch).toBe(false); expect(bad.blockers[0]).toBe("The list of companies could not be read");
  });
  it("an omitted, retired or never-set destination blocks and is named (a retired library is not returned, so it reads as missing)", async () => {
    const m = await setupMatrix(admin((co, g) => (co === "c2" && g === "hr" ? { data: [], error: null } : all(co, g))), { tenantId: "T" }, CO, yes);
    expect(m.readyToSwitch).toBe(false); expect(m.blockers).toEqual(["Fictional KSA: People & HR has no approved destination (never set, left out or retired)"]);
  });
  it("another tenant's library, a shared destination and an unreadable cell each block", async () => {
    const wrong = await setupMatrix(admin((co, g) => ({ data: [lib(`${co}-${g}`, co === "c1" && g === "shared" ? "OTHER" : "T")], error: null })), { tenantId: "T" }, CO, yes);
    expect(wrong.blockers).toEqual(["Fictional UAE: shared is approved for a different Microsoft tenant"]);
    const twin = await setupMatrix(admin((co, g) => ({ data: [lib(g === "hr" ? "same" : `${co}-${g}`)], error: null })), { tenantId: "T" }, CO, yes);
    expect(twin.readyToSwitch).toBe(false); expect(twin.blockers.length).toBe(2);
    const bad = await setupMatrix(admin((co, g) => (co === "c3" && g === "commercial" ? { data: null, error: { message: "x" } } : all(co, g))), { tenantId: "T" }, CO, yes);
    expect(bad.blockers).toEqual(["Fictional Poland: private commercial could not be read"]);
  });
  it("an unreadable storage setting blocks", async () => {
    const m = await setupMatrix(admin(all, { mode: { data: null, error: { message: "x" } } }), { tenantId: "T" }, CO, yes);
    expect(m.mode).toBe("unreadable"); expect(m.readyToSwitch).toBe(false);
  });
  it("the answer carries no site, library or item identifier", async () => {
    const m = await setupMatrix(admin(all), { tenantId: "T" }, CO, yes);
    expect(JSON.stringify(m)).not.toMatch(/s-c1|d-c1|r-c1/);
  });
});
