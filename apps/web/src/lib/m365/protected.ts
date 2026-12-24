import type { PermissionsView } from "./types";

// Pure judgement of what the app can SEE about the permissions of a Protected folder. It never proves protection: the best answer is "visible_ok_*", which means "nothing
// visible contradicts the expected set". A successful but inherently incomplete listing (the live adapter always reports complete:false) is `visible_ok_incomplete` and may
// proceed only under a valid owner verification; it is never described as proof. An unreadable view (failed request, timeout, unreadable body) is `unreadable`: retryable, refuse
// the protected submission or approval for now. Unverified against a real tenant.

export type ProtectedState = "conflict" | "unreadable" | "visible_ok_incomplete" | "visible_ok_complete";
export type ProtectedAssessment = { state: ProtectedState; reasons: string[] };
export type ProtectedExpectation = { /** Object ids of the people or groups expected to see the Protected area (the Owners). */ ownerIds: string[]; /** The app's own application (client) id. */ appId: string; /** The item id of the Protected root: the only place a permission may be inherited from. */ protectedRootId: string };

export function assessProtectedPermissions(view: PermissionsView, expected: ProtectedExpectation): ProtectedAssessment {
  if (!view.readable) return { state: "unreadable", reasons: ["The permissions could not be read just now."] };
  const owners = new Set(expected.ownerIds.map((x) => x.trim()).filter(Boolean));
  const reasons: string[] = [];
  const add = (r: string) => { if (!reasons.includes(r)) reasons.push(r); };
  for (const e of view.entries) {
    if (e.inheritedFromId && e.inheritedFromId !== expected.protectedRootId) add("A permission is inherited from outside the Protected folder.");
    switch (e.kind) {
      case "link": add("A sharing link exists."); break;
      case "application": if (!e.id || e.id !== expected.appId) add("An application other than Enginious OS has access."); break;
      case "user": case "group": case "siteGroup":
        if (!e.id) add("A person or group with no identifier has access.");
        else if (!owners.has(e.id)) add("A person or group that is not an expected Owner has access.");
        break;
      default: add("An entry that does not say who it is for is present.");
    }
  }
  if (reasons.length) return { state: "conflict", reasons };
  if (view.complete) return { state: "visible_ok_complete", reasons: [] };
  return { state: "visible_ok_incomplete", reasons: ["Visibility is incomplete: the listing shows only what the app is allowed to see. This is not proof of protection."] };
}
