import { describe, expect, it } from "vitest";
import { assessProtectedPermissions } from "./protected";
import type { PermissionEntry, PermissionsView } from "./types";

const exp = { ownerIds: ["own1", "own2"], appId: "app", protectedRootId: "PROOT" };
const view = (entries: PermissionEntry[], o: Partial<PermissionsView> = {}): PermissionsView => ({ readable: true, complete: false, entries, ...o });
const app: PermissionEntry = { kind: "application", id: "app", roles: ["write"] };
const owner: PermissionEntry = { kind: "user", id: "own1", roles: ["owner"] };

describe("assessProtectedPermissions", () => {
  it("unreadable is its own state and never an empty pass", () => {
    expect(assessProtectedPermissions({ readable: false, complete: false, entries: [] }, exp).state).toBe("unreadable");
    expect(assessProtectedPermissions({ readable: false, complete: true, entries: [owner] }, exp).state).toBe("unreadable");
  });
  it("a clean incomplete listing is visible_ok_incomplete and says it is not proof", () => {
    const a = assessProtectedPermissions(view([app, owner, { kind: "group", id: "own2", roles: ["owner"], inheritedFromId: "PROOT" }]), exp);
    expect(a.state).toBe("visible_ok_incomplete"); expect(a.reasons.join(" ")).toMatch(/not proof/);
    expect(assessProtectedPermissions(view([]), exp).state).toBe("visible_ok_incomplete");
  });
  it("a clean complete listing is visible_ok_complete", () => {
    expect(assessProtectedPermissions(view([app, owner], { complete: true }), exp)).toMatchObject({ state: "visible_ok_complete", reasons: [] });
  });
  it("refuses a sharing link", () => {
    expect(assessProtectedPermissions(view([app, { kind: "link", roles: ["read"] }]), exp).state).toBe("conflict");
  });
  it("refuses any visible principal that is not an expected owner, including siteGroup and groups, and one with no id", () => {
    for (const e of [{ kind: "user", id: "staff", roles: ["read"] }, { kind: "group", id: "all", roles: ["read"] }, { kind: "user", roles: ["read"] }] as PermissionEntry[])
      expect(assessProtectedPermissions(view([app, owner, e]), exp).state).toBe("conflict");
    // a site-local group the owner has not recorded cannot be judged either way: held, never accepted
    expect(assessProtectedPermissions(view([app, owner, { kind: "siteGroup", id: "7", roles: ["write"] }]), exp).state).toBe("needs_evidence");
  });
  it("refuses a foreign or unidentified application but accepts our own", () => {
    expect(assessProtectedPermissions(view([{ kind: "application", id: "other", roles: ["read"] }]), exp).state).toBe("conflict");
    expect(assessProtectedPermissions(view([{ kind: "application", roles: ["read"] }]), exp).state).toBe("conflict");
    expect(assessProtectedPermissions(view([app]), exp).state).toBe("visible_ok_incomplete");
  });
  it("refuses inheritance from outside the Protected root, accepts inheritance from the root", () => {
    expect(assessProtectedPermissions(view([{ ...owner, inheritedFromId: "LIBRARY" }]), exp).state).toBe("conflict");
    expect(assessProtectedPermissions(view([{ ...owner, inheritedFromId: "PROOT" }]), exp).state).toBe("visible_ok_incomplete");
  });
  it("refuses an unidentified entry", () => {
    expect(assessProtectedPermissions(view([{ kind: "unknown", roles: ["read"] }]), exp).state).toBe("conflict");
  });
  it("with no expected owners configured any person is a conflict", () => {
    expect(assessProtectedPermissions(view([owner]), { ...exp, ownerIds: [] }).state).toBe("conflict");
  });
  it("conflict wins even when the listing is complete, and reasons are plain sentences", () => {
    const a = assessProtectedPermissions(view([{ kind: "link", roles: ["read"] }, { kind: "user", id: "x", roles: [] }], { complete: true }), exp);
    expect(a.state).toBe("conflict"); expect(a.reasons.length).toBe(2);
  });
});
