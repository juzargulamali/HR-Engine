import { beforeEach, describe, expect, it, vi } from "vitest";
import { SimulatedShares } from "@/lib/m365/share-simulator";

// The real share actions, run against the local stand-in provider and an in-memory copy of the share rows. Fictional ids and addresses only.
const P = "11111111-1111-4111-8111-111111111111", F = "22222222-2222-4222-8222-222222222222", U = "33333333-3333-4333-8333-333333333333", S = "55555555-5555-4555-8555-555555555555";
const h = vi.hoisted(() => ({ allowed: true, provider: null as unknown, rows: { status: "pending", ref: null as string | null, key: "", revoke: false, withdrawn: false, who: "", others: 0 }, EXP: "" }));
vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));
vi.mock("@/lib/m365/share-runtime", () => ({ shareProviderFor: () => h.provider }));
vi.mock("@/lib/m365/context", () => {
  const file = { data: { id: "22222222-2222-4222-8222-222222222222", cloud_item_id: "it1", cloud_revision: "rev1", original_name: "Plan A.pdf" }, error: null };
  return {
    db: async () => ({
      rpc: async (fn: string) => (fn === "proj_file_share_allowed" ? { data: h.allowed, error: null } : { data: null, error: null }),
      auth: { getUser: async () => ({ data: { user: { id: "33333333-3333-4333-8333-333333333333" } } }) },
      from: () => { const q: Record<string, unknown> = {}; for (const k of ["select", "eq", "is"]) q[k] = () => q; q.maybeSingle = async () => file; return q; },
    }),
    adminClient: () => ({
      rpc: async (fn: string, a: Record<string, unknown>) => {
        const r = h.rows;
        if (fn === "proj_file_share_begin") { const who = String(a.p_recipient).trim().toLowerCase(); const repeat = r.key === a.p_key || (r.status === "active" && r.who === who); if (!repeat) { r.who = who; r.key = a.p_key as string; r.status = "pending"; r.ref = null; } return { data: { share_id: "55555555-5555-4555-8555-555555555555", repeat, status: r.status, expires_at: h.EXP, provider_ref: r.ref }, error: null }; }
        if (fn === "proj_file_share_note_ref") { r.ref = a.p_ref as string | null; r.revoke = a.p_ref !== null; return { data: null, error: null }; }
        if (fn === "proj_file_share_confirm") { const ok = a.p_recipient_bound && a.p_expiry_enforced && a.p_revocable && a.p_provider_ref; if (r.status === "pending") r.status = ok ? "active" : "failed"; return { data: { outcome: r.status }, error: null }; }
        if (fn === "proj_file_share_withdraw") { r.withdrawn = true; r.status = "withdrawn"; return { data: { provider_ref: r.ref, revoke_pending: r.ref !== null, others_active: r.others, others_end: r.others ? h.EXP : null }, error: null }; }
        if (fn === "proj_file_share_revoked") { r.revoke = false; return { data: null, error: null }; }
        return { data: null, error: null };
      },
    }),
    scopeOf: async () => null, runtimeFor: async () => null,
  };
});
import { shareProjectFile, withdrawFileShare } from "./projectFileGovernance";

let sim: SimulatedShares;
beforeEach(() => {
  sim = new SimulatedShares(); h.allowed = true; h.EXP = new Date(Date.now() + 7 * 86400_000).toISOString();
  h.rows = { status: "pending", ref: null, key: "", revoke: false, withdrawn: false, who: "", others: 0 };
  h.provider = { files: sim.files, share: sim.share, shareFolderId: "sf", simulated: true };
});

describe("shareProjectFile (real action, local stand-in provider)", () => {
  it("refuses a person the database does not allow, without touching the provider", async () => {
    h.allowed = false;
    expect(await shareProjectFile(P, F, "ada@example.test", "key-12345678")).toEqual({ error: expect.stringMatching(/not switched on/) });
    expect(sim.copies).toBe(0);
  });
  it("with no provider connected it says so plainly and shares nothing", async () => {
    h.provider = null;
    expect(await shareProjectFile(P, F, "ada@example.test", "key-12345678")).toEqual({ error: expect.stringMatching(/not connected to Microsoft 365/) });
    expect(sim.links.size).toBe(0);
  });
  it("shares one named recipient, read-only, on a copy, ending within 7 days, and shows the address once", async () => {
    const r = await shareProjectFile(P, F, "Ada@Example.test", "key-12345678");
    expect(r).toMatchObject({ error: null, unclear: false, address: expect.stringContaining("share.example.invalid") });
    expect(sim.copies).toBe(1); expect(sim.invitations).toEqual([expect.objectContaining({ recipient: "ada@example.test" })]);
    const [l] = [...sim.links.values()]; expect(l!.roles).toEqual(["read"]); expect(Date.parse(l!.expiresAt) - Date.now()).toBeLessThanOrEqual(7 * 86400_000 + 60_000);
    // pressing it again with the same attempt key is the same share and does not return the address a second time
    expect(await shareProjectFile(P, F, "ada@example.test", "key-12345678")).toMatchObject({ error: null, address: null });
    expect(sim.invitations).toHaveLength(1);
  });
  it("an equivalent request after a reload (a new key) reuses the active share: no second copy, link or invitation, no address, and the real end date is stated", async () => {
    await shareProjectFile(P, F, "ada@example.test", "key-12345678");
    const again = await shareProjectFile(P, F, "Ada@Example.test", "key-after-reload");
    expect(again).toMatchObject({ error: null, unclear: false, address: null, message: expect.stringMatching(/already view this version until \d{1,2} \w{3} \d{4}\. Nothing new was sent/) });
    expect(sim.copies).toBe(1); expect(sim.links.size).toBe(1); expect(sim.invitations).toHaveLength(1);
    const other = await shareProjectFile(P, F, "bo@example.test", "key-other-person");                       // another person is a separate share
    expect(other).toMatchObject({ error: null, address: expect.stringContaining("share.example.invalid") });
    expect(sim.invitations.map((i) => i.recipient)).toEqual(["ada@example.test", "bo@example.test"]);
  });
  it("a lost reply between the link and the confirmation is unclear; Try again finishes it with no second invitation and no second link", async () => {
    sim.loseNext = "grant";
    const first = await shareProjectFile(P, F, "ada@example.test", "key-abcdefgh");
    expect(first).toMatchObject({ error: null, unclear: true, address: null, message: expect.stringMatching(/could not confirm/) });
    expect(h.rows).toMatchObject({ status: "pending", revoke: true });            // tracked, so it is on the revoke list if never finished
    const again = await shareProjectFile(P, F, "ada@example.test", "key-abcdefgh");
    expect(again).toMatchObject({ error: null, unclear: false });
    expect(sim.invitations).toHaveLength(1); expect(sim.links.size).toBe(1); expect(h.rows.status).toBe("active");
  });
  it("if the provider cannot confirm that only the named person can open it, nothing is shared", async () => {
    const orig = sim.share.inspect; sim.share.inspect = async (r) => ({ ...(await orig(r)), organisationWide: true });
    expect(await shareProjectFile(P, F, "ada@example.test", "key-zzzzzzzz")).toEqual({ error: expect.stringMatching(/did not confirm/) });
    expect(sim.links.size).toBe(0); expect(h.rows.status).not.toBe("active");
  });
  it("checks the address and the attempt key before anything else", async () => {
    expect(await shareProjectFile(P, F, "nope", "key-12345678")).toEqual({ error: "Enter the recipient's e-mail address." });
    expect(await shareProjectFile(P, F, "ada@example.test", "k")).toEqual({ error: expect.stringMatching(/could not be identified/) });
  });
  it("ending one of several links to the same person says the others still work and until when", async () => {
    await shareProjectFile(P, F, "ada@example.test", "key-12345678"); h.rows.others = 1;
    const one = await withdrawFileShare(P, S);
    expect(one).toMatchObject({ error: null, message: expect.stringMatching(/This link no longer works\. The same person still has another link to this file, the latest until \d{1,2} \w{3} \d{4}\. End it too to stop all of their access\./) });
    expect((one as { message: string }).message).not.toMatch(/Sharing ended/);                                 // never worded as if all access ended
    h.rows.others = 0; h.rows.status = "active";
    expect(await withdrawFileShare(P, S)).toMatchObject({ error: null, message: "This link no longer works." });
  });
  it("withdrawal revokes the link at once; with no provider it still ends here and says the removal is waiting", async () => {
    await shareProjectFile(P, F, "ada@example.test", "key-12345678");
    expect(await withdrawFileShare(P, S)).toMatchObject({ error: null, message: expect.stringMatching(/no longer works/) });
    expect(sim.links.size).toBe(0);
    h.provider = null; h.rows.ref = "x|y";
    expect(await withdrawFileShare(P, S)).toMatchObject({ error: null, message: expect.stringMatching(/kept on the list to retry/) });
  });
});
void U;
