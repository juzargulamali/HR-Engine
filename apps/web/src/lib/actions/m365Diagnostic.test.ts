import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { FakeDrive } from "@/lib/m365/fake";
import { DIAG_ENQUIRY_TITLE_PREFIX } from "@/lib/m365/diagnostic-payload";

// SIMULATED: stubbed database and FakeDrive. Proves the diagnostic is OFF whenever any single gate is missing and that a refusal contacts nothing.
const state = vi.hoisted(() => ({ runtime: null as unknown, client: null as unknown }));
vi.mock("@/lib/m365/context", () => ({
  db: async () => state.client, adminClient: () => null,
  scopeOf: async (_c: unknown, kind: string, id: string) => (state.client as { noScope?: boolean }).noScope ? null : { kind, id, companyId: "co", ref: "X", segments: ["Sales", "2027", "X"] },
  runtimeFor: async () => state.runtime,
}));
import { diagnosticCheckCopy, diagnosticCleanupGuidance, diagnosticCopy, diagnosticDownloadAddress, diagnosticPermissions, diagnosticReadRevision, diagnosticStartDuplicate, diagnosticStartUpload, diagnosticVerifyDuplicate, diagnosticVerifyUpload, getDiagnosticAvailable } from "./m365Diagnostic";

const OPP = "00000000-0000-4000-8000-000000000011", ME = "u-1";
type O = { title?: string; owner?: string; founder?: boolean | "error"; enabled?: boolean; authority?: string | null; diagnostic?: boolean; off?: boolean; noWs?: boolean; noScope?: boolean };
async function world(o: O = {}) {
  const drive = new FakeDrive(); let p = drive.rootId; for (const s of ["Sales", "2027", "X"]) p = (await drive.ensureFolder(p, s)).id;
  drive.requests.length = 0;
  const ws = { id: "ws", driveRef: drive.driveId, rootItemId: p, pathKey: "Sales/2027/X" };
  const store = { isEnabled: async () => o.enabled ?? true, authority: async () => (o.authority === undefined ? "provision" : o.authority), getWorkspace: async () => (o.noWs ? null : ws) };
  state.runtime = o.off ? { off: true, reason: "off" } : { deps: { enabled: true, port: drive, store, rootFolderId: drive.rootId, driveId: drive.driveId, protectedRootId: drive.protectedRootId, protectedOwnerIds: ["o"], appId: "a", pollIntervalMs: 0 }, label: "t", test: false, maxBytes: 1, rootFolderId: drive.rootId, diagnostic: o.diagnostic ?? true };
  state.client = { noScope: o.noScope, auth: { getUser: async () => ({ data: { user: { id: ME } } }) },
    from: () => ({ select: () => ({ eq: () => ({ maybeSingle: async () => ({ data: { title: o.title ?? `${DIAG_ENQUIRY_TITLE_PREFIX} test`, owner_id: o.owner ?? ME }, error: null }) }) }) }),
    rpc: async (fn: string) => (fn === "crm_is_founder" ? (o.founder === "error" ? { data: null, error: { message: "x" } } : { data: o.founder ?? true, error: null }) : { data: null, error: { message: "unexpected" } }) };
  return drive;
}
const ENV = { VERCEL_ENV: "production", M365_DIAGNOSTIC: "1" };
beforeEach(() => { for (const [k, v] of Object.entries(ENV)) vi.stubEnv(k, v); });
afterEach(() => vi.unstubAllEnvs());

describe("diagnostic gate", () => {
  it("is available only when every gate is met, and then starts a session", async () => {
    const d = await world(); expect(await getDiagnosticAvailable(OPP)).toBe(true);
    const r = await diagnosticStartUpload(OPP); expect(r.ok && r.report.pass).toBe(true); expect(d.activeUploadSessions).toBe(1);
  });
  const cases: [string, () => Promise<unknown>][] = [
    ["env switch missing", async () => { vi.stubEnv("M365_DIAGNOSTIC", ""); return world(); }],
    ["not Production", async () => { vi.stubEnv("VERCEL_ENV", "preview"); return world(); }],
    ["runtime says diagnostic off", () => world({ diagnostic: false })],
    ["integration off", () => world({ off: true })],
    ["not founder", () => world({ founder: false })],
    ["founder check failed", () => world({ founder: "error" })],
    ["wrong title", () => world({ title: "Real enquiry" })],
    ["prefix only in the middle", () => world({ title: `x ${DIAG_ENQUIRY_TITLE_PREFIX}` })],
    ["not the owner", () => world({ owner: "someone-else" })],
    ["not enrolled / pilot off", () => world({ enabled: false })],
    ["only read authority", () => world({ authority: "read" })],
    ["no authority", () => world({ authority: null })],
    ["no working folder", () => world({ noWs: true })],
    ["enquiry not visible", () => world({ noScope: true })],
  ];
  for (const [name, setup] of cases) {
    it(`OFF and no Microsoft contact: ${name}`, async () => {
      const d = (await setup()) as FakeDrive;
      expect(await getDiagnosticAvailable(OPP)).toBe(false);
      const calls = await Promise.all([diagnosticStartUpload(OPP), diagnosticVerifyUpload(OPP), diagnosticStartDuplicate(OPP), diagnosticVerifyDuplicate(OPP, true), diagnosticCopy(OPP), diagnosticCheckCopy(OPP), diagnosticReadRevision(OPP), diagnosticDownloadAddress(OPP, "copy"), diagnosticPermissions(OPP), diagnosticCleanupGuidance(OPP)]);
      for (const c of calls) expect(c.ok).toBe(false);
      if (d) { expect(d.requests.filter((r) => r !== "getItem")).toEqual([]); expect(d.activeUploadSessions).toBe(0); }
    });
  }
  it("refuses a malformed id without any lookup", async () => { await world(); expect(await getDiagnosticAvailable("not-a-uuid")).toBe(false); });
  it("cleanup guidance names only the two disposable test files, never tells anyone to empty a recycle bin, and deletes nothing", async () => {
    await world(); const r = await diagnosticCleanupGuidance(OPP); const t = r.ok ? r.lines.join(" ") : "";
    expect(t).toContain("diagnostic-seed.bin"); expect(t).toContain("diagnostic-seed-copy.bin"); expect(t).not.toMatch(/recycle/i); expect(t).toMatch(/Do not delete anything else/);
  });
  it("cleanup guidance names the folders and deletes nothing", async () => {
    const d = await world(); const r = await diagnosticCleanupGuidance(OPP);
    expect(r.ok && r.lines.join(" ")).toMatch(/_diagnostic/); expect(d.requests.filter((x) => /delete/i.test(x))).toEqual([]);
  });
  it("the report never carries the upload address", async () => {
    await world(); const r = await diagnosticStartUpload(OPP);
    if (r.ok && r.session) expect(JSON.stringify(r.report)).not.toContain(r.session.address);
  });
});
