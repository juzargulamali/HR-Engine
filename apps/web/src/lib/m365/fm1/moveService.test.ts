import { readAudiences } from "./access";
import { describe, expect, it } from "vitest";
import { ensureJobContainer, linkProjectToContainer } from "./containerService";
import { reconcileTransition, requiredConfirmations, runTransition } from "./moveService";
import { setupFm1 } from "./testkit";
import { CloudError } from "../types";
import type { Confirmation } from "./types";

// SIMULATED: in-memory drive (with permission inheritance) and an in-memory stand-in for the database functions. Fictional records only.
const OPP = { opportunityId: "opp-1", reference: "OPP-0042", title: "Al Noor Stand", year: 2027 };
const ALL: Confirmation = { activeEditing: true, linkedMedia: true, accessBoundary: true, documents: true };

async function ready() {
  const s = setupFm1(); await ensureJobContainer(s.ctx, OPP); s.fm.projectOpp.set("proj-1", "opp-1"); await linkProjectToContainer(s.ctx, "proj-1"); s.fm.win("opp-1");
  const cont = s.fm.byOpp("opp-1")!;
  // the owner-style setup: each child has its OWN audience (independent of the branch), the branches differ
  const enq = (await s.drive.getItem(cont.parentItemId!))!.parentId!;
  const sales = s.fm.binds.find((b) => b.scope === "enquiry")!.root, proj = s.fm.binds.find((b) => b.scope === "project")!.root;
  s.drive.setPermissions(sales, { entries: [{ kind: "group", id: "g-sales", roles: ["read", "write"] }] });
  s.drive.setPermissions(proj, { entries: [{ kind: "group", id: "g-pm", roles: ["read", "write"] }] });
  const plan = async (kind: "to_in_progress" | "to_completed" = "to_in_progress") => (await s.fm.transitionPlan(cont.id, kind));
  return { ...s, cont, sales, proj, enq, plan };
}
const where = async (s: Awaited<ReturnType<typeof ready>>) => (await s.drive.getItem(s.cont.itemId!))!;

describe("requiredConfirmations", () => {
  it("completion and return need every human check; the first move needs the boundary check; unchecked documents add one", () => {
    expect(requiredConfirmations({ kind: "to_in_progress", requires: [] }, false)).toEqual(["accessBoundary"]);
    expect(requiredConfirmations({ kind: "to_completed", requires: [] }, false)).toEqual(["accessBoundary", "activeEditing", "linkedMedia"]);
    expect(requiredConfirmations({ kind: "to_completed", requires: [] }, true)).toContain("documents");
    expect(requiredConfirmations({ kind: "return_to_in_progress", requires: ["documents"] }, false)).toContain("documents");
  });
});

describe("moving the job folder", () => {
  it("moves by id to Projects in Progress, keeps every id, finishes in the record, and a repeat does nothing", async () => {
    const s = await ready(); const t = await s.plan(); const before = s.cont.itemId;
    const r = await runTransition(s.mctx(), t.id, ALL);
    expect(r).toMatchObject({ ok: true, state: "moved" });
    const it = await where(s); expect(it.id).toBe(before); expect((await s.drive.getItem(it.parentId!))!.name).toBe("Projects in Progress");
    expect(s.cont.location).toBe("in_progress"); expect(s.cont.generation).toBe(1);
    expect((await s.drive.getItem(s.sales))!.parentId).toBe(s.cont.itemId); expect((await s.drive.getItem(s.proj))!.parentId).toBe(s.cont.itemId);
    expect(s.fm.binds.map((b) => b.pathKey)).toEqual(["Projects in Progress/OPP-0042 - Al Noor Stand/Sales", "Projects in Progress/OPP-0042 - Al Noor Stand/Project"]);
    const moves = s.drive.requests.filter((x) => x === "moveItem").length;
    expect(await runTransition(s.mctx(), t.id, ALL)).toMatchObject({ ok: true, state: "moved" });
    expect(s.drive.requests.filter((x) => x === "moveItem").length).toBe(moves);
  });
  it("refuses every unsafe start and writes nothing: flags off, boundary not attested, missing confirmations, no confirmation at all", async () => {
    const s = await ready(); const t = await s.plan();
    s.fm.flagsOn = { fm1: true, moves: false, boundaryValid: true };
    expect(await runTransition(s.mctx(), t.id, ALL)).toMatchObject({ ok: false, code: "off" });
    s.fm.flagsOn = { fm1: true, moves: true, boundaryValid: false };
    expect(await runTransition(s.mctx(), t.id, ALL)).toMatchObject({ ok: false, code: "boundary" });
    s.fm.flagsOn = { fm1: true, moves: true, boundaryValid: true };
    expect(await runTransition(s.mctx(), t.id, { ...ALL, accessBoundary: false })).toMatchObject({ ok: false, code: "not_allowed" });
    expect(await runTransition(s.mctx(), t.id, null)).toMatchObject({ ok: false, code: "not_allowed" });
    expect(s.drive.requests.filter((x) => x === "moveItem")).toHaveLength(0); expect((await where(s)).parentId).toBe(s.cont.parentItemId);
  });
  it("completion needs every human check, finished file work, and the documents gate (blocked refuses, unchecked needs the documents confirmation)", async () => {
    const s = await ready(); await runTransition(s.mctx(), (await s.plan()).id, ALL);
    const t = await s.fm.transitionPlan(s.cont.id, "to_completed");
    expect(await runTransition(s.mctx(), t.id, { ...ALL, linkedMedia: false })).toMatchObject({ ok: false, code: "not_allowed" });
    s.fm.openWork = { claims: 1, attempts: 0, submissions: 0, transfers: 0, transfersExpired: 0, total: 1 };
    expect(await runTransition(s.mctx(), t.id, ALL)).toMatchObject({ ok: false, code: "pending_work" });
    s.fm.openWork = { claims: 0, attempts: 0, submissions: 0, transfers: 0, transfersExpired: 0, total: 0 };
    s.fm.gate = { ...s.fm.gate, state: "blocked", unresolved: 2, open: 2, missing: 2 };
    expect(await runTransition(s.mctx(), t.id, ALL)).toMatchObject({ ok: false, code: "pending_work", message: expect.stringContaining("2 required documents are genuinely missing") });
    s.fm.gate = { ...s.fm.gate, state: "unchecked", unresolved: 0, reason: "unverified_files", unchecked: 1 };
    expect(await runTransition(s.mctx(), t.id, { ...ALL, documents: false })).toMatchObject({ ok: false, code: "not_allowed" });
    s.cont.projectId = null; expect(await runTransition(s.mctx(), t.id, ALL)).toMatchObject({ ok: false, code: "not_allowed" }); s.cont.projectId = "proj-1";
    expect(await runTransition(s.mctx(), t.id, ALL)).toMatchObject({ ok: true, state: "moved" });
    const it = await where(s); const yr = (await s.drive.getItem(it.parentId!))!; expect(yr.name).toBe("2027"); expect((await s.drive.getItem(yr.parentId!))!.name).toBe("Completed Projects");
    expect(s.cont.location).toBe("completed");
  });
  it("a lost reply after a successful move converges: reconcile finishes it, no second move is made", async () => {
    const s = await ready(); const t = await s.plan();
    s.drive.failNext({ op: "moveItem", kind: "timeout", times: 1, lostSuccess: true });
    const r = await runTransition(s.mctx(), t.id, ALL);
    expect(r).toMatchObject({ ok: true, state: "moved" }); expect(s.drive.requests.filter((x) => x === "moveItem")).toHaveLength(1);
    expect(s.cont.location).toBe("in_progress");
  });
  it("an interrupted move (nothing happened) stays recorded as moving; the retry reconciles from the real place and moves once; retry after success is a no-op", async () => {
    const s = await ready(); const t = await s.plan();
    s.drive.failNext({ op: "moveItem", kind: "throttled", times: 1 });
    const a = await runTransition(s.mctx(), t.id, ALL);
    expect(a).toMatchObject({ ok: false, state: "retry_later" }); expect(["moving", "confirmed"]).toContain(s.fm.trs.get(t.id)!.state); expect((await where(s)).parentId).toBe(s.cont.parentItemId);   // nothing moved; the database decides it may be tried again
    const b = await reconcileTransition(s.mctx(), t.id);
    expect(b).toMatchObject({ ok: true, state: "moved" }); expect(s.drive.requests.filter((x) => x === "moveItem")).toHaveLength(2);
    const c = await reconcileTransition(s.mctx(), t.id); expect(c).toMatchObject({ ok: true, state: "moved" }); expect(s.drive.requests.filter((x) => x === "moveItem")).toHaveLength(2);
  });
  it("a crash between 'moving' and the write (process died): the next call reads first and never moves blindly", async () => {
    const s = await ready(); const t = await s.plan(); await s.fm.transitionConfirm(t.id, ALL);
    const dest = await s.drive.ensureFolder("root", "Projects in Progress");
    const evid = await readAudiences(s.drive, [{ role: "source_parent", id: s.cont.parentItemId! }, { role: "destination_parent", id: dest.id }, { role: "container", id: s.cont.itemId! }, ...[...s.fm.binds].map((b) => ({ role: b.scope === "enquiry" ? "sales_root" : "project_root", id: b.root }) as never)]);
    await s.fm.recordAccessEvidence(s.cont.id, evid.readings);                                  // the server records the evidence before it begins (as runTransition does)
    await s.fm.transitionBegin(t.id, { parentItemId: dest.id, permFpBefore: "x" });
    await s.drive.moveItem(s.cont.itemId!, dest.id, {});                                       // the move happened, the process died before finishing
    const r = await runTransition(s.mctx(), t.id, null);
    expect(r.state === "moved" || r.state === "needs_review").toBe(true);                       // finished only if the permission evidence matches; never a second blind move
    expect(s.drive.requests.filter((x) => x === "moveItem")).toHaveLength(1);
  });
  it("visible access changed by the move (children inherited the branch audience) => needs review, nothing 'fixed'", async () => {
    const s = await ready(); const t = await s.plan();
    s.drive.clearPermissions(s.sales); s.drive.clearPermissions(s.proj);                    // children no longer have their own audience: they inherit from the branch
    const enqBranch = (await s.drive.getItem((await s.drive.getItem(s.cont.parentItemId!))!.parentId!))!;
    s.drive.setPermissions(enqBranch.id, { entries: [{ kind: "group", id: "g-enquiries", roles: ["read"] }] });
    const prog = await s.drive.ensureFolder("root", "Projects in Progress"); s.drive.setPermissions(prog.id, { entries: [{ kind: "group", id: "g-everyone", roles: ["read", "write"] }] });
    const r = await runTransition(s.mctx(), t.id, ALL);
    expect(r).toMatchObject({ ok: false, state: "needs_review" });
    expect(s.cont.state).toBe("needs_review"); expect(s.cont.location).toBe("enquiries");
  });
  it("permission read failing after the move: the move stays recorded as uncertain (file actions fail closed) and finishes on a later retry", async () => {
    const s = await ready(); const t = await s.plan();
    let reads = 0; const orig = s.drive.permissionsView.bind(s.drive);
    s.drive.permissionsView = async (id: string) => { if (s.drive.requests.includes("moveItem") && reads++ < 1) return { readable: false, complete: false, entries: [] }; return orig(id); };
    const a = await runTransition(s.mctx(), t.id, ALL);
    expect(a).toMatchObject({ ok: false, state: "retry_later" }); expect(s.fm.trs.get(t.id)!.state).toBe("moving");
    const b = await reconcileTransition(s.mctx(), t.id); expect(b).toMatchObject({ ok: true, state: "moved" });
  });
  it("unreadable, link-shared or unknown permissions BEFORE the move block it", async () => {
    for (const bad of [{ readable: false, entries: [] }, { entries: [{ kind: "link" as const, roles: ["read"] }] }, { entries: [{ kind: "unknown" as const, roles: [] }] }]) {
      const s = await ready(); const t = await s.plan(); s.drive.setPermissions(s.sales, bad as never);
      const r = await runTransition(s.mctx(), t.id, ALL); expect(r.ok).toBe(false); expect(["unreadable", "boundary"]).toContain(r.code);
      expect(s.drive.requests.filter((x) => x === "moveItem")).toHaveLength(0);
    }
  });
  it("a renamed, displaced or deleted job folder is never moved: distinct guidance and the record is flagged", async () => {
    const mk = async () => { const s = await ready(); return { s, t: await s.plan() }; };
    let { s, t } = await mk(); s.drive.rename(s.cont.itemId!, "Renamed"); let r = await runTransition(s.mctx(), t.id, ALL); expect(r).toMatchObject({ ok: false, code: "renamed" }); expect(s.cont.state).toBe("needs_review");
    ({ s, t } = await mk()); s.drive.move(s.cont.itemId!, (await s.drive.ensureFolder("root", "Elsewhere")).id); r = await runTransition(s.mctx(), t.id, ALL); expect(r).toMatchObject({ code: "displaced" });
    ({ s, t } = await mk()); s.drive.remove(s.cont.itemId!); r = await runTransition(s.mctx(), t.id, ALL); expect(r).toMatchObject({ code: "missing" });
    ({ s, t } = await mk()); s.drive.failNext({ op: "getItem", kind: "unavailable", times: 1 }); r = await runTransition(s.mctx(), t.id, ALL); expect(r).toMatchObject({ code: "unreadable" }); expect(s.cont.state).toBe("ready");
    ({ s, t } = await mk()); s.drive.remove(s.sales); r = await runTransition(s.mctx(), t.id, ALL); expect(r).toMatchObject({ code: "displaced" });
  });
  it("a review flag is tied to the version the move was checked against: a move that another caller completed (or a manager's change) is reported accurately and nothing is flagged or sent", async () => {
    // another caller completed the move after this caller read the transition: the folder is "elsewhere" only because it moved
    let s = await ready(); let t = await s.plan(); s.drive.move(s.cont.itemId!, (await s.drive.ensureFolder("root", "Elsewhere")).id);
    s.fm.beforeFlag = () => { s.cont.generation += 1; s.fm.trs.get(t.id)!.state = "moved_verified"; };
    expect(await runTransition(s.mctx(), t.id, ALL)).toMatchObject({ ok: true, state: "moved", message: "The job folder is already in its new place." });
    expect(s.cont.state).toBe("ready"); expect(s.drive.requests.filter((x) => x === "moveItem")).toHaveLength(0);
    // the recorded place was changed by a manager (same generation): neutral retry, never "moved outside the OS"
    s = await ready(); t = await s.plan(); s.drive.rename(s.cont.itemId!, "Renamed"); s.fm.beforeFlag = () => { s.cont.path = "Enquiries/2027/accepted"; };
    let r = await runTransition(s.mctx(), t.id, ALL); expect(r).toMatchObject({ ok: false, state: "retry_later", code: "retry" }); expect(s.cont.state).toBe("ready"); expect(s.drive.requests.filter((x) => x === "moveItem")).toHaveLength(0);
    // the container is held by a move in flight (another caller's, or this move's own): a safe wait, no claim about the folder, nothing sent
    s = await ready(); t = await s.plan(); s.drive.rename(s.cont.itemId!, "Renamed"); s.fm.beforeFlag = () => { s.cont.state = "moving"; };
    r = await runTransition(s.mctx(), t.id, ALL); expect(r).toMatchObject({ ok: false, state: "retry_later", code: "moving" }); expect(s.drive.requests.filter((x) => x === "moveItem")).toHaveLength(0);
    // the transition does not state its version: no write is attempted and the answer is a neutral retry
    s = await ready(); t = await s.plan(); s.drive.rename(s.cont.itemId!, "Renamed"); s.fm.trs.get(t.id)!.generation = null;
    r = await runTransition(s.mctx(), t.id, ALL); expect(r).toMatchObject({ ok: false, state: "retry_later" }); expect(s.fm.calls.filter((x) => x === "flag")).toHaveLength(0); expect(s.cont.state).toBe("ready");
    // a failed write is never read as flagged
    s = await ready(); t = await s.plan(); s.drive.rename(s.cont.itemId!, "Renamed"); s.fm.failNext.push({ fn: "flag", times: 1, code: "XX000", message: "database down" });
    r = await runTransition(s.mctx(), t.id, ALL); expect(r).toMatchObject({ ok: false, state: "retry_later" }); expect(s.cont.state).toBe("ready");
  });
  it("a destination that already holds that name is refused; a branch folder that is not the approved one is refused; nothing is written", async () => {
    let s = await ready(); let t = await s.plan();
    const prog = await s.drive.ensureFolder("root", "Projects in Progress"); await s.drive.ensureFolder(prog.id, "OPP-0042 - Al Noor Stand");
    expect(await runTransition(s.mctx(), t.id, ALL)).toMatchObject({ ok: false, code: "ambiguous" });
    s = await ready(); t = await s.plan();
    await runTransition(s.mctx(), t.id, ALL);                                                  // the job is now in Projects in Progress; Enquiries was recorded as approved earlier
    const approved = (await s.drive.ensureFolder("root", "Enquiries")).id; s.drive.rename(approved, "Old enquiries");   // someone renames it; a look-alike would be created
    const back = await s.fm.transitionPlan(s.cont.id, "return_to_enquiries");
    const r = await runTransition(s.mctx(), back.id, ALL); expect(r).toMatchObject({ ok: false, code: "displaced" });
    expect(s.drive.requests.filter((x) => x === "moveItem")).toHaveLength(1);
  });
  it("a job folder moved into the Protected area is never moved again", async () => {
    const s = await ready(); const t = await s.plan(); s.drive.move(s.cont.itemId!, s.drive.protectedRootId);
    expect(await runTransition(s.mctx(), t.id, ALL)).toMatchObject({ ok: false, code: "displaced" }); expect(s.drive.requests.filter((x) => x === "moveItem")).toHaveLength(0);
  });
  it("a port that cannot move refuses before anything is written", async () => {
    const s = await ready(); const t = await s.plan(); (s.drive as { moveItem?: unknown }).moveItem = undefined;
    expect(await runTransition(s.mctx(), t.id, ALL)).toMatchObject({ ok: false, code: "config" }); expect(s.fm.trs.get(t.id)!.state).toBe("planned");
  });
  it("a name taken at the destination at the last moment is a conflict: the folder stays put, recorded for review", async () => {
    const s = await ready(); const t = await s.plan();
    const orig = s.drive.moveItem.bind(s.drive);
    s.drive.moveItem = async (id, p, o) => { const prog = await s.drive.ensureFolder("root", "Projects in Progress"); await s.drive.ensureFolder(prog.id, "OPP-0042 - Al Noor Stand"); return orig(id, p, o); };
    const r = await runTransition(s.mctx(), t.id, ALL); expect(r.ok).toBe(false); expect(["ambiguous", "refused"].includes(r.code ?? "") || r.state === "refused").toBe(true);
    expect((await where(s)).parentId).not.toBe((await s.drive.ensureFolder("root", "Projects in Progress")).id);
  });
  it("cross-company: the store (database) refuses an actor from another company; the service writes nothing and moves nothing", async () => {
    const s = await ready(); const t = await s.plan();
    s.fm.failNext.push({ fn: "getTransition", code: "42501", times: 1 });                       // RLS/authority refusal surfaces as an error
    const r = await runTransition(s.mctx(), t.id, ALL).catch((e) => ({ ok: false, thrown: e as Error }));
    expect(r.ok).toBe(false);
    expect(s.drive.requests.filter((x) => x === "moveItem")).toHaveLength(0);
  });
  it("sales and project work stay usable: a failed or review state never changes where the workspaces point", async () => {
    const s = await ready(); const t = await s.plan(); s.drive.failNext({ op: "moveItem", kind: "throttled", times: 1 });
    await runTransition(s.mctx(), t.id, ALL);
    expect(s.fm.binds.map((b) => b.pathKey)).toEqual(["Enquiries/2027/OPP-0042 - Al Noor Stand/Sales", "Enquiries/2027/OPP-0042 - Al Noor Stand/Project"]);   // old evidence kept until verified
  });
  it("never leaks a token or temporary address: no result carries a URL", async () => {
    const s = await ready(); const t = await s.plan(); const r = await runTransition(s.mctx(), t.id, ALL);
    expect(JSON.stringify(r)).not.toMatch(/https?:|token|SECRET/i);
  });
  it("QA3: only the caller that took ownership sends the move; a follower finds the attempt open, reads by id and sends nothing", async () => {
    const s = await ready(); const t = await s.plan(); s.fm.youngAttempt = true;
    s.fm.byOpp("opp-1")!.state = "moving"; const tr = (s.fm as unknown as { trs: Map<string, { state: string; attempts: number }> }).trs.get(t.id)!; tr.state = "moving"; tr.attempts = 1;   // another request already began it
    const moves = s.drive.requests.filter((x) => x === "moveItem").length;
    const r = await runTransition(s.mctx(), t.id, ALL);
    expect(r).toMatchObject({ ok: false, state: "retry_later", code: "moving" });
    expect(s.drive.requests.filter((x) => x === "moveItem").length).toBe(moves);
    expect(tr.state).toBe("moving");
  });
  it("QA3: a database answer that says nothing about ownership is a follower, never an owner", async () => {
    const s = await ready(); const t = await s.plan(); const moves = () => s.drive.requests.filter((x) => x === "moveItem").length;
    const real = s.fm.transitionBegin.bind(s.fm); s.fm.transitionBegin = (async (...a: Parameters<typeof real>) => ({ ...(await real(...a)), tookOwnership: false })) as typeof real;
    s.fm.youngAttempt = true; await runTransition(s.mctx(), t.id, ALL); expect(moves()).toBe(0);
  });
  it("QA3: a database refusal that the documentation changed after confirming is a plain 'confirm again' stop with nothing moved", async () => {
    const s = await ready(); const t = await s.plan(); const moves = s.drive.requests.filter((x) => x === "moveItem").length;
    s.fm.failNext.push({ fn: "transitionBegin", code: "23514", times: 1, message: "The documentation check changed after this move was confirmed, so it needs re-confirmation" });
    const r = await runTransition(s.mctx(), t.id, ALL);
    expect(r).toMatchObject({ ok: false, code: "reconfirm", state: "refused" }); expect(r.message).toMatch(/confirm again/);
    expect(s.drive.requests.filter((x) => x === "moveItem").length).toBe(moves);
  });
  void CloudError;
});
