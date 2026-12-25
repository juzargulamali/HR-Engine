import type { PermissionEntry, PermissionsView } from "./types";

// Pure judgement of what the app can SEE about the permissions of a Protected folder. It never proves protection: the best answer is "visible_ok_*", which means "nothing visible contradicts the expected set". A successful
// but inherently incomplete listing (the live adapter always reports complete:false) is `visible_ok_incomplete` and may proceed only under a valid owner verification; it is never described as proof. An unreadable view
// (failed request, timeout, unreadable body) is `unreadable`: retryable, refuse the protected submission or approval for now. Unverified against a real tenant.
//
// ONE decision, used by the diagnostics and by every real Protected operation (submission, placement, approval).
//
// A listing is read PERMISSION BY PERMISSION. The same grant can be shown in several representations (the current V2 identity, a legacy identity, a site-local principal), and those are not separate grants:
//   * the V2 identity of a permission is the proof; a legacy entry of the same permission that names no identifier is only an echo of it and is ignored; a legacy entry that names a different identifier contradicts it (conflict);
//   * a permission shown ONLY in the legacy shape must identify itself: no identifier, or one that is not an approved owner, is a conflict;
//   * two namespaces are never mixed: directory ids (user, group: Entra object ids) and site-local ids (siteUser, siteGroup: numbers that mean something only inside one SharePoint site). A number is never compared with a directory id;
//   * a display name, an email, a login name, an "Owners" label or a suffix is never read. Only identifiers, and only approved owner evidence, count.
// OWNER EVIDENCE comes from the existing owner list (M365_PROTECTED_OWNER_IDS), nothing new: a plain id is an Entra object id of an approved owner; `sitegroup:<n>` names the approved SharePoint Owners group of THIS site (its
// membership is the owner's statement); `siteprincipal:<n>=<id>` names a site-local principal the owner verified to be the representation of that approved directory id.
// A site-local principal with no such evidence cannot be judged: the operation is held (`needs_evidence`) and the exact missing evidence is named. It is never accepted by guess and never refused as if it were proven wrong.
// A link whose scope is `existingAccess` repeats access that already exists and confers none: it is neither a new reader nor proof. Every other link (anonymous, organisation, specific people, unknown scope) is refused.

export type ProtectedState = "conflict" | "unreadable" | "needs_evidence" | "visible_ok_incomplete" | "visible_ok_complete";
export type ProtectedAssessment = { state: ProtectedState; reasons: string[]; /** Present with `needs_evidence`: exactly what the owner has not yet recorded. */ missingEvidence?: string[]; /** True when at least one visible person or group was proven to be an approved owner. This app itself does not count. */ ownerRecognised?: boolean };
export type ProtectedExpectation = { /** The owner list: directory object ids, `sitegroup:<n>` and `siteprincipal:<n>=<id>` entries (see above). */ ownerIds: string[]; /** The app's own application (client) id. */ appId: string; /** The item id of the Protected root: the only place a permission may be inherited from. */ protectedRootId?: string };

export type OwnerEvidence = { directory: Set<string>; siteGroups: Set<string>; sitePrincipals: Map<string, string> };
const norm = (x: string) => x.trim().toLowerCase();
export function parseOwnerEvidence(tokens: readonly string[]): OwnerEvidence {
  const ev: OwnerEvidence = { directory: new Set(), siteGroups: new Set(), sitePrincipals: new Map() };
  for (const raw of tokens.map((t) => t.trim()).filter(Boolean)) {
    const g = /^sitegroup:(\d{1,12})$/i.exec(raw);
    const p = /^siteprincipal:(\d{1,12})=([^\s=]+)$/i.exec(raw);
    if (g) ev.siteGroups.add(g[1]!);
    else if (p) ev.sitePrincipals.set(p[1]!, norm(p[2]!));
    else if (!/^(sitegroup|siteprincipal):/i.test(raw)) ev.directory.add(norm(raw));      // a malformed namespaced entry is dropped, never read as a directory id
  }
  return ev;
}

const NEED_GROUP = "Owner evidence missing: the SharePoint Owners group of this site is not recorded as an approved owner (add it to the owner list as sitegroup:<its number on that site>).";
const NEED_PRINCIPAL = "Owner evidence missing: a site-level principal in the list is not recorded as the approved representation of an owner (add siteprincipal:<its number on that site>=<the owner's directory id>, once the owner has verified it).";

export function assessProtectedPermissions(view: PermissionsView, expected: ProtectedExpectation): ProtectedAssessment {
  if (!view.readable) return { state: "unreadable", reasons: ["The permissions could not be read just now."] };
  const ev = parseOwnerEvidence(expected.ownerIds);
  const reasons: string[] = []; const need: string[] = []; let recognised = false;
  const add = (r: string) => { if (!reasons.includes(r)) reasons.push(r); };
  const want = (r: string) => { if (!need.includes(r)) need.push(r); };
  const groups = new Map<string, PermissionEntry[]>(); let loose = 0;
  for (const e of view.entries) { const k = e.permissionId ?? `#${loose++}`; groups.set(k, [...(groups.get(k) ?? []), e]); }

  for (const list of groups.values()) {
    for (const e of list) if (e.inheritedFromId && e.inheritedFromId !== expected.protectedRootId) add("A permission is inherited from outside the Protected folder.");
    const links = list.filter((e) => e.kind === "link");
    for (const l of links) if (l.linkScope !== "existingAccess") add("A sharing link exists.");
    const people = list.filter((e) => e.kind !== "link");
    if (links.length && people.length === 0) continue;                                  // an existingAccess link alone: nothing to judge, nothing proven
    const v2 = people.filter((e) => e.source !== "legacy");
    const legacy = people.filter((e) => e.source === "legacy");
    const v2Dir = v2.filter((e) => (e.kind === "user" || e.kind === "group") && e.id).map((e) => norm(e.id!));
    const judge = (e: PermissionEntry) => {
      switch (e.kind) {
        case "application": if (!e.id || e.id !== expected.appId) add("An application other than Enginious OS has access."); return;
        case "user": case "group":
          if (!e.id) add("A person or group with no identifier has access.");
          else if (!ev.directory.has(norm(e.id))) add("A person or group that is not an expected Owner has access.");
          else recognised = true;
          return;
        case "siteGroup":
          if (!e.id) add("A person or group with no identifier has access.");
          else if (ev.siteGroups.has(e.id)) recognised = true;
          else want(NEED_GROUP);
          return;
        case "siteUser": {
          if (!e.id) { add("A person or group with no identifier has access."); return; }
          const mapped = ev.sitePrincipals.get(e.id);
          if (!mapped) { want(NEED_PRINCIPAL); return; }
          if (!ev.directory.has(mapped)) { add("A site-level principal is recorded for someone who is not an expected Owner."); return; }
          if (v2Dir.length && !v2Dir.includes(mapped)) { add("A permission names two different identities, so it cannot be judged."); return; }
          recognised = true; return;
        }
        default: add("An entry that does not say who it is for is present.");
      }
    };
    if (v2.length) {
      v2.forEach(judge);
      for (const l of legacy) {                                                          // a legacy echo of a V2 permission: no identifier = nothing to add; a different identifier = contradiction
        if (!l.id) continue;
        if (l.kind === "application") { if (l.id !== expected.appId) add("A permission names two different identities, so it cannot be judged."); continue; }
        if (!v2Dir.includes(norm(l.id))) add("A permission names two different identities, so it cannot be judged.");
      }
    } else legacy.forEach(judge);                                                         // legacy-only data must identify itself
  }
  if (reasons.length) return { state: "conflict", reasons };
  if (need.length) return { state: "needs_evidence", reasons: need, missingEvidence: need, ownerRecognised: recognised };
  if (view.complete) return { state: "visible_ok_complete", reasons: [], ownerRecognised: recognised };
  return { state: "visible_ok_incomplete", reasons: ["Visibility is incomplete: the listing shows only what the app is allowed to see. This is not proof of protection."], ownerRecognised: recognised };
}
