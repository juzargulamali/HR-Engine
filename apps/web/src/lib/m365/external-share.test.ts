import { describe, expect, it } from "vitest";
import { createGraphSharePort, issueShare, retryRevocations, SHARE_MESSAGES, withdrawShare, type Inspected, type ShareDb, type SharePort } from "./external-share";
import { CloudError, type CloudFilePort } from "./types";
import { SimulatedShares } from "./share-simulator";

// Fictional recipients and ids only. The provider and the database are in-memory doubles: nothing here reaches a real service.
const EXP = new Date(Date.now() + 7 * 86400_000).toISOString();
function fakeDb(over: Partial<Record<string, (a: Record<string, unknown>) => { data?: unknown; error?: { message: string } | null }>> = {}) {
  const calls: { fn: string; a: Record<string, unknown> }[] = [];
  const db: ShareDb = { rpc: async (fn, a) => { calls.push({ fn, a }); const r = over[fn]?.(a); if (r) return { data: r.data ?? null, error: r.error ?? null }; if (fn === "proj_file_share_begin") return { data: { share_id: "s1", repeat: false, status: "pending", expires_at: EXP, provider_ref: null }, error: null }; if (fn === "proj_file_share_confirm") return { data: { outcome: a.p_recipient_bound && a.p_expiry_enforced && a.p_revocable ? "active" : "failed" }, error: null }; if (fn === "proj_file_share_withdraw") return { data: { provider_ref: "i|p", revoke_pending: true }, error: null }; return { data: null, error: null }; } };
  return { db, calls };
}
const files = (fail = false): CloudFilePort => ({ startCopy: async () => ({ monitor: "m" }), getCopyStatus: async () => (fail ? { state: "failed" } : { state: "completed", resultItemId: "copy1" }) } as unknown as CloudFilePort);
const port = (o: Partial<Inspected> = {}, rec: string[] = []): SharePort => ({
  createLink: async (item) => { rec.push(`link:${item}`); return { ref: "copy1|perm1", address: "https://example.invalid/x" }; },
  grant: async (_r, who) => { rec.push(`grant:${who}`); },
  list: async () => ["copy1|perm1"],
  inspect: async () => ({ exists: true, recipients: rec.some((x) => x.startsWith("grant:")) ? ["ada@example.test"] : [], expiresAt: EXP, roles: ["read"], anonymous: false, organisationWide: false, ...o }),
  revoke: async (r) => { rec.push(`revoke:${r}`); },
});
const A = { fileId: "f1", recipient: "Ada@Example.test", key: "k1", itemId: "it1", revisionId: "r1", safeName: "plan.pdf" };

describe("D7 external share: success only when the provider proves the binding", () => {
  it("issues on a frozen copy, returns the address once, and confirms all three proofs", async () => {
    const { db, calls } = fakeDb(); const rec: string[] = [];
    const r = await issueShare({ db, files: files(), share: port({}, rec), actor: "u1", shareFolderId: "sf" }, A);
    expect(r).toMatchObject({ ok: true, shareId: "s1", repeat: false, address: "https://example.invalid/x" });
    expect(rec).toEqual(["link:copy1", "grant:ada@example.test"]);                 // the COPY, recipient lower-cased, never the live item; the invitation only after the link exists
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
  it("an equivalent share that is already active is reused: no provider call, no second invitation, no address, the recorded end date", async () => {
    const { db, calls } = fakeDb({ proj_file_share_begin: () => ({ data: { share_id: "s-old", repeat: true, reused: true, status: "active", expires_at: EXP, provider_ref: "copy1|perm1" } }) });
    const rec: string[] = [];
    expect(await issueShare({ db, files: files(), share: port({}, rec), actor: "u1", shareFolderId: "sf" }, { ...A, key: "k-new-after-reload" }))
      .toEqual({ ok: true, shareId: "s-old", expiresAt: EXP, address: null, repeat: true, reused: true });
    expect(rec).toEqual([]);                                                                        // nothing asked of the provider: no copy, link, invitation or revoke
    expect(calls.map((c) => c.fn)).toEqual(["proj_file_share_begin"]);                              // and nothing recorded as new
  });
  it("ending one of several links reports the others that still work, and never hides an unfinished removal", async () => {
    const { db } = fakeDb({ proj_file_share_withdraw: () => ({ data: { outcome: "withdrawn", provider_ref: "i|p", revoke_pending: true, others_active: 2, others_end: EXP } }) });
    expect(await withdrawShare({ db, share: port(), actor: "u1" }, "s1")).toEqual({ ok: true, revoked: true, othersActive: 2, othersEnd: EXP });
    const bad: SharePort = { ...port(), revoke: async () => { throw new CloudError("unavailable", "x"); } };
    expect(await withdrawShare({ db, share: bad, actor: "u1" }, "s1")).toEqual({ ok: true, revoked: false, othersActive: 2, othersEnd: EXP });
  });
  it("stops at the database with a plain message when sharing is off or the person may not share", async () => {
    const off = fakeDb({ proj_file_share_begin: () => ({ error: { message: "External sharing is not switched on for this company." } }) });
    expect(await issueShare({ db: off.db, files: files(), share: port(), actor: "u1", shareFolderId: "sf" }, A)).toEqual({ ok: false, message: SHARE_MESSAGES.off });
    const no = fakeDb({ proj_file_share_begin: () => ({ error: { message: "Only the Project Manager or a Sales employee they allowed" } }) });
    expect(await issueShare({ db: no.db, files: files(), share: port(), actor: "u1", shareFolderId: "sf" }, A)).toEqual({ ok: false, message: SHARE_MESSAGES.notAllowed });
  });
  it("a failed copy creates no link", async () => {
    const a = fakeDb(); const rec: string[] = [];
    expect(await issueShare({ db: a.db, files: files(true), share: port({}, rec), actor: "u1", shareFolderId: "sf" }, A)).toEqual({ ok: false, message: SHARE_MESSAGES.unavailable });
    expect(rec).toEqual([]); expect(a.calls.some((c) => c.fn === "proj_file_share_fail")).toBe(true);
  });
  it("withdraw ends it in the OS at once and revokes at the provider; a failed revoke is kept on the retry list", async () => {
    const { db } = fakeDb(); const rec: string[] = [];
    expect(await withdrawShare({ db, share: port({}, rec), actor: "u1" }, "s1")).toMatchObject({ ok: true, revoked: true, othersActive: 0 });
    expect(rec).toEqual(["revoke:i|p"]);
    const bad: SharePort = { ...port(), revoke: async () => { throw new CloudError("unavailable", "x"); } };
    expect(await withdrawShare({ db, share: bad, actor: "u1" }, "s1")).toMatchObject({ ok: true, revoked: false });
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
    const made = await p.createLink("it1", { expiresAt: EXP }); await p.grant(made.ref, "ada@example.test");
    expect(seen[0]!.b).toMatchObject({ type: "view", scope: "users", expirationDateTime: EXP });      // nobody is named by this call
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

// ---- a stateful stand-in for the database rows, so a RETRY sees what the first attempt recorded ----
function rowDb() {
  const row = { id: "s1", status: "pending" as string, provider_ref: null as string | null, revoke_pending: false, key: "" };
  const calls: string[] = [];
  const db: ShareDb = { rpc: async (fn, a) => {
    calls.push(fn);
    if (fn === "proj_file_share_begin") { const repeat = row.key === a.p_key; if (!repeat) { row.status = "pending"; row.provider_ref = null; row.revoke_pending = false; } row.key = a.p_key as string; return { data: { share_id: row.id, repeat, status: row.status, expires_at: EXP, provider_ref: row.provider_ref }, error: null }; }
    if (fn === "proj_file_share_note_ref") { row.provider_ref = (a.p_ref as string | null); row.revoke_pending = a.p_ref !== null; return { data: null, error: null }; }
    if (fn === "proj_file_share_confirm") {
      const ok = a.p_recipient_bound && a.p_expiry_enforced && a.p_revocable && a.p_provider_ref;
      if (row.status === "pending") { row.status = ok ? "active" : "failed"; if (ok) row.revoke_pending = false; }
      return { data: { outcome: row.status }, error: null };
    }
    if (fn === "proj_file_share_fail") { row.status = "failed"; return { data: null, error: null }; }
    return { data: null, error: null };
  } };
  return { db, row, calls };
}

describe("D7 a lost answer is reconciled before any retry", () => {
  const deps = (sim: SimulatedShares, db: ShareDb) => ({ db, files: sim.files, share: sim.share, actor: "u1", shareFolderId: "sf" });
  it("reply lost to \"make a link\": the link found on our own copy is removed, nothing is left untracked, and a fresh key works", async () => {
    const sim = new SimulatedShares(); const { db, row } = rowDb();
    sim.loseNext = "createLink";
    const first = await issueShare(deps(sim, db), A);
    expect(first).toEqual({ ok: false, message: SHARE_MESSAGES.unavailable });
    expect(sim.active()).toHaveLength(0);                        // a lost answer to "make a link": the only link on our own copy was removed, so nothing is left untracked
    expect(row.status).toBe("failed");
    // a fresh key after that works normally
    const again = await issueShare(deps(sim, db), { ...A, key: "k2" });
    expect(again).toMatchObject({ ok: true }); expect(sim.invitations).toHaveLength(1);
  });
  it("reply lost between the link and the grant confirmation: the retry reads the link back and sends no second invitation", async () => {
    const sim = new SimulatedShares(); const { db, row } = rowDb();
    sim.loseNext = "grant";                                      // the invitation WAS sent, the answer was lost
    const first = await issueShare(deps(sim, db), A);
    expect(first).toMatchObject({ ok: false, unclear: true, message: SHARE_MESSAGES.unclear });
    expect(row).toMatchObject({ status: "pending", revoke_pending: true });
    expect(row.provider_ref).not.toBeNull();                     // tracked: it is on the revoke list if never finished
    expect(sim.invitations).toHaveLength(1);
    const retry = await issueShare(deps(sim, db), A);             // the SAME key
    expect(retry).toMatchObject({ ok: true, repeat: false });
    expect(sim.invitations).toHaveLength(1);                      // no duplicate invitation
    expect(sim.active()).toHaveLength(1); expect(row).toMatchObject({ status: "active", revoke_pending: false });
  });
  it("reply lost before the grant reached the provider: the retry sends the one invitation", async () => {
    const sim = new SimulatedShares(); const { db } = rowDb();
    sim.share.inspect = ((orig) => async (r: string) => { if (sim.loseNext === null && sim.invitations.length === 0 && !(sim as unknown as { __once?: boolean }).__once) { (sim as unknown as { __once?: boolean }).__once = true; throw new CloudError("timeout", "x"); } return orig(r); })(sim.share.inspect) as SharePort["inspect"];
    const first = await issueShare(deps(sim, db), A);
    expect(first).toMatchObject({ ok: false, unclear: true }); expect(sim.invitations).toHaveLength(0);
    expect(await issueShare(deps(sim, db), A)).toMatchObject({ ok: true }); expect(sim.invitations).toHaveLength(1);
  });
  it("a link that is gone at the provider is started again once; a link bound to someone else is revoked, never confirmed", async () => {
    const sim = new SimulatedShares(); const { db, row } = rowDb();
    sim.loseNext = "grant"; await issueShare(deps(sim, db), A);
    sim.links.clear();                                            // the link vanished at the provider
    expect(await issueShare(deps(sim, db), A)).toMatchObject({ ok: true }); expect(sim.active()).toHaveLength(1);
    const sim2 = new SimulatedShares(); const r2 = rowDb();
    sim2.loseNext = "grant"; await issueShare(deps(sim2, r2.db), A);
    for (const l of sim2.links.values()) l.recipients = ["someone.else@example.test"];
    expect(await issueShare(deps(sim2, r2.db), A)).toEqual({ ok: false, message: SHARE_MESSAGES.notEnforced });
    expect(sim2.active()).toHaveLength(0);                        // revoked
    void row;
  });
  it("if the provider cannot confirm enforcement, issuance is blocked and nothing stays active", async () => {
    const sim = new SimulatedShares(); const { db } = rowDb();
    const orig = sim.share.inspect; sim.share.inspect = async (r) => ({ ...(await orig(r)), expiresAt: null });
    expect(await issueShare(deps(sim, db), A)).toEqual({ ok: false, message: SHARE_MESSAGES.notEnforced });
    expect(sim.active()).toHaveLength(0);
  });
});
