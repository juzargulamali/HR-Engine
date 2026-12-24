import { describe, expect, it } from "vitest";
import { canActOnItem, canDecideException, deriveExceptions, deriveStatus, fm2SortItems, groupByActivation, normalizeItem, normalizeNotice, reviewerNoticeText, routesToManagement } from "./model";
import type { Fm2Item } from "./types";

const base = { status: "pending" as const, health: "not_cloud" as const, due: "2026-12-20", ownerId: "u1", ownerEligible: true };
describe("the company day comes from the database, never the browser", () => {
  const r = { id: "i1", scope_kind: "project", scope_id: "p1", category: "boq", label: "BOQ", status: "pending", health: "not_cloud", due: "2026-12-23", revision: 1, owner_id: "u1", exceptions: [], allowed: [] };
  // 20:30 UTC on 23 Dec 2026: Dubai is already the 24th, Riyadh and Warsaw are still the 23rd (the database supplies each item's own "today")
  it("the same due date is overdue in Dubai and not yet overdue in Riyadh or Warsaw", () => {
    expect(normalizeItem({ ...r, today: "2026-12-24" }).exceptions).toContain("overdue");
    expect(normalizeItem({ ...r, today: "2026-12-23" }).exceptions).not.toContain("overdue");
  });
  it("an item with no today from the database never flips to overdue by guesswork", () => {
    expect(normalizeItem({ ...r }).exceptions).not.toContain("overdue");
  });
});
describe("Dubai overdue rule", () => {
  it("overdue is the Dubai day after the due date, never the due day itself", () => {
    expect(deriveExceptions({ ...base, due: "2026-12-23" }, "2026-12-23")).not.toContain("overdue");
    expect(deriveExceptions({ ...base, due: "2026-12-22" }, "2026-12-23")).toContain("overdue");
  });
  it("a received, not applicable item is never overdue", () => {
    expect(deriveExceptions({ ...base, status: "received", health: "current" }, "2026-12-23")).toEqual([]);
    expect(deriveExceptions({ ...base, status: "not_applicable" }, "2026-12-23")).toEqual([]);
  });
});
describe("status and file health stay separate", () => {
  const s = { outcome: "open" as const, exceptionApproved: false, exceptionKind: "none" as const, received: false, awaitingClient: false };
  it("derives each status", () => {
    expect(deriveStatus(s)).toBe("pending");
    expect(deriveStatus({ ...s, awaitingClient: true })).toBe("awaiting_client");
    expect(deriveStatus({ ...s, received: true })).toBe("received");
    expect(deriveStatus({ ...s, outcome: "missing_confirmed" })).toBe("missing");
    expect(deriveStatus({ ...s, outcome: "not_applicable" })).toBe("not_applicable");
    expect(deriveStatus({ ...s, exceptionApproved: true, exceptionKind: "not_applicable" })).toBe("not_applicable");
  });
  it("a deadline alone never makes an item Missing", () => { expect(deriveStatus({ ...s, awaitingClient: true })).not.toBe("missing"); });
  it("a requested (not approved) exception changes nothing", () => { expect(deriveStatus({ ...s, exceptionApproved: false, exceptionKind: "not_applicable" })).toBe("pending"); });
  it("a received file that cannot be opened is received plus file_unavailable, with each health told apart", () => {
    for (const h of ["missing", "denied", "failed_read"] as const) expect(deriveExceptions({ ...base, status: "received", health: h }, "2026-12-23")).toEqual(["file_unavailable"]);
    expect(deriveExceptions({ ...base, status: "received", health: "changed" }, "2026-12-23")).toEqual(["file_changed"]);
    expect(deriveExceptions({ ...base, status: "received", health: "unknown" }, "2026-12-23")).toEqual([]);
  });
  it("missing assignment or date is surfaced, an unknown eligibility check is not turned into an accusation", () => {
    expect(deriveExceptions({ ...base, ownerId: null, due: null }, "2026-12-23")).toEqual(["no_owner", "no_due_date"]);
    expect(deriveExceptions({ ...base, ownerEligible: false }, "2026-12-23")).toContain("owner_unavailable");
    expect(deriveExceptions({ ...base, ownerEligible: null }, "2026-12-23")).not.toContain("owner_unavailable");
    expect(deriveExceptions({ ...base, due: null, dueUnavailable: true }, "2026-12-23")).toEqual(["due_unavailable"]);
  });
  it("an exception nobody else can decide stays pending review", () => {
    expect(deriveExceptions({ ...base, exceptionRequested: true, hasOtherDecider: false }, "2026-12-23")).toContain("exception_pending_review");
    expect(deriveExceptions({ ...base, exceptionRequested: true, hasOtherDecider: true }, "2026-12-23")).not.toContain("exception_pending_review");
  });
});
describe("no self-bypass and immediate denial", () => {
  it("the requester and the owner can never decide; a non-manager can't either", () => {
    expect(canDecideException({ viewerId: "a", requesterId: "a", ownerId: "b", isManager: true }).allowed).toBe(false);
    expect(canDecideException({ viewerId: "b", requesterId: "a", ownerId: "b", isManager: true }).allowed).toBe(false);
    expect(canDecideException({ viewerId: "c", requesterId: "a", ownerId: "b", isManager: false }).allowed).toBe(false);
    expect(canDecideException({ viewerId: "c", requesterId: "a", ownerId: "b", isManager: true })).toEqual({ allowed: true });
  });
  it("an assignee loses the right the moment they are reassigned, deactivated or lose access", () => {
    expect(canActOnItem({ viewerId: "a", ownerId: "a", viewerEligible: true, isManager: false })).toBe(true);
    expect(canActOnItem({ viewerId: "a", ownerId: "b", viewerEligible: true, isManager: false })).toBe(false);
    expect(canActOnItem({ viewerId: "a", ownerId: "a", viewerEligible: false, isManager: false })).toBe(false);
    expect(canActOnItem({ viewerId: "a", ownerId: null, viewerEligible: true, isManager: false })).toBe(false);
    expect(canActOnItem({ viewerId: "m", ownerId: "a", viewerEligible: false, isManager: true })).toBe(false);
  });
  it("items with no usable owner or date are routed to management", () => {
    expect(routesToManagement(["owner_unavailable"])).toBe(true);
    expect(routesToManagement(["file_changed"])).toBe(false);
  });
});
describe("normalizeItem", () => {
  const raw = { id: "i1", scope_kind: "project", scope_id: "p1", category: "boq", label: "BOQ", status: "pending", health: "weird", due: "2026-12-01", revision: "4", owner_id: null, exceptions: ["bogus", "file_changed"], allowed: ["attach", "delete_everything"] };
  it("unknown health is never read as current, unknown codes and controls are dropped, overdue and no owner are never hidden", () => {
    const i = normalizeItem({ ...raw, today: "2026-12-23" });
    expect(i.health).toBe("unknown"); expect(i.revision).toBe(4);
    expect(i.allowed).toEqual(["attach"]);
    expect(i.exceptions).toEqual(["overdue", "no_owner", "file_changed"]);
  });
  it("an unknown status falls back to pending", () => { expect(normalizeItem({ ...raw, status: "done", today: "2026-12-23" }).status).toBe("pending"); });
});
describe("ordering and grouping", () => {
  const mk = (id: string, over: Partial<Fm2Item>): Fm2Item => ({ id, scope: "project", scopeId: "p", category: "boq", label: id, language: null, activationItemId: null, stage: "collect", ownerId: "u", ownerName: null, due: "2026-12-30", nextAction: null, status: "pending", health: "not_cloud", healthObservedAt: null, exceptions: [], allowed: [], revision: 1, ...over });
  it("serious exceptions first, then earliest due, stable", () => {
    const out = fm2SortItems([mk("c", {}), mk("a", { exceptions: ["overdue"] }), mk("b", { exceptions: ["exception_pending_review"] }), mk("d", { due: "2026-12-24" })]);
    expect(out.map((x) => x.id)).toEqual(["b", "a", "d", "c"]);
  });
  it("groups by activation, enquiry-level first", () => {
    const g = groupByActivation([mk("x", { activationItemId: "act2" }), mk("y", {}), mk("z", { activationItemId: "act1" })]);
    expect(g.map((x) => x.activationItemId)).toEqual([null, "act1", "act2"]);
  });
});
describe("reviewer notice", () => {
  it("says the submitted copy is unchanged, claims nothing about who changed the file, and is honest when the check could not be made", () => {
    const n = normalizeNotice({ state: "newer_observed", submitted_revision: "3", observed_revision: 4, observed_at: "2026-12-23T08:00:00Z" });
    expect(n).toEqual({ state: "newer_observed", submittedRevision: 3, observedRevision: 4, observedAt: "2026-12-23T08:00:00Z" });
    const t = reviewerNoticeText(n)!;
    expect(t).toMatch(/submitted copy; it is unchanged/);
    expect(t).not.toMatch(/prevent|verified|authored|deleted/i);
    expect(reviewerNoticeText(normalizeNotice({ state: "unavailable" }))).toMatch(/could not be made/);
    expect(reviewerNoticeText(normalizeNotice({ state: "same" }))).toBeNull();
    expect(normalizeNotice({ state: "???" }).state).toBe("unknown");
    expect(normalizeNotice(null).state).toBe("unknown");
  });
});
