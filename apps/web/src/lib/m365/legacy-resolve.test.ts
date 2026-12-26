import { describe, expect, it } from "vitest";
import { legacyDestination, legacyReadVerdict, resolveStored } from "./legacy-resolve";
import { resolveApprovedLibrary } from "./approved-library";
import { FakeDrive } from "./fake";
import type { PrivateDeps, RefRow } from "./private-store";

// The resolver's decision table and the single approved-library function (fictional ids; no network).
const ref = (over: Partial<RefRow> = {}) => ({ id: "r1", company_id: "c", family: "hr_letter", record_id: "rec", slot: "file", state: "confirmed", ...over }) as unknown as RefRow;
const deps = (o: { mode?: "legacy" | "microsoft_only" | "unreadable"; reads?: "allowed" | "blocked" | "unreadable" | "throw" | "absent"; current?: RefRow | null | "throw"; source?: RefRow | null | "throw" | "absent" }): PrivateDeps => ({
  mode: async () => o.mode ?? "microsoft_only",
  ...(o.reads === "absent" ? {} : { legacyReads: async () => { if (o.reads === "throw") throw new Error("x"); return (o.reads ?? "allowed") as "allowed" | "blocked" | "unreadable"; } }),
  refs: { current: async () => { if (o.current === "throw") throw new Error("x"); return o.current ?? null; }, ...(o.source === "absent" ? {} : { bySource: async () => { if (o.source === "throw") throw new Error("x"); return (o.source as RefRow | null) ?? null; } }) },
}) as unknown as PrivateDeps;
const cand = [{ family: "hr_letter" as const, record: "rec" }];

describe("resolveStored decision table", () => {
  it("a reference by the id in the key wins; by the migration mapping when the key has no id", async () => {
    expect((await resolveStored(deps({ current: ref() }), "letters", "p", cand)).kind).toBe("ms");
    const viaSource = await resolveStored(deps({ source: ref({ record_id: "other" }) }), "letters", "c/e/letters/1766-template.pdf", []);
    expect(viaSource.kind === "ms" && viaSource.recordId).toBe("other");
  });
  it("no reference: allowed -> none, blocked -> blocked, unreadable/throwing -> unreadable; mode off -> none whatever the switch; mode unreadable -> unreadable", async () => {
    expect((await resolveStored(deps({ reads: "allowed" }), "b", "p", cand)).kind).toBe("none");
    expect((await resolveStored(deps({ reads: "blocked" }), "b", "p", cand)).kind).toBe("blocked");
    expect((await resolveStored(deps({ reads: "unreadable" }), "b", "p", cand)).kind).toBe("unreadable");
    expect((await resolveStored(deps({ reads: "throw" }), "b", "p", cand)).kind).toBe("unreadable");
    expect((await resolveStored(deps({ mode: "legacy", reads: "blocked" }), "b", "p", cand)).kind).toBe("none");
    expect((await resolveStored(deps({ mode: "unreadable" }), "b", "p", cand)).kind).toBe("unreadable");
    expect((await legacyReadVerdict(deps({ reads: "absent" }))).kind).toBe("none");
  });
  it("a failing lookup (reference or mapping) is unreadable, never none", async () => {
    expect((await resolveStored(deps({ current: "throw" }), "b", "p", cand)).kind).toBe("unreadable");
    expect((await resolveStored(deps({ source: "throw" }), "b", "p", cand)).kind).toBe("unreadable");
  });
  it("the destination written for a migrated file matches what the app checks on open", () => {
    expect(legacyDestination("letters", "c/e/letters/1766-template.pdf")).toBe("c/e/letters");
    expect(legacyDestination("receipts", "c/e/9-r.pdf")).toBe("c/e");
    expect(legacyDestination("crm-files", "c/opp/x.pdf")).toBe("opportunity:opp");
    expect(legacyDestination("proj-files", "c/proj/x.pdf")).toBe("project:proj");
    expect(legacyDestination("company-logos", "c/logo.png")).toBe("company:c");
    expect(legacyDestination("quotation-assets", "p/logo.png")).toBe("quotation-asset:p/logo.png");   // a null destination can never grant access: a pinned picture is bound to its old path
  });
});

describe("resolveApprovedLibrary: the ONE function the app and the migration both use", () => {
  const row = { tenant_ref: "t", site_ref: "s", drive_ref: "d1", root_item_id: "root1" };
  const admin = (r: unknown, err = false) => ({ rpc: async (_f: string, a: Record<string, unknown>) => (err ? { data: null, error: { message: "x" } } : { data: r === null ? [] : [{ ...(r as object), asked: a }], error: null }) }) as never;
  const port = () => ({ port: new FakeDrive("d1", "root1") });
  it("returns the approved row for THIS company; a missing row, another tenant, an outage or a bad id is refused before any port exists", async () => {
    const ok = await resolveApprovedLibrary(admin(row), { tenantId: "t" }, "hr", "11111111-1111-4111-8111-111111111111", port); expect(ok.ok).toBe(true);
    let made = 0; const counting = () => { made++; return port(); };
    expect((await resolveApprovedLibrary(admin(null), { tenantId: "t" }, "hr", "11111111-1111-4111-8111-111111111111", counting)).ok).toBe(false);
    expect((await resolveApprovedLibrary(admin(row), { tenantId: "OTHER" }, "hr", "11111111-1111-4111-8111-111111111111", counting)).ok).toBe(false);
    expect((await resolveApprovedLibrary(admin(row, true), { tenantId: "t" }, "hr", "11111111-1111-4111-8111-111111111111", counting)).ok).toBe(false);
    expect((await resolveApprovedLibrary(admin(row), { tenantId: "t" }, "hr", "not-an-id", counting)).ok).toBe(false);
    expect(made).toBe(0);
  });
});
