import { describe, expect, it } from "vitest";
import { createGraphSharePort, issueShare, retryRevocations, SHARE_MESSAGES, withdrawShare, type Inspected, type ShareDb, type SharePort } from "./external-share";
import { CloudError, type CloudFilePort } from "./types";

// Fictional recipients and ids only. The provider and the database are in-memory doubles: nothing here reaches a real service.
const EXP = new Date(Date.now() + 7 * 86400_000).toISOString();
function fakeDb(over: Partial<Record<string, (a: Record<string, unknown>) => { data?: unknown; error?: { message: string } | null }>> = {}) {
  const calls: { fn: string; a: Record<string, unknown> }[] = [];
  const db: ShareDb = { rpc: async (fn, a) => { calls.push({ fn, a }); const r = over[fn]?.(a); if (r) return { data: r.data ?? null, error: r.error ?? null }; if (fn === "proj_file_share_begin") return { data: { share_id: "s1", repeat: false, status: "pending", expires_at: EXP, provider_ref: null }, error: null }; if (fn === "proj_file_share_confirm") return { data: { outcome: a.p_recipient_bound && a.p_expiry_enforced && a.p_revocable ? "active" : "failed" }, error: null }; if (fn === "proj_file_share_withdraw") return { data: { provider_ref: "i|p", revoke_pending: true }, error: null }; return { data: null, error: null }; } };
  return { db, calls };
}
const files = (fail = false): CloudFilePort => ({ startCopy: async () => ({ monitor: "m" }), getCopyStatus: async () => (fail ? { state: "failed" } : { state: "completed", resultItemId: "copy1" }) } as unknown as CloudFilePort);
const port = (o: Partial<Inspected> = {}, rec: string[] = []): SharePort => ({
  link: async (item, a) => { rec.push(`link:${item}:${a.recipient}`); return { ref: "copy1|perm1", address: "https://example.invalid/x" }; },
  inspect: async () => ({ exists: true, recipients: ["ada@example.test"], expiresAt: EXP, roles: ["read"], anonymous: false, organisationWide: false, ...o }),
  revoke: async (r) => { rec.push(`revoke:${r}`); },
});
const A = { fileId: "f1", recipient: "Ada@Example.test", key: "k1", itemId: "it1", revisionId: "r1", safeName: "plan.pdf" };

describe("D7 external share: success only when the provider proves the binding", () => {
  it("issues on a frozen copy, returns the address once, and confirms all three proofs", async () => {
    const { db, calls } = fakeDb(); const rec: string[] = [];
    const r = await issueShare({ db, files: files(), share: port({}, rec), actor: "u1", shareFolderId: "sf" }, A);
    expect(r).toMatchObject({ ok: true, shareId: "s1", repeat: false, address: "https://example.invalid/x" });
    expect(rec[0]).toBe("link:copy1:ada@example.test");                         // the COPY, recipient lower-cased, never the live item
    expect(calls.find((c) => c.fn === "proj_file_share_confirm")!.a).toMatchObject({ p_recipient_bound: true, p_expiry_enforced: true, p_revocable: true });
  });
  it.each([
    ["anyone-with-link", { anonymous: true }], ["whole organisation", { organisationWide: true }], ["a second person", { recipients: ["ada@example.test", "bo@example.test"] }],
    ["edit rights", { roles: ["write"] }], ["no expiry", { expiresAt: null }], ["expiry later than approved", { expiresAt: new Date(Date.now() + 40 * 86400_000).toISOString() }], ["another person", { recipients: ["bo@example.test"] }],
  ])("refuses and revokes when the provider shows %s", async (_n, seen) => {
    const { db } = fakeDb(); const rec: string[] = [];
    const r = await issueShare({ db, files: files(), share: port(seen as Partial<Inspected>, rec), actor: "u1", shareFolderId: "sf" }, A);
    expect(r).toEqual({ ok: false, message: SHARE_MESSAGES.notEnforced });
    expect(rec).toContain("revoke:copy1|perm1");
  });
  it("a repeat of the same key never returns the address twice", async () => {
    const { db } = fakeDb({ proj_file_share_begin: () => ({ data: { share_id: "s1", repeat: true, status: "active", expires_at: EXP, provider_ref: "copy1|perm1" } }) });
    const rec: string[] = [];
    expect(await issueShare({ db, files: files(), share: port({}, rec), actor: "u1", shareFolderId: "sf" }, A)).toMatchObject({ ok: true, repeat: true, address: null });
    expect(rec).toEqual([]);
  });
  it("stops at the database with a plain message when sharing is off or the person may not share", async () => {
    const off = fakeDb({ proj_file_share_begin: () => ({ error: { message: "External sharing is not switched on for this company." } }) });
    expect(await issueShare({ db: off.db, files: files(), share: port(), actor: "u1", shareFolderId: "sf" }, A)).toEqual({ ok: false, message: SHARE_MESSAGES.off });
    const no = fakeDb({ proj_file_share_begin: () => ({ error: { message: "Only the Project Manager or a Sales employee they allowed" } }) });
    expect(await issueShare({ db: no.db, files: files(), share: port(), actor: "u1", shareFolderId: "sf" }, A)).toEqual({ ok: false, message: SHARE_MESSAGES.notAllowed });
  });
  it("a failed copy creates no link; a lost answer after the link is recorded for revocation, not lost", async () => {
    const a = fakeDb(); const rec: string[] = [];
    expect(await issueShare({ db: a.db, files: files(true), share: port({}, rec), actor: "u1", shareFolderId: "sf" }, A)).toEqual({ ok: false, message: SHARE_MESSAGES.unavailable });
    expect(rec).toEqual([]); expect(a.calls.some((c) => c.fn === "proj_file_share_fail")).toBe(true);
    const b = fakeDb();
    const lost: SharePort = { link: async () => ({ ref: "copy1|perm1", address: "u" }), inspect: async () => { throw new CloudError("timeout", "x"); }, revoke: async () => {} };
    const r = await issueShare({ db: b.db, files: files(), share: lost, actor: "u1", shareFolderId: "sf" }, A);
    expect(r.ok).toBe(false);
    expect(b.calls.find((c) => c.fn === "proj_file_share_confirm")!.a).toMatchObject({ p_provider_ref: "copy1|perm1", p_recipient_bound: false });      // the reference is kept so it can be revoked
  });
  it("withdraw ends it in the OS at once and revokes at the provider; a failed revoke is kept on the retry list", async () => {
    const { db } = fakeDb(); const rec: string[] = [];
    expect(await withdrawShare({ db, share: port({}, rec), actor: "u1" }, "s1")).toEqual({ ok: true, revoked: true });
    expect(rec).toEqual(["revoke:i|p"]);
    const bad: SharePort = { ...port(), revoke: async () => { throw new CloudError("unavailable", "x"); } };
    expect(await withdrawShare({ db, share: bad, actor: "u1" }, "s1")).toEqual({ ok: true, revoked: false });
    const list = fakeDb({ proj_file_shares_to_revoke: () => ({ data: [{ share_id: "s1", provider_ref: "i|p" }, { share_id: "s2", provider_ref: "j|q" }] }) });
    const partial: SharePort = { ...port(), revoke: async (r) => { if (r === "j|q") throw new CloudError("throttled", "x"); } };
    expect(await retryRevocations({ db: list.db, share: partial, actor: "u1" })).toEqual({ done: 1, left: 1 });
  });
});

describe("Graph share port (mocked transport)", () => {
  it("creates a people-scoped view link with an expiry, grants the recipient, and reads the permission back", async () => {
    const seen: { m: string; u: string; b?: unknown }[] = [];
    const fetchImpl = (async (u: string, i: RequestInit) => { seen.push({ m: i.method!, u, b: i.body ? JSON.parse(String(i.body)) : undefined });
      if (u.endsWith("/createLink")) return new Response(JSON.stringify({ id: "perm1", link: { webUrl: "https://contoso.sharepoint.com/x" } }), { status: 200 });
      if (u.endsWith("/grant")) return new Response("{}", { status: 200 });
      return new Response(JSON.stringify({ id: "perm1", roles: ["read"], expirationDateTime: EXP, link: { scope: "users" }, grantedToIdentitiesV2: [{ user: { email: "ada@example.test" } }] }), { status: 200 }); }) as unknown as typeof fetch;
    const p = createGraphSharePort({ driveId: "d1", getToken: async () => "t", fetchImpl });
    const made = await p.link("it1", { recipient: "ada@example.test", expiresAt: EXP });
    expect(seen[0]!.b).toMatchObject({ type: "view", scope: "users", expirationDateTime: EXP });
    expect(seen[1]!.b).toMatchObject({ roles: ["read"], recipients: [{ email: "ada@example.test" }] });
    expect(await p.inspect(made.ref)).toMatchObject({ exists: true, recipients: ["ada@example.test"], roles: ["read"], anonymous: false });
  });
  it("revoking something already gone succeeds; throttling and refusal are typed, not thrown as text", async () => {
    const mk = (s: number) => createGraphSharePort({ driveId: "d1", getToken: async () => "t", fetchImpl: (async () => new Response("{}", { status: s })) as unknown as typeof fetch });
    await expect(mk(404).revoke("a|b")).resolves.toBeUndefined();
    await expect(mk(429).revoke("a|b")).rejects.toMatchObject({ kind: "throttled" });
    await expect(mk(403).revoke("a|b")).rejects.toMatchObject({ kind: "forbidden" });
  });
});
