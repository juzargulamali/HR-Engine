// D7: controlled external sharing, DISABLED BY DEFAULT. One file, one named recipient, view only, a fixed expiry, on a frozen COPY of the reviewed revision (so a later edit never reaches the recipient).
// The database decides who may issue and records the restricted history (proj_file_share_*, row 133). This module orders the provider work and refuses to report success unless the provider PROVED, by
// reading the result back, that the recipient is bound, the expiry is set and the share can be revoked. It never stores or logs the reusable address: that is returned to the issuer once.
// Nothing here runs unless the owner pack has switched sharing on for the company AND recorded that the site policy was verified; until then every call stops at the database.
import { CloudError, type CloudFilePort } from "./types";

/** What the provider says about one share after it was made (read back, never assumed). */
export type Inspected = { exists: boolean; recipients: string[]; expiresAt: string | null; roles: string[]; anonymous: boolean; organisationWide: boolean; address?: string | null };
export interface SharePort {
  /** Step 1: make a view-only link restricted to named people on `itemId` (nobody named yet) that ends at `expiresAt`. `address` is the reusable URL: handed back once, never stored. */
  createLink(itemId: string, a: { expiresAt: string }): Promise<{ ref: string; address: string }>;
  /** Step 2: name the ONE recipient on that link (this is what sends the invitation). Only called when a read-back shows nobody is named yet. */
  grant(ref: string, recipient: string): Promise<void>;
  inspect(ref: string): Promise<Inspected>;
  /** The references of every link on an item: used to clean up after a lost answer to step 1. */
  list(itemId: string): Promise<string[]>;
  /** Idempotent: revoking a share that is already gone is a success. */
  revoke(ref: string): Promise<void>;
}
export interface ShareDb { rpc(fn: string, args: Record<string, unknown>): PromiseLike<{ data: unknown; error: { message: string; code?: string } | null }> }

export const SHARE_MESSAGES = {
  off: "Sharing files outside the company is not switched on.",
  notAllowed: "Only the Project Manager, or a Sales employee they have allowed, can share files outside the company.",
  cannot: "This file cannot be shared outside the company.",
  notEnforced: "This could not be shared: Microsoft 365 did not confirm that only the named person can open it until the end date. Nothing was shared.",
  unavailable: "This could not be shared just now. Nothing was shared. Try again.",
  unclear: "We could not confirm whether this was shared. Nothing is shown as shared. Use Try again to check: it finishes or removes what was started and never sends a second invitation.",
  notConnected: "Sharing outside the company is not connected to Microsoft 365 yet. Nothing was shared.",
  done: "Shared. Send the person the link; it opens for them only, until the end date.",
} as const;
type Fail = { ok: false; message: string };
const plain = (m: string): string => (/not switched on/i.test(m) ? SHARE_MESSAGES.off : /Project Manager or a Sales/i.test(m) ? SHARE_MESSAGES.notAllowed : /cannot be shared/i.test(m) ? SHARE_MESSAGES.cannot : /valid e-mail|between 1 and 30|read-only/i.test(m) ? m : SHARE_MESSAGES.unavailable);

async function copyOf(port: CloudFilePort, itemId: string, versionId: string, folderId: string, name: string): Promise<string | null> {
  const h = await port.startCopy(itemId, versionId, folderId, name);
  for (let i = 0; i < 20; i++) { const s = await port.getCopyStatus(h); if (s.state === "completed") return s.resultItemId ?? null; if (s.state === "failed") return null; }
  return null;
}

export async function issueShare(d: { db: ShareDb; files: CloudFilePort; share: SharePort; actor: string; shareFolderId: string }, a: { fileId: string; recipient: string; key: string; days?: number; itemId: string; revisionId: string; safeName: string }):
  Promise<{ ok: true; shareId: string; expiresAt: string; address: string | null; repeat: boolean; reused: boolean } | (Fail & { unclear?: true })> {
  const recipient = a.recipient.trim().toLowerCase();
  const begun = await d.db.rpc("proj_file_share_begin", { p_actor: d.actor, p_file: a.fileId, p_recipient: a.recipient, p_key: a.key, p_days: a.days ?? 7 });
  if (begun.error) return { ok: false, message: plain(begun.error.message) };
  const b = begun.data as { share_id: string; repeat: boolean; reused?: boolean; status: string; expires_at: string; provider_ref: string | null };
  // an equivalent share that is already active is reused: nothing is asked of the provider, no second invitation, the end date is not moved and the address is never returned twice
  if (b.repeat && b.status === "active") return { ok: true, shareId: b.share_id, expiresAt: b.expires_at, address: null, repeat: true, reused: b.reused === true };      // the address is never returned twice
  if (b.repeat && b.status !== "pending") return { ok: false, message: SHARE_MESSAGES.unavailable };
  const note = (ref: string | null) => d.db.rpc("proj_file_share_note_ref", { p_actor: d.actor, p_share: b.share_id, p_ref: ref });
  const fail = async (ref: string | null): Promise<Fail> => { await d.db.rpc("proj_file_share_confirm", { p_actor: d.actor, p_share: b.share_id, p_provider_ref: ref, p_recipient_bound: false, p_expiry_enforced: false, p_revocable: false }); return { ok: false, message: SHARE_MESSAGES.notEnforced }; };
  let ref: string | null = b.provider_ref;                                // a retry of a share that already has a link reads it back first: it never makes a second link
  let address: string | null = null; let copyId: string | null = null;
  try {
    if (ref) {
      const seen = await d.share.inspect(ref);
      if (!seen.exists) { await note(null); ref = null; }                    // the link is gone at the provider: start again, once
    }
    if (!ref) {
      // the reviewed revision only: a frozen copy, named for the share, so nothing the team saves later is ever behind the link
      copyId = await copyOf(d.files, a.itemId, a.revisionId, d.shareFolderId, `${b.share_id}-${a.safeName}`);
      if (!copyId) { await d.db.rpc("proj_file_share_fail", { p_actor: d.actor, p_share: b.share_id, p_reason: "copy_failed" }); return { ok: false, message: SHARE_MESSAGES.unavailable }; }
      try { const made = await d.share.createLink(copyId, { expiresAt: b.expires_at }); ref = made.ref; address = made.address; }
      catch (e) {
        // the answer to "make a link" was lost: the copy is ours alone, so any link found on it is ours; remove them all, then report honestly that nothing is shared
        try { for (const r of await d.share.list(copyId)) await d.share.revoke(r); } catch { await d.db.rpc("proj_file_share_fail", { p_actor: d.actor, p_share: b.share_id, p_reason: "link_cleanup_failed" }); return { ok: false, message: SHARE_MESSAGES.unclear, unclear: true }; }
        await d.db.rpc("proj_file_share_fail", { p_actor: d.actor, p_share: b.share_id, p_reason: e instanceof CloudError ? e.kind : "provider_error" });
        return { ok: false, message: SHARE_MESSAGES.unavailable };
      }
      await note(ref);                                                       // recorded at once: from here on a lost answer leaves a tracked, revocable link
    }
    let seen = await d.share.inspect(ref!);
    address ??= seen.address ?? null;
    if (seen.exists && seen.recipients.length === 0) { await d.share.grant(ref!, recipient); seen = await d.share.inspect(ref!); }      // the invitation goes out only when nobody is named yet
    const bound = seen.exists && seen.recipients.length === 1 && seen.recipients[0]!.toLowerCase() === recipient && !seen.anonymous && !seen.organisationWide && seen.roles.length === 1 && seen.roles[0] === "read";
    const ends = !!seen.expiresAt && Date.parse(seen.expiresAt) <= Date.parse(b.expires_at) + 60_000;
    const c = await d.db.rpc("proj_file_share_confirm", { p_actor: d.actor, p_share: b.share_id, p_provider_ref: ref, p_recipient_bound: bound, p_expiry_enforced: ends, p_revocable: true });
    if (c.error || (c.data as { outcome?: string })?.outcome !== "active") { await revokeQuietly(d, b.share_id, ref!); return { ok: false, message: SHARE_MESSAGES.notEnforced }; }
    return { ok: true, shareId: b.share_id, expiresAt: b.expires_at, address, repeat: false, reused: false };
  } catch (e) {
    // a lost or failed provider answer after the link exists: the share stays PENDING with its link recorded; the same key reads it back and finishes or removes it
    void e;
    return { ok: false, message: SHARE_MESSAGES.unclear, unclear: true };
  }
}
async function revokeQuietly(d: { db: ShareDb; share: SharePort; actor: string }, shareId: string, ref: string) {
  try { await d.share.revoke(ref); await d.db.rpc("proj_file_share_revoked", { p_actor: d.actor, p_share: shareId }); } catch { /* stays on the revoke list */ }
}

export async function withdrawShare(d: { db: ShareDb; share: SharePort; actor: string }, shareId: string, reason = "withdrawn"): Promise<{ ok: true; revoked: boolean; othersActive: number; othersEnd: string | null } | Fail> {
  const w = await d.db.rpc("proj_file_share_withdraw", { p_actor: d.actor, p_share: shareId, p_reason: reason });
  if (w.error) return { ok: false, message: plain(w.error.message) };
  const r = w.data as { provider_ref: string | null; revoke_pending: boolean; others_active?: number; others_end?: string | null };
  const others = { othersActive: Number(r.others_active ?? 0), othersEnd: r.others_end ?? null };      // other links to the same person that still work: ending one is never reported as ending all access
  if (!r.provider_ref || !r.revoke_pending) return { ok: true, revoked: true, ...others };
  try { await d.share.revoke(r.provider_ref); await d.db.rpc("proj_file_share_revoked", { p_actor: d.actor, p_share: shareId }); return { ok: true, revoked: true, ...others }; }
  catch { return { ok: true, revoked: false, ...others }; }            // withdrawn in the OS at once; the provider revocation is retried from the list below
}
/** The explicit retry for revocations that did not complete (a removal, a lost answer). Not a schedule: it runs when someone with the right calls it. */
export async function retryRevocations(d: { db: ShareDb; share: SharePort; actor: string }): Promise<{ done: number; left: number }> {
  const l = await d.db.rpc("proj_file_shares_to_revoke", { p_actor: d.actor });
  const list = ((l.data ?? []) as { share_id: string; provider_ref: string }[]);
  let done = 0;
  for (const s of list) { try { await d.share.revoke(s.provider_ref); await d.db.rpc("proj_file_share_revoked", { p_actor: d.actor, p_share: s.share_id }); done++; } catch { /* left for the next call */ } }
  return { done, left: list.length - done };
}

// ---- Microsoft Graph implementation: a link restricted to SPECIFIC PEOPLE with an expiry, then the recipient added to it. Read back through the permission. ----
const GRAPH = "https://graph.microsoft.com/v1.0";
export function createGraphSharePort(o: { driveId: string; getToken: () => Promise<string>; fetchImpl?: typeof fetch }): SharePort {
  const f = o.fetchImpl ?? fetch; const drive = `${GRAPH}/drives/${encodeURIComponent(o.driveId)}`;
  const call = async (method: string, url: string, body?: unknown) => {
    if (new URL(url).origin !== "https://graph.microsoft.com") throw new CloudError("unavailable", "refused");
    const res = await f(url, { method, headers: { Authorization: `Bearer ${await o.getToken()}`, Accept: "application/json", ...(body ? { "Content-Type": "application/json" } : {}) }, ...(body ? { body: JSON.stringify(body) } : {}) });
    if (res.status === 404 && method === "DELETE") return null;
    if (res.status === 403) throw new CloudError("forbidden", "refused");
    if (res.status === 429) throw new CloudError("throttled", "slow down");
    if (res.status >= 400) throw new CloudError(res.status >= 500 ? "unavailable" : "conflict", "refused");
    return res.status === 204 ? {} : ((await res.json()) as Record<string, unknown>);
  };
  const refOf = (item: string, perm: string) => `${item}|${perm}`;
  const split = (ref: string) => { const [item, perm] = ref.split("|"); return { item: item!, perm: perm! }; };
  return {
    async createLink(itemId, a) {
      const made = (await call("POST", `${drive}/items/${encodeURIComponent(itemId)}/createLink`, { type: "view", scope: "users", expirationDateTime: a.expiresAt, retainInheritedPermissions: false })) as { id?: string; link?: { webUrl?: string } } | null;
      if (!made?.id || !made.link?.webUrl) throw new CloudError("unavailable", "no link");
      return { ref: refOf(itemId, made.id), address: made.link.webUrl };
    },
    async grant(ref, recipient) {
      const { item, perm } = split(ref);
      await call("POST", `${drive}/items/${encodeURIComponent(item)}/permissions/${encodeURIComponent(perm)}/grant`, { recipients: [{ email: recipient }], roles: ["read"] });
    },
    async list(itemId) {
      const r = (await call("GET", `${drive}/items/${encodeURIComponent(itemId)}/permissions`)) as { value?: { id?: string; link?: unknown }[] } | null;
      return (r?.value ?? []).filter((p) => p.id && p.link).map((p) => refOf(itemId, p.id!));
    },
    async inspect(ref) {
      const { item, perm } = split(ref);
      let p: Record<string, unknown> | null = null;
      try { p = await call("GET", `${drive}/items/${encodeURIComponent(item)}/permissions/${encodeURIComponent(perm)}`); } catch (e) { if (e instanceof CloudError && e.kind === "not_found") p = null; else throw e; }
      if (!p) return { exists: false, recipients: [], expiresAt: null, roles: [], anonymous: false, organisationWide: false };
      const link = (p.link ?? {}) as { scope?: string; webUrl?: string };
      const who = ((p.grantedToIdentitiesV2 ?? []) as { user?: { email?: string }; siteUser?: { email?: string } }[]).map((x) => x.user?.email ?? x.siteUser?.email ?? "").filter(Boolean);
      return { exists: true, recipients: who, expiresAt: (p.expirationDateTime as string | undefined) ?? null, roles: (p.roles as string[] | undefined) ?? [], anonymous: link.scope === "anonymous", organisationWide: link.scope === "organization", address: (link as { webUrl?: string }).webUrl ?? null };
    },
    async revoke(ref) { const { item, perm } = split(ref); await call("DELETE", `${drive}/items/${encodeURIComponent(item)}/permissions/${encodeURIComponent(perm)}`); },
  };
}
