// POSITIVE, company-specific access evidence for a copied file. "Nothing found" is not proof: the listing must be readable AND complete, must name at least one grant, and EVERY grant must be a person or group
// the owner listed as an allowed reader for this company and this kind of file. An anonymous or organisation-wide link, an application, a site group, an unknown kind or a principal that is not on the list fails.
// An unreadable or partial listing (the live adapter always reports "not complete") proves nothing, so it fails too. No evidence for the company at all fails.
import type { CloudFilePort } from "../types";
import type { AccessGroup } from "../private-store";

export type AccessPolicy = (group: AccessGroup, companyId: string) => { readers: string[] } | null;

export async function proveAccess(port: CloudFilePort, itemId: string, policy: ReturnType<AccessPolicy>): Promise<boolean> {
  if (!policy || policy.readers.length === 0) return false;
  const v = await port.permissionsView(itemId);
  if (!v.readable || !v.complete || v.entries.length === 0) return false;
  const allowed = new Set(policy.readers);
  return v.entries.every((e) => (e.kind === "user" || e.kind === "group") && !!e.id && allowed.has(e.id) && !e.linkScope);
}

/** Owner-supplied evidence file: { version: 1, companies: { <company id>: { hr?: [ids], commercial?: [ids], shared?: [ids] } } }. Entra object ids only. */
export class AccessPolicyError extends Error {}
export function parseAccessPolicy(text: string): AccessPolicy {
  let doc: unknown; try { doc = JSON.parse(text); } catch { throw new AccessPolicyError("The access evidence file is not valid JSON."); }
  const d = doc as { version?: unknown; companies?: unknown } | null;
  if (!d || d.version !== 1 || !d.companies || typeof d.companies !== "object") throw new AccessPolicyError("The access evidence must be { version: 1, companies: {...} }.");
  const map = new Map<string, string[]>();
  for (const [company, groups] of Object.entries(d.companies as Record<string, unknown>)) {
    if (!/^[0-9a-f-]{36}$/i.test(company) || !groups || typeof groups !== "object") throw new AccessPolicyError("The access evidence has a company id that is not an id.");
    for (const [g, ids] of Object.entries(groups as Record<string, unknown>)) {
      if (!["hr", "commercial", "shared"].includes(g) || !Array.isArray(ids) || ids.some((x) => typeof x !== "string" || !x || /https?:|@/.test(x))) throw new AccessPolicyError("The access evidence lists an unknown group or an invalid principal id.");
      map.set(`${company}|${g}`, ids as string[]);
    }
  }
  return (group, companyId) => { const r = map.get(`${companyId.toLowerCase()}|${group}`) ?? map.get(`${companyId}|${group}`); return r && r.length ? { readers: r } : null; };
}
