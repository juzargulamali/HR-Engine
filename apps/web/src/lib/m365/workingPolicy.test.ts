import { describe, expect, it } from "vitest";
import { POLICY_CHUNK, POLICY_ROW_CAP, projectFilePolicy, type PolicyReader } from "./workingPolicy";

// FC-3: the Project file policy reads the Protected copies of the submissions that used a file as a BOUNDED SET, not one version at a time. MOCK database: counts requests only (not hosted timings).
type Row = Record<string, unknown>;
function reader(o: { versions: Row[]; copies?: Row[]; failCopies?: boolean; capCopies?: boolean }) {
  const calls: { table: string; how: string; n?: number }[] = [];
  const mk = (table: string) => ({
    select: (_c: string) => {
      const eq = (col: string, _v: string) => {
        calls.push({ table, how: "eq" });
        const r = table === "proj_task_output_versions" && col === "file_id" ? { data: o.versions, error: null } : { data: [], error: null };
        return Object.assign(Promise.resolve(r), { is: () => Promise.resolve({ data: [], error: null }) });
      };
      const inn = (_col: string, vs: string[]) => {
        calls.push({ table, how: "in", n: vs.length });
        if (o.failCopies) return Promise.resolve({ data: null, error: { message: "x" } });
        if (o.capCopies) return Promise.resolve({ data: Array.from({ length: POLICY_ROW_CAP }, (_x, i) => ({ version_id: vs[i % vs.length], state: "verified" })), error: null });
        return Promise.resolve({ data: (o.copies ?? []).filter((c) => vs.includes(c.version_id as string)), error: null });
      };
      return { eq, in: inn } as never;
    },
  });
  return { adm: { from: mk } as unknown as PolicyReader, calls, copyCalls: () => calls.filter((c) => c.table === "proj_output_protected_copies") };
}
const versions = (n: number) => Array.from({ length: n }, (_x, i) => ({ id: `v${i}`, snapshot_file_id: null }));
const copies = (n: number, state = "verified") => Array.from({ length: n }, (_x, i) => ({ version_id: `v${i}`, state }));

describe("FC-3: project file policy: bounded Protected-copy lookups", () => {
  it.each([[0, 0], [1, 1], [10, 1], [30, 1], [50, 1], [51, 2], [120, 3]])("%i source submissions without a snapshot id: %i copy request(s), never one per submission, and the file is eligible only when every copy is verified", async (n, calls) => {
    const r = reader({ versions: versions(n), copies: copies(n) });
    expect(await projectFilePolicy(r.adm, "f")).toEqual({ use: "latest", why: "ordinary" }); expect(r.copyCalls().length).toBe(calls);
    expect(r.copyCalls().every((c) => (c.n ?? 0) <= POLICY_CHUNK)).toBe(true);
  });
  it("submissions that already hold a snapshot file need no copy lookup at all", async () => {
    const r = reader({ versions: [{ id: "a", snapshot_file_id: "s1" }, { id: "b", snapshot_file_id: "s2" }] });
    expect(await projectFilePolicy(r.adm, "f")).toEqual({ use: "latest", why: "ordinary" }); expect(r.copyCalls().length).toBe(0);
  });
  it.each([["a missing copy", () => copies(10).filter((c) => c.version_id !== "v4")], ["a withdrawn copy", () => copies(10).map((c) => (c.version_id === "v7" ? { ...c, state: "withdrawn" } : c))], ["a changed copy", () => copies(10).map((c) => (c.version_id === "v0" ? { ...c, state: "changed" } : c))], ["a duplicated copy", () => [...copies(10), { version_id: "v3", state: "verified" }]], ["an incomplete row", () => copies(10).map((c) => (c.version_id === "v2" ? { state: "verified" } : c))]])("%s among valid ones keeps the source formal (recorded revision)", async (_n, mk) => {
    const r = reader({ versions: versions(10), copies: mk() as Row[] }); expect(await projectFilePolicy(r.adm, "f")).toEqual({ use: "recorded", why: "formal" });
  });
  it("a missing or withdrawn copy in a LATER chunk is still found", async () => {
    const r = reader({ versions: versions(120), copies: copies(120).filter((c) => c.version_id !== "v110") }); expect(await projectFilePolicy(r.adm, "f")).toEqual({ use: "recorded", why: "formal" });
  });
  it("an unreadable lookup, or a result that reaches the row cap (possibly cut short), is unknown and strict, never latest", async () => {
    expect(await projectFilePolicy(reader({ versions: versions(3), failCopies: true }).adm, "f")).toEqual({ use: "recorded", why: "unknown" });
    expect(await projectFilePolicy(reader({ versions: versions(3), capCopies: true }).adm, "f")).toEqual({ use: "recorded", why: "unknown" });
    expect(await projectFilePolicy(reader({ versions: versions(POLICY_ROW_CAP), copies: copies(POLICY_ROW_CAP) }).adm, "f")).toEqual({ use: "recorded", why: "unknown" });   // the submissions list itself may be truncated
  });
});
