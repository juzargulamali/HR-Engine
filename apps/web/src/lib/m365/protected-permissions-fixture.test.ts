import { describe, expect, it } from "vitest";
import { createGraphAdapter } from "./graph";
import { assessProtectedPermissions } from "./protected";
import type { PermissionsView } from "./types";

// Step 8 (Protected-folder permissions), SIMULATED. The listing below is a TEST FIXTURE of the shape the owner's diagnostic reported; it is not a production allowlist and holds no real identifier. No Microsoft service is contacted.
//   Protected has ONE Full Control assignment: the SharePoint Owners group (site group 3). Group 3 contains the site principal 6 of the security group G and the standard system account.
//   P1  V2 site group 3 + a legacy user that has a display name but no id.
//   P2  V2 directory group G + V2 site principal 6 (its Owners claim) + a legacy user with the same G.
//   P3  a read link with scope existingAccess and type unknown.
const G = "11111111-aaaa-4aaa-8aaa-000000000001"; const H = "22222222-bbbb-4bbb-8bbb-000000000002"; const APP = "app-client";
const P1 = { id: "p1", roles: ["owner"], grantedToV2: { siteGroup: { id: "3", displayName: "Protected Owners" } }, grantedTo: { user: { displayName: "Protected Owners" } } };
const P2 = { id: "p2", roles: ["owner"], grantedToV2: { group: { id: G, displayName: "Owners" }, siteUser: { id: "6", displayName: "Owners", loginName: `c:0o.c|federateddirectoryclaimprovider|${G}_o` } }, grantedTo: { user: { id: G, displayName: "Owners" } } };
const P3 = { id: "p3", roles: ["read"], link: { scope: "existingAccess", type: "unknown" } };
const PROOT = "PROOT";

const listing = async (value: unknown[]): Promise<PermissionsView> => {
  const fetchImpl = (async () => new Response(JSON.stringify({ value }), { status: 200 })) as unknown as typeof fetch;
  return createGraphAdapter({ driveId: "d", getToken: async () => "t", fetchImpl }).permissionsView("F");
};
const judge = async (value: unknown[], owners: string[]) => assessProtectedPermissions(await listing(value), { ownerIds: owners, appId: APP, protectedRootId: PROOT });
const FULL = [G, "sitegroup:3", `siteprincipal:6=${G}`];

describe("Protected permissions: the fixture (site group 3, directory group G with site principal 6, an existingAccess link)", () => {
  it("is read per permission, namespaces apart: siteGroup 1, siteUser 1, group 1, link 1, and the legacy echoes are marked legacy", async () => {
    const v = await listing([P1, P2, P3]);
    const count: Record<string, number> = {}; for (const e of v.entries) count[`${e.kind}:${e.source}`] = (count[`${e.kind}:${e.source}`] ?? 0) + 1;
    expect(count).toEqual({ "siteGroup:v2": 1, "user:legacy": 2, "group:v2": 1, "siteUser:v2": 1, "link:v2": 1 });
    expect(v.entries.find((e) => e.kind === "link")).toMatchObject({ linkScope: "existingAccess", linkType: "unknown" });
    expect(JSON.stringify(v)).not.toMatch(/Protected Owners|federateddirectoryclaimprovider|displayName|Owners"/);          // no name or login name is ever kept
  });
  it("with the owner's evidence recorded the whole listing is accepted as 'nothing contradicts' (never as proof): no conflict, no new reader from the existingAccess link", async () => {
    const a = await judge([P1, P2, P3], FULL);
    expect(a).toMatchObject({ state: "visible_ok_incomplete", ownerRecognised: true });
    expect((await judge([P1, P2], FULL)).state).toBe(a.state);                                                              // the link changes nothing either way
    const alone = await judge([P3], FULL);
    expect(alone.ownerRecognised).toBe(false);                                                                              // and it is no proof of protection
  });
  it("without evidence it is HELD (not accepted, not called wrong) and says exactly which evidence is missing", async () => {
    const none = await judge([P1, P2, P3], [G]);
    expect(none.state).toBe("needs_evidence");
    expect(none.missingEvidence).toHaveLength(2);
    expect(none.missingEvidence!.join(" ")).toMatch(/SharePoint Owners group of this site/);
    expect(none.missingEvidence!.join(" ")).toMatch(/site-level principal/);
    const groupOnly = await judge([P1, P2, P3], [G, "sitegroup:3"]);
    expect(groupOnly.state).toBe("needs_evidence"); expect(groupOnly.missingEvidence).toHaveLength(1); expect(groupOnly.missingEvidence![0]).toMatch(/site-level principal/);
    expect(JSON.stringify(none)).not.toContain(G);                                                                          // the message never carries an id
  });
  it("never trusts a name, an owner label, a suffix or a number that merely coincides", async () => {
    const lookalike = { id: "px", roles: ["owner"], grantedToV2: { siteUser: { id: "9", displayName: "Protected Owners", loginName: `c:0o.c|federateddirectoryclaimprovider|${H}_o` } } };
    expect((await judge([lookalike], [G, H, "sitegroup:3"])).state).toBe("needs_evidence");                                // the _o suffix and the label prove nothing
    // a directory id that is the same DIGITS as a site number is a different namespace
    expect((await judge([P1], ["3"])).state).toBe("needs_evidence");
    expect((await judge([P2], [G, "6", "sitegroup:6"])).state).toBe("needs_evidence");                                     // site principal 6 is not group 6, nor directory id "6"
    // an email or a display name in the list is not evidence
    expect((await judge([P1], ["Protected Owners", "owners@example.test"])).state).toBe("needs_evidence");
  });
  it("a mixed listing is refused when any entry is unsafe, however much of the rest is fine", async () => {
    const staff = { id: "p4", roles: ["read"], grantedToV2: { group: { id: H } } };
    expect((await judge([P1, P2, P3, staff], FULL)).state).toBe("conflict");
    const other = { id: "p5", roles: ["write"], grantedToV2: { application: { id: "someone-else" } } };
    expect((await judge([P1, P2, other], FULL)).state).toBe("conflict");
    const inherited = { ...P2, inheritedFrom: { id: "LIBRARY" } };
    expect((await judge([P1, inherited], FULL)).reasons.join(" ")).toMatch(/inherited from outside/);
  });
  it("a contradiction inside one permission is refused: a site principal recorded for a different owner, or a legacy entry naming another identity", async () => {
    expect((await judge([P2], [G, H, "sitegroup:3", `siteprincipal:6=${H}`])).state).toBe("conflict");
    const clash = { ...P2, grantedTo: { user: { id: H } } };
    expect((await judge([clash], FULL)).state).toBe("conflict");
    expect((await judge([P2], [G, "sitegroup:3", `siteprincipal:6=${H}`])).state).toBe("conflict");                         // the principal is recorded for someone who is not an approved owner
  });
  it("legacy-only data must identify itself: an approved id is fine, no id or an unapproved id is refused", async () => {
    const legacyOk = { id: "l1", roles: ["owner"], grantedTo: { user: { id: G } } };
    const legacyNoId = { id: "l2", roles: ["owner"], grantedTo: { user: { displayName: "Owners" } } };
    const legacyOther = { id: "l3", roles: ["read"], grantedTo: { user: { id: H } } };
    expect((await judge([legacyOk], [G])).state).toBe("visible_ok_incomplete");
    expect((await judge([legacyNoId], [G])).state).toBe("conflict");
    expect((await judge([legacyOther], [G])).state).toBe("conflict");
  });
  it("refuses every link that is not existingAccess: anonymous, organisation, specific people, unknown or no scope", async () => {
    for (const scope of ["anonymous", "organization", "users", "unknownScope", undefined]) {
      expect((await judge([P1, P2, { id: "l", roles: ["read"], link: { scope, type: "view" } }], FULL)).state, String(scope)).toBe("conflict");
    }
  });
  it("closeout: an existing-access link with a contradictory independent grant in the SAME permission is held; its recipients alone are not new grants; the plain link stays harmless", async () => {
    const link = { scope: "existingAccess", type: "unknown" };
    // an unapproved application beside the link, in the independent grant field and in the identities list: both are independent grants
    const alien = { id: "a1", roles: ["write"], link, grantedToV2: { application: { id: "someone-elses-app" } } };
    const alienListed = { id: "a2", roles: ["write"], link, grantedToIdentitiesV2: [{ application: { id: "someone-elses-app" } }] };
    for (const [name, perm] of [["grantedToV2", alien], ["identities", alienListed]] as const) {
      const a = await judge([P1, P2, perm], FULL);
      expect([name, a.state]).toEqual([name, "conflict"]);
      expect(JSON.stringify(a)).not.toContain("someone-elses-app");
    }
    // an independent PERSON grant beside the link that is not an approved owner is contradictory too
    const person = { id: "a3", roles: ["read"], link, grantedToV2: { user: { id: H } } };
    expect((await judge([P1, P2, person], FULL)).state).toBe("conflict");
    // recipients of the link (who it was shared with) are NOT independent grants
    const recipients = { id: "a4", roles: ["read"], link, grantedToIdentitiesV2: [{ user: { id: H } }, { group: { id: H } }, { siteUser: { id: "77" } }] };
    expect((await judge([P1, P2, recipients], FULL)).state).toBe("visible_ok_incomplete");
    // our own application beside the link is fine, and the ordinary existing-access link is unchanged
    expect((await judge([P1, P2, { id: "a5", roles: ["write"], link, grantedToV2: { application: { id: APP } } }], FULL)).state).toBe("visible_ok_incomplete");
    expect((await judge([P1, P2, P3], FULL)).state).toBe("visible_ok_incomplete");
    // unknown or unreadable stays held
    expect((await judge([P1, P2, { id: "a6", roles: ["write"], link, grantedToV2: { application: {} } }], FULL)).state).toBe("conflict");
  });
  it("an unreadable listing stops safely and is retryable; incomplete visibility is still only acceptable under the owner's verification (state visible_ok_incomplete, never complete)", async () => {
    const bad = createGraphAdapter({ driveId: "d", getToken: async () => "t", fetchImpl: (async () => new Response("", { status: 500 })) as unknown as typeof fetch });
    expect(assessProtectedPermissions(await bad.permissionsView("F"), { ownerIds: FULL, appId: APP }).state).toBe("unreadable");
    expect((await listing([P1, P2, P3])).complete).toBe(false);
  });
  it("the decision text carries no name, id, link or token", async () => {
    const view = await listing([P1, P2, P3]);
    const text = JSON.stringify(assessProtectedPermissions(view, { ownerIds: [G], appId: APP, protectedRootId: PROOT }));
    expect(text).not.toMatch(new RegExp(`${G}|Protected Owners|federated|https?://|Bearer`));
  });
});
