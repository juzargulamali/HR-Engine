import { describe, expect, it, vi } from "vitest";

// orphans.ts: the sweep of abandoned uploaded bytes in the OLD Supabase bucket. In Microsoft-only mode (row 102) it must make no Storage call at all and leave every record pending; an unreadable
// mode is never read as legacy. Legacy behaviour (ownership check, remove, confirm) is kept. Fictional data only.
vi.mock("server-only", () => ({}));
import { sweepOrphanObjects } from "./orphans";

type Mode = "legacy" | "microsoft_only" | "unreadable" | "throws";
function client(mode: Mode, opts: { pending?: { storage_path: string }[]; ownedBy?: Record<string, boolean | "error">; removeFails?: string[]; doneFails?: boolean } = {}) {
  const log: string[] = [];
  const pending = opts.pending ?? [{ storage_path: "co/opp/a.pdf" }, { storage_path: "co/opp/b.pdf" }];
  const rpc = async (name: string, args?: Record<string, unknown>) => {
    log.push(`rpc:${name}`);
    if (name === "file_storage_microsoft_only") { if (mode === "throws") throw new Error("down"); return mode === "unreadable" ? { data: null, error: { message: "down" } } : { data: mode === "microsoft_only", error: null }; }
    if (name === "crm_file_orphan_pending") return { data: pending, error: null };
    if (name === "crm_file_orphan_check") { const v = opts.ownedBy?.[String(args?.p_path)] ?? true; return v === "error" ? { data: null, error: { message: "x" } } : { data: v, error: null }; }
    if (name === "crm_file_orphan_removed") return opts.doneFails ? { data: null, error: { message: "x" } } : { data: null, error: null };
    return { data: null, error: { message: `unexpected ${name}` } };
  };
  // any use of Storage is recorded, and in a non-legacy mode it is a test failure on its own
  const storage = { from: (bucket: string) => ({ remove: async (paths: string[]) => { log.push(`storage:${bucket}.remove:${paths.join(",")}`); return { error: opts.removeFails?.some((p) => paths.includes(p)) ? { message: "x" } : null }; } }) };
  return { adm: { rpc, storage } as never, log };
}
const storageCalls = (log: string[]) => log.filter((l) => l.startsWith("storage:"));

describe("sweepOrphanObjects", () => {
  it("MICROSOFT-ONLY: removes nothing, makes no Supabase Storage call, does not even read the pending list, and reports 0", async () => {
    const c = client("microsoft_only");
    expect(await sweepOrphanObjects(c.adm, "u1", "opp")).toBe(0);
    expect(storageCalls(c.log)).toEqual([]);
    expect(c.log).toEqual(["rpc:file_storage_microsoft_only"]);          // nothing else was asked: the records stay pending for after the migration
  });
  it("an UNREADABLE mode (error, throw) is never read as legacy: no Storage call, no removal", async () => {
    for (const m of ["unreadable", "throws"] as const) {
      const c = client(m); expect(await sweepOrphanObjects(c.adm, null, "opp")).toBe(0);
      expect(storageCalls(c.log)).toEqual([]); expect(c.log).not.toContain("rpc:crm_file_orphan_pending");
    }
  });
  it("LEGACY: removes only objects the ownership check confirms, and counts only the ones whose removal was recorded", async () => {
    const c = client("legacy", { ownedBy: { "co/opp/b.pdf": false } });
    expect(await sweepOrphanObjects(c.adm, "u1", "opp")).toBe(1);
    expect(storageCalls(c.log)).toEqual(["storage:crm-files.remove:co/opp/a.pdf"]);     // b.pdf is registered or uncertain: never touched
  });
  it("LEGACY: a failed ownership check, failed removal or failed confirmation leaves the record pending (counted 0 for it) and never throws", async () => {
    expect(await sweepOrphanObjects(client("legacy", { ownedBy: { "co/opp/a.pdf": "error", "co/opp/b.pdf": "error" } }).adm, null, "opp")).toBe(0);
    const rm = client("legacy", { removeFails: ["co/opp/a.pdf", "co/opp/b.pdf"] }); expect(await sweepOrphanObjects(rm.adm, null, "opp")).toBe(0); expect(rm.log.some((l) => l.includes("orphan_removed"))).toBe(false);
    expect(await sweepOrphanObjects(client("legacy", { doneFails: true }).adm, null, "opp")).toBe(0);
  });
  it("the mode is checked on every sweep, so turning the switch on stops a sweep that was working a moment before", async () => {
    let mode: Mode = "legacy"; const inner = () => client(mode);
    const first = inner(); expect(await sweepOrphanObjects(first.adm, null, "opp")).toBe(2);
    mode = "microsoft_only"; const second = inner(); expect(await sweepOrphanObjects(second.adm, null, "opp")).toBe(0); expect(storageCalls(second.log)).toEqual([]);
  });
});
