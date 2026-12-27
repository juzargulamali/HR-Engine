import { describe, expect, it } from "vitest";
import { diagnoseWorkspaceChain, ensureActivationFolders, ensureJobContainer, linkProjectToContainer, reconcileFlaggedContainer } from "./containerService";
import { CloudError } from "../types";
import { setupFm1 } from "./testkit";
import { PROJECT_SECTIONS } from "./templates";

// SIMULATED: in-memory drive and an in-memory stand-in for the database functions. No Microsoft service, no real data.
const OPP = { opportunityId: "opp-1", reference: "OPP-0042", title: "Al Noor: Stand", year: 2027 };
const confirmation = { activeEditing: true, linkedMedia: true, accessBoundary: true, documents: true };

async function names(drive: ReturnType<typeof setupFm1>["drive"], id: string) { const out: string[] = []; let cur: string | null = null; do { const p = await drive.listChildren(id, cur); out.push(...p.items.map((i) => i.name)); cur = p.nextCursor; } while (cur); return out.sort(); }

describe("enquiry job folder", () => {
  it("creates one folder under Enquiries / year / REF - name, binds the Sales child as the enquiry workspace, and a repeat converges on the same folder", async () => {
    const { drive, fm, ctx } = setupFm1();
    const a = await ensureJobContainer(ctx, OPP);
    expect(a).toMatchObject({ kind: "ready", created: true, path: "Enquiries/2027/OPP-0042 - Al Noor Stand" });
    const folderId = fm.byOpp("opp-1")!.itemId!;
    const b = await ensureJobContainer(ctx, OPP); const c = await ensureJobContainer(ctx, OPP);
    expect(b).toMatchObject({ kind: "ready", created: false }); expect(c.kind).toBe("ready");
    expect(fm.byOpp("opp-1")!.itemId).toBe(folderId); expect(fm.conts.size).toBe(1);
    expect(fm.binds).toHaveLength(1); expect(fm.binds[0]).toMatchObject({ scope: "enquiry", pathKey: "Enquiries/2027/OPP-0042 - Al Noor Stand/Sales" });
    const year = (await drive.getItem(folderId))!.parentId!;
    expect(await names(drive, year)).toEqual(["OPP-0042 - Al Noor Stand"]);
    expect(await names(drive, folderId)).toEqual(["Sales"]);
  });
  it("concurrent saves converge: two simultaneous prepares end with ONE folder and ONE workspace", async () => {
    const { drive, fm, ctx } = setupFm1();
    const [a, b] = await Promise.all([ensureJobContainer(ctx, OPP), ensureJobContainer(ctx, OPP)]);
    expect([a.kind, b.kind]).toEqual(["ready", "ready"]);
    expect(fm.conts.size).toBe(1); expect(fm.binds).toHaveLength(1);
    const year = (await drive.getItem(fm.byOpp("opp-1")!.itemId!))!.parentId!;
    expect((await names(drive, year)).length).toBe(1);
  });
  it("is off (and writes nothing, calls nothing) when the database says FM1 does not apply", async () => {
    const { drive, fm, ctx } = setupFm1(); fm.eligible = false;
    expect(await ensureJobContainer(ctx, OPP)).toEqual({ kind: "off" });
    expect(drive.requests).toEqual([]); expect(fm.conts.size).toBe(0);
  });
  it("an outage leaves the enquiry saved and the job pending; the retry after recovery creates it once", async () => {
    const { drive, fm, ctx } = setupFm1();
    drive.failNext({ op: "ensureFolder", kind: "unavailable", times: 1 });
    expect(await ensureJobContainer(ctx, OPP)).toMatchObject({ kind: "pending", code: "unreadable" });
    expect(fm.byOpp("opp-1")).toMatchObject({ state: "pending", lastError: "unavailable", attempts: 1 });
    expect((await ensureJobContainer(ctx, OPP)).kind).toBe("ready");
    expect(fm.conts.size).toBe(1); expect(fm.binds).toHaveLength(1);
  });
  it("a lost reply on the folder creation does not duplicate: the retry adopts the folder the lost reply created", async () => {
    const { drive, fm, ctx } = setupFm1();
    let lost = 0; const orig = drive.ensureFolder.bind(drive);
    drive.ensureFolder = async (p: string, name: string) => { const r = await orig(p, name); if (name.startsWith("OPP-") && lost++ === 0) throw new CloudError("timeout", "reply lost"); return r; };
    expect((await ensureJobContainer(ctx, OPP)).kind).toBe("pending");
    expect((await ensureJobContainer(ctx, OPP)).kind).toBe("ready");
    const year = (await drive.getItem(fm.byOpp("opp-1")!.itemId!))!.parentId!;
    expect(await names(drive, year)).toEqual(["OPP-0042 - Al Noor Stand"]); expect(fm.binds).toHaveLength(1);
  });
  it("refuses ambiguous same-reference folders: nothing adopted, nothing created, the job needs review", async () => {
    const { drive, fm, ctx } = setupFm1();
    const enq = await drive.ensureFolder("root", "Enquiries"); const y = await drive.ensureFolder(enq.id, "2027");
    await drive.ensureFolder(y.id, "OPP-0042 - Old name"); await drive.ensureFolder(y.id, "OPP-0042 - Other name");
    const r = await ensureJobContainer(ctx, OPP);
    expect(r).toMatchObject({ kind: "needs_review", code: "ambiguous" });
    expect(await names(drive, y.id)).toEqual(["OPP-0042 - Old name", "OPP-0042 - Other name"]); expect(fm.binds).toHaveLength(0);
  });
  it("adopts ONE existing look-alike only when it is empty or holds only Sales/Project; a folder with other content is never adopted", async () => {
    const a = setupFm1(); const enq = await a.drive.ensureFolder("root", "Enquiries"); const y = await a.drive.ensureFolder(enq.id, "2027");
    const old = await a.drive.ensureFolder(y.id, "OPP-0042 - Earlier title"); await a.drive.ensureFolder(old.id, "Sales");
    expect(await ensureJobContainer(a.ctx, OPP)).toMatchObject({ kind: "ready", path: "Enquiries/2027/OPP-0042 - Earlier title" });
    const b = setupFm1(); const e2 = await b.drive.ensureFolder("root", "Enquiries"); const y2 = await b.drive.ensureFolder(e2.id, "2027");
    const odd = await b.drive.ensureFolder(y2.id, "OPP-0042"); await b.drive.ensureFolder(odd.id, "Someone's notes");
    expect(await ensureJobContainer(b.ctx, OPP)).toMatchObject({ kind: "needs_review", code: "ambiguous" });
  });
  it("OPP-1 never matches OPP-10 (reference prefix is exact)", async () => {
    const { drive, ctx } = setupFm1(); const enq = await drive.ensureFolder("root", "Enquiries"); const y = await drive.ensureFolder(enq.id, "2027");
    await drive.ensureFolder(y.id, "OPP-0042X - other");
    expect((await ensureJobContainer(ctx, OPP)).kind).toBe("ready");
  });
  it("fails closed when the job folder cannot be proven unique (more pages than the bound)", async () => {
    const { drive, ctx } = setupFm1(); const enq = await drive.ensureFolder("root", "Enquiries"); const y = await drive.ensureFolder(enq.id, "2027");
    drive.pageSize = 1; for (let i = 0; i < 12; i++) await drive.ensureFolder(y.id, `Z${i}`);
    expect(await ensureJobContainer(ctx, OPP)).toMatchObject({ kind: "needs_review", code: "ambiguous" });
  });
  it("a recorded folder that was renamed, moved away or deleted is flagged, never recreated; forbidden and temporary reads are distinct and do not flag", async () => {
    const mk = async () => { const s = setupFm1(); await ensureJobContainer(s.ctx, OPP); return s; };
    let s = await mk(); s.drive.rename(s.fm.byOpp("opp-1")!.itemId!, "Renamed outside");
    expect(await ensureJobContainer(s.ctx, OPP)).toMatchObject({ kind: "needs_review", code: "renamed" }); expect(s.fm.byOpp("opp-1")!.state).toBe("needs_review");
    s = await mk(); const other = await s.drive.ensureFolder("root", "Elsewhere"); s.drive.move(s.fm.byOpp("opp-1")!.itemId!, other.id);
    expect(await ensureJobContainer(s.ctx, OPP)).toMatchObject({ kind: "needs_review", code: "displaced" });
    s = await mk(); s.drive.remove(s.fm.byOpp("opp-1")!.itemId!);
    expect(await ensureJobContainer(s.ctx, OPP)).toMatchObject({ kind: "needs_review", code: "missing" });
    s = await mk(); s.drive.failNext({ op: "getItem", kind: "timeout", times: 1 });
    expect(await ensureJobContainer(s.ctx, OPP)).toMatchObject({ kind: "pending", code: "unreadable" }); expect(s.fm.byOpp("opp-1")!.state).toBe("ready");
    expect(new Set([GUIDE("renamed"), GUIDE("displaced"), GUIDE("missing"), GUIDE("unreadable"), GUIDE("forbidden"), GUIDE("ambiguous")]).size).toBe(6);
  });
  it("a review flag is tied to the version that was checked: when the record changed since (another caller, a manager, a move in flight) nothing is flagged and nothing is claimed about the folder", async () => {
    const mk = async () => { const s = setupFm1(); await ensureJobContainer(s.ctx, OPP); s.drive.rename(s.fm.byOpp("opp-1")!.itemId!, "Renamed outside"); return s; };
    let s = await mk(); s.fm.beforeFlag = () => { s.fm.byOpp("opp-1")!.generation += 1; };                         // another caller completed a move in between
    expect(await ensureJobContainer(s.ctx, OPP)).toMatchObject({ kind: "pending", code: "retry" }); expect(s.fm.byOpp("opp-1")!.state).toBe("ready");
    s = await mk(); s.fm.beforeFlag = () => { s.fm.byOpp("opp-1")!.path = "Enquiries/2027/accepted by a manager"; };   // a manager accepted a new place (same generation)
    expect(await ensureJobContainer(s.ctx, OPP)).toMatchObject({ kind: "pending", code: "retry" }); expect(s.fm.byOpp("opp-1")!.state).toBe("ready");
    s = await mk(); s.fm.beforeFlag = () => { s.fm.byOpp("opp-1")!.state = "moving"; };                           // a move is in flight: a safe wait
    expect(await ensureJobContainer(s.ctx, OPP)).toMatchObject({ kind: "pending", code: "moving" });
    s = await mk(); s.fm.beforeFlag = () => { s.fm.byOpp("opp-1")!.state = "needs_review"; };                    // someone else already holds it for review
    expect(await ensureJobContainer(s.ctx, OPP)).toMatchObject({ kind: "needs_review" });
    // a failed write is never read as "flagged", and nothing falls back to an unguarded write
    s = await mk(); s.fm.failNext.push({ fn: "flag", times: 1, code: "XX000", message: "database down" });
    expect(await ensureJobContainer(s.ctx, OPP)).toMatchObject({ kind: "pending", code: "retry" }); expect(s.fm.byOpp("opp-1")!.state).toBe("ready"); expect(s.fm.calls.filter((x) => x === "flag")).toHaveLength(1);
    // a version part the database did not state is never filled in: no write is even attempted
    s = await mk(); const real = s.fm.begin.bind(s.fm); s.fm.begin = async (...a: Parameters<typeof real>) => { const r = await real(...a); return r ? { ...r, generation: null } : r; };
    expect(await ensureJobContainer(s.ctx, OPP)).toMatchObject({ kind: "pending", code: "retry" }); expect(s.fm.calls.filter((x) => x === "flag")).toHaveLength(0); expect(s.fm.byOpp("opp-1")!.state).toBe("ready");
  });
  it("a database that cannot be reached leaves a calm pending answer and touches no folder", async () => {
    const { drive, fm, ctx } = setupFm1(); fm.failNext.push({ fn: "begin", times: 1 });
    expect(await ensureJobContainer(ctx, OPP)).toMatchObject({ kind: "pending", code: "unreadable" }); expect(drive.requests).toEqual([]);
  });
});
const GUIDE = (c: string) => (await_guidance as Record<string, string>)[c]!;
import { GUIDANCE as await_guidance } from "./types";

describe("project acceptance joins the same job folder", () => {
  const prep = async () => { const s = setupFm1(); await ensureJobContainer(s.ctx, OPP); s.fm.projectOpp.set("proj-1", "opp-1"); return s; };
  it("creates Project + the eleven sections once, binds a DISTINCT workspace root, and retries never duplicate", async () => {
    const { drive, fm, ctx } = await prep();
    const a = await linkProjectToContainer(ctx, "proj-1"); const b = await linkProjectToContainer(ctx, "proj-1");
    expect(a).toMatchObject({ kind: "linked" }); expect(b.kind).toBe("linked");
    const cont = fm.byOpp("opp-1")!;
    expect(await names(drive, cont.itemId!)).toEqual(["Project", "Sales"]);
    const proj = fm.binds.find((x) => x.scope === "project")!;
    expect(await names(drive, proj.root)).toEqual([...PROJECT_SECTIONS].sort());
    expect(proj.root).not.toBe(fm.binds.find((x) => x.scope === "enquiry")!.root);
    expect(fm.binds.filter((x) => x.scope === "project")).toHaveLength(1);
    expect(proj.pathKey).toBe("Enquiries/2027/OPP-0042 - Al Noor Stand/Project");
  });
  it("no job folder for the enquiry = legacy (nothing touched); a job still pending waits without breaking the handover and without a legacy fallback", async () => {
    const s = setupFm1(); expect(await linkProjectToContainer(s.ctx, "proj-x")).toEqual({ kind: "legacy" }); expect(s.drive.requests).toEqual([]);
    const p = setupFm1(); p.drive.failNext({ op: "ensureFolder", kind: "unavailable", times: 1 }); await ensureJobContainer(p.ctx, OPP); p.fm.projectOpp.set("proj-1", "opp-1");
    expect(await linkProjectToContainer(p.ctx, "proj-1")).toMatchObject({ kind: "pending" }); expect(p.fm.binds).toHaveLength(0);
  });
  it("a project link whose observation went stale: nothing is flagged, a safe wait or a neutral retry is reported, and no Project child is created", async () => {
    let s = await prep(); s.drive.rename(s.fm.byOpp("opp-1")!.itemId!, "Renamed"); s.fm.beforeFlag = () => { s.fm.byOpp("opp-1")!.generation += 1; };
    expect(await linkProjectToContainer(s.ctx, "proj-1")).toMatchObject({ kind: "pending", code: "retry" }); expect(s.fm.byOpp("opp-1")!.state).toBe("ready");
    s = await prep(); s.drive.rename(s.fm.byOpp("opp-1")!.itemId!, "Renamed"); s.fm.beforeFlag = () => { s.fm.byOpp("opp-1")!.state = "moving"; };
    expect(await linkProjectToContainer(s.ctx, "proj-1")).toMatchObject({ kind: "pending", code: "moving" });
    expect(await names(s.drive, s.fm.byOpp("opp-1")!.itemId!)).toEqual(["Sales"]);
  });
  it("a job folder moved or renamed since is not trusted: review, no Project child created", async () => {
    const { drive, fm, ctx } = await prep(); drive.rename(fm.byOpp("opp-1")!.itemId!, "Renamed");
    expect(await linkProjectToContainer(ctx, "proj-1")).toMatchObject({ kind: "needs_review", code: "renamed" });
    expect(await names(drive, fm.byOpp("opp-1")!.itemId!)).toEqual(["Sales"]);
  });
  it("the distinct-root rule holds: the same folder can never be bound for two scopes", async () => {
    const { fm } = await prep(); const sales = fm.binds[0]!;
    await expect(fm.bindWorkspace(fm.byOpp("opp-1")!.id, "project", sales.root, "x")).rejects.toMatchObject({ code: "23505" });
  });
});

describe("activation folders", () => {
  const prep = async () => { const s = setupFm1(); await ensureJobContainer(s.ctx, OPP); s.fm.projectOpp.set("proj-1", "opp-1"); await linkProjectToContainer(s.ctx, "proj-1"); const b = s.fm.binds.find((x) => x.scope === "project")!; return { ...s, cid: s.fm.byOpp("opp-1")!.id, ws: { id: "w", driveRef: s.drive.driveId, rootItemId: b.root, pathKey: b.pathKey } }; };
  const A = { itemId: "act-1", title: "LED Wall", lines: [{ section: "content", description: "Moodboard (English)" }, { section: "content", description: "First draft (Arabic)" }, { section: "hardware", description: "Panel" }], languages: ["en", "ar"] as ("en" | "ar")[] };
  it("creates only the relevant folders; a repeat creates nothing new and changes nothing", async () => {
    const { drive, fm, ws, cid, ctx } = await prep();
    const a = await ensureActivationFolders(ctx, cid, ws, A); expect(a.ok).toBe(true); expect(a.created[0]).toBe("01 LED Wall");
    const folder = fm.acts.get("act-1")!.folderItemId;
    expect(await names(drive, folder)).toEqual(["Brief", "Drafts", "Hardware", "Inputs", "Moodboard"]);
    const before = drive.requests.filter((r) => r === "ensureFolder").length;
    const b = await ensureActivationFolders(ctx, cid, ws, A); expect(b).toMatchObject({ ok: true, created: [] });
    expect(fm.acts.size).toBe(1); expect(await names(drive, folder)).toEqual(["Brief", "Drafts", "Hardware", "Inputs", "Moodboard"]);
    expect(drive.requests.filter((r) => r === "ensureFolder").length).toBeGreaterThan(before);   // it re-proves, but creates nothing
  });
  it("a second activation gets its own number; removing a language keeps the folder and says so", async () => {
    const { drive, fm, ws, cid, ctx } = await prep();
    await ensureActivationFolders(ctx, cid, ws, A);
    const b = await ensureActivationFolders(ctx, cid, ws, { ...A, itemId: "act-2", title: "App", lines: [{ section: "apps", description: "x" }], languages: ["en"] });
    expect(b.created[0]).toBe("02 App");
    const c = await ensureActivationFolders(ctx, cid, ws, { ...A, languages: ["en"] });
    expect(c.ok).toBe(true); expect(c.kept).toEqual(expect.arrayContaining(["01 LED Wall/Drafts/AR"]));
    const dr = fm.acts.get("act-1")!.children.find((x) => x.name === "Drafts/AR")!;
    expect(await drive.getItem(dr.itemId)).not.toBeNull();                                   // never deleted
  });
  it("a renamed, displaced or deleted activation folder is flagged and never recreated over", async () => {
    const { drive, fm, ws, cid, ctx } = await prep(); await ensureActivationFolders(ctx, cid, ws, A);
    const id = fm.acts.get("act-1")!.folderItemId;
    drive.rename(id, "01 Renamed"); const r = await ensureActivationFolders(ctx, cid, ws, A);
    expect(r.ok).toBe(false); expect(r.flagged[0]!.reason).toMatch(/renamed/);
    drive.remove(id); const m = await ensureActivationFolders(ctx, cid, ws, A);
    expect(m.flagged[0]!.reason).toMatch(/missing/);
    const acts = (await drive.listChildren(ws.rootItemId, null)).items; void acts;
  });
  it("a different folder already using the next number is flagged ambiguous and nothing is created", async () => {
    const { drive, ws, cid, ctx } = await prep(); const acts = await drive.ensureFolder(ws.rootItemId, "Activations"); await drive.ensureFolder(acts.id, "01 Someone else");
    const r = await ensureActivationFolders(ctx, cid, ws, A); expect(r).toMatchObject({ ok: false, code: "ambiguous" });
    expect(await names(drive, acts.id)).toEqual(["01 Someone else"]);
  });
});

describe("reviewing a flagged folder and diagnosing a recorded chain", () => {
  it("accepts a renamed folder found by id only under an approved branch, records the confirmation, never touches the Protected area", async () => {
    const { drive, fm, ctx } = setupFm1(); await ensureJobContainer(ctx, OPP); const row = fm.byOpp("opp-1")!;
    drive.rename(row.itemId!, "OPP-0042 - New name"); await ensureJobContainer(ctx, OPP); expect(row.state).toBe("needs_review");
    const ok = await reconcileFlaggedContainer(ctx, { id: row.id, itemId: row.itemId }, confirmation);
    expect(ok.ok).toBe(true); expect(fm.reconciled[0]!.o).toMatchObject({ name: "OPP-0042 - New name", path: "Enquiries/2027/OPP-0042 - New name" });
    // moved out of the approved branches: refused
    const elsewhere = await drive.ensureFolder("root", "Random"); drive.move(row.itemId!, elsewhere.id);
    expect((await reconcileFlaggedContainer(ctx, { id: row.id, itemId: row.itemId }, confirmation)).ok).toBe(false);
    // into the Protected area: refused
    drive.move(row.itemId!, drive.protectedRootId); expect((await reconcileFlaggedContainer(ctx, { id: row.id, itemId: row.itemId }, confirmation)).ok).toBe(false);
  });
  it("diagnoseWorkspaceChain names the cause: intact, renamed, displaced, missing, unreadable", async () => {
    const { drive, fm, deps, ctx } = setupFm1(); await ensureJobContainer(ctx, OPP);
    const b = fm.binds[0]!; const ws = { id: "w", driveRef: drive.driveId, rootItemId: b.root, pathKey: b.pathKey };
    expect(await diagnoseWorkspaceChain(deps, ws)).toBeNull();
    drive.rename(fm.byOpp("opp-1")!.itemId!, "x"); expect(await diagnoseWorkspaceChain(deps, ws)).toBe("renamed");
    drive.rename(fm.byOpp("opp-1")!.itemId!, "OPP-0042 - Al Noor Stand");
    drive.move(fm.byOpp("opp-1")!.itemId!, (await drive.ensureFolder("root", "Other")).id); expect(await diagnoseWorkspaceChain(deps, ws)).toBe("displaced");
    drive.remove(b.root); expect(await diagnoseWorkspaceChain(deps, ws)).toBe("missing");
    drive.failNext({ op: "getItem", kind: "unavailable", times: 1 }); expect(await diagnoseWorkspaceChain(deps, ws)).toBe("unreadable");
    const denied = { ...deps, port: Object.create(drive, { getItem: { value: async () => { throw new CloudError("forbidden", "no"); } } }) };
    expect(await diagnoseWorkspaceChain(denied, ws)).toBe("forbidden");
  });
});
