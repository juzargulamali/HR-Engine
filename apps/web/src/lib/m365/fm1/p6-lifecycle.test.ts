import { describe, expect, it } from "vitest";
import { ensureJobContainer, linkProjectToContainer } from "./containerService";
import { runTransition } from "./moveService";
import { containerName, jobFolderLabel, NEUTRAL_JOB_LABEL } from "./names";
import { setupFm1 } from "./testkit";
import type { Confirmation } from "./types";

// SIMULATED: in-memory drive and an in-memory stand-in for the database functions. Fictional names only. Package 6: job folder names, the contracting company owning the job, folder identity through guarded
// moves and a reopen. A name is evidence recorded at creation; the Microsoft item id is the identity.
const ALL: Confirmation = { activeEditing: true, linkedMedia: true, accessBoundary: true, documents: true };
const facts = (ref: string, o: { client?: string | null; title?: string | null; year?: number; id?: string } = {}) => ({ opportunityId: o.id ?? `opp-${ref}`, reference: ref, title: jobFolderLabel({ client: o.client, title: o.title }), year: o.year ?? 2026 });
const listNames = async (s: ReturnType<typeof setupFm1>, id: string) => { const out: string[] = []; let cur: string | null = null; do { const p = await s.drive.listChildren(id, cur); out.push(...p.items.map((i) => i.name)); cur = p.nextCursor; } while (cur); return out; };

describe("job folder label (pure)", () => {
  it("client and event: `<reference> - <client> - <event>`", () => {
    expect(containerName("OPP-UAE-2026-0015", jobFolderLabel({ client: "RTA", title: "GITEX" }))).toBe("OPP-UAE-2026-0015 - RTA - GITEX");
  });
  it("a short standalone title is enough when the client or event is unavailable; no title and no client gives a neutral label", () => {
    expect(containerName("OPP-UAE-2026-0014", jobFolderLabel({ title: "Orchard Pavilion" }))).toBe("OPP-UAE-2026-0014 - Orchard Pavilion");
    expect(jobFolderLabel({ client: "RTA" })).toBe("RTA");
    expect(jobFolderLabel({ client: " ", title: "///" })).toBe(NEUTRAL_JOB_LABEL);
    expect(jobFolderLabel({})).toBe(NEUTRAL_JOB_LABEL);
  });
  it("keeps Arabic, removes unsafe characters, drops repeated words, caps lengths, and never ends in a dot or space", () => {
    expect(jobFolderLabel({ client: "هيئة الطرق", title: "معرض جيتكس" })).toBe("هيئة الطرق - معرض جيتكس");
    expect(jobFolderLabel({ client: 'RTA: "Dubai"', title: "GITEX / 2026 #1 %" })).toBe("RTA Dubai - GITEX 2026 1");
    expect(jobFolderLabel({ client: "RTA", title: "RTA GITEX GITEX stand" })).toBe("RTA - GITEX stand");
    const long = jobFolderLabel({ client: "C".repeat(80), title: "T".repeat(80) });
    expect(long.length).toBeLessThanOrEqual(60); expect(long).toBe(`${"C".repeat(24)} - ${"T".repeat(33)}`);
    expect(jobFolderLabel({ client: "RTA.", title: "Stand..  " })).toBe("RTA - Stand");
    expect(jobFolderLabel({ client: "a\u0000b", title: "x" })).toBe("ab - x");
  });
  it("the label is always acceptable to the database's own name rule (1 to 100 characters, no path, wildcard or control characters, no trailing dot)", () => {
    for (const l of [jobFolderLabel({ client: "A".repeat(99), title: "B".repeat(99) }), jobFolderLabel({ client: '<>:"/\\|?*', title: "%#" }), jobFolderLabel({ title: "  x  " })]) expect(/^[^/\\:*?"<>|#%\u0000-\u001f]{1,100}$/.test(l) && !/\.$/.test(l) && l === l.trim()).toBe(true);
  });
});

describe("new job folders", () => {
  it("a new enquiry gets Enquiries/<year>/<reference - client - event>/Sales; a duplicate prepare (retry, double click) converges on the same folder", async () => {
    const s = setupFm1(); const f = facts("OPP-UAE-2026-0015", { client: "RTA", title: "GITEX" });
    const a = await ensureJobContainer(s.ctx, f); const b = await ensureJobContainer(s.ctx, f);
    expect(a).toMatchObject({ kind: "ready", created: true, path: "Enquiries/2026/OPP-UAE-2026-0015 - RTA - GITEX" }); expect(b).toMatchObject({ kind: "ready", created: false });
    expect(s.fm.conts.size).toBe(1); expect(s.fm.binds).toHaveLength(1);
    expect(await listNames(s, s.fm.byOpp("opp-OPP-UAE-2026-0015")!.itemId!)).toEqual(["Sales"]);
  });
  it("TWO AGENCIES bidding for ONE job (same client and event, two enquiries) get two DISTINCT folders (the reference differs) and neither name carries an agency", async () => {
    const s = setupFm1();
    const x = await ensureJobContainer(s.ctx, facts("OPP-UAE-2026-0020", { client: "RTA", title: "GITEX" }));
    const y = await ensureJobContainer(s.ctx, facts("OPP-UAE-2026-0021", { client: "RTA", title: "GITEX" }));
    expect(x).toMatchObject({ kind: "ready", path: "Enquiries/2026/OPP-UAE-2026-0020 - RTA - GITEX" }); expect(y).toMatchObject({ kind: "ready", path: "Enquiries/2026/OPP-UAE-2026-0021 - RTA - GITEX" });
    expect(s.fm.conts.size).toBe(2); expect(new Set([...s.fm.conts.values()].map((c) => c.itemId)).size).toBe(2);
  });
  it("a direct client (no agency) and a title-only enquiry get a reference plus title; the pilot reference OPP-UAE-2026-0014 does not match 0015 or 00140", async () => {
    const s = setupFm1();
    expect(await ensureJobContainer(s.ctx, facts("OPP-UAE-2026-0014", { title: "Orchard Pavilion" }))).toMatchObject({ path: "Enquiries/2026/OPP-UAE-2026-0014 - Orchard Pavilion" });
    expect(await ensureJobContainer(s.ctx, facts("OPP-UAE-2026-0015", { client: "Orchard", title: "Pavilion" }))).toMatchObject({ kind: "ready", path: "Enquiries/2026/OPP-UAE-2026-0015 - Orchard - Pavilion" });
    expect(s.fm.conts.size).toBe(2);
  });
  it("the real pilot path Working/Sales/2026/OPP-UAE-2026-0014 is a different location: nothing is backfilled, renamed or duplicated when an enquiry that already has a workspace is listed", async () => {
    const s = setupFm1();
    const sales = await s.drive.ensureFolder("root", "Sales"); const y = await s.drive.ensureFolder(sales.id, "2026"); const pilot = await s.drive.ensureFolder(y.id, "OPP-UAE-2026-0014");
    const before = s.drive.requests.length;
    await ensureJobContainer(s.ctx, facts("OPP-UAE-2026-0099", { title: "Another job" }));
    const pilotKids = await listNames(s, pilot.id); expect(pilotKids).toEqual([]);
    expect((await s.drive.getItem(pilot.id))!.name).toBe("OPP-UAE-2026-0014"); expect((await s.drive.getItem(pilot.id))!.parentId).toBe(y.id);
    expect(s.drive.requests.slice(before).filter((r) => r === "moveItem" || r === "renameItem" || r === "deleteItem")).toEqual([]);
  });
  it("editing the title, the agency or the project number later never renames or moves the folder (the name is recorded when it is first prepared; a later prepare reuses it)", async () => {
    const s = setupFm1(); const id = "opp-x";
    const first = await ensureJobContainer(s.ctx, facts("OPP-UAE-2026-0030", { id, client: "RTA", title: "GITEX" }));
    const after = await ensureJobContainer(s.ctx, facts("OPP-UAE-2026-0030", { id, client: "RTA Group", title: "GITEX Future Stars 2026" }));
    expect(after).toMatchObject({ kind: "ready", created: false, path: (first as { path: string }).path }); expect(s.fm.conts.size).toBe(1);
    expect(s.drive.requests.filter((r) => r === "moveItem" || r === "renameItem")).toEqual([]);
  });
});

describe("the contracting company owns the job", () => {
  const sa = { id: "co-sa" };
  it("a UAE contract delivered in Riyadh stays ONE UAE job in the UAE library; the delivery country is not a folder, and nothing is created in the Saudi library", async () => {
    const uae = setupFm1(); uae.ctx.companyId = "co-uae"; const ksa = setupFm1(); ksa.ctx.companyId = sa.id;
    const job = await ensureJobContainer(uae.ctx, facts("OPP-UAE-2026-0040", { client: "Riyadh Season", title: "Boulevard stand" }));
    expect(job).toMatchObject({ kind: "ready", path: "Enquiries/2026/OPP-UAE-2026-0040 - Riyadh Season - Boulevard stand" });
    expect([...uae.fm.conts.values()].every((c) => c.opportunityId === "opp-OPP-UAE-2026-0040")).toBe(true);
    expect(ksa.drive.requests).toEqual([]); expect(ksa.fm.conts.size).toBe(0); expect(ksa.fm.calls).toEqual([]);
    expect(JSON.stringify(uae.drive.requests)).not.toMatch(/Saudi/i);
  });
  it("Poland (and any future company) uses the same template: the same names under its own library", async () => {
    const pl = setupFm1(); pl.ctx.companyId = "co-pl";
    const job = await ensureJobContainer(pl.ctx, facts("OPP-PL-2026-0003", { client: "Targi Warszawskie", title: "Stoisko Łódź" }));
    expect(job).toMatchObject({ kind: "ready", path: "Enquiries/2026/OPP-PL-2026-0003 - Targi Warszawskie - Stoisko Łódź" });
  });
});

describe("the same container through the lifecycle (identity is the item id)", () => {
  it("enquiry -> won -> Projects in Progress -> Completed Projects -> reopened: one item id, one name, the Sales and Project children move with it", async () => {
    const s = setupFm1(); const ref = "OPP-UAE-2026-0050";
    await ensureJobContainer(s.ctx, facts(ref, { id: "opp-1", client: "RTA", title: "GITEX" }));
    s.fm.projectOpp.set("proj-1", "opp-1"); await linkProjectToContainer(s.ctx, "proj-1"); s.fm.win("opp-1");
    const cont = s.fm.byOpp("opp-1")!; const id = cont.itemId!; const name = "OPP-UAE-2026-0050 - RTA - GITEX";
    const where = async () => (await s.drive.getItem(id))!;
    expect((await where()).name).toBe(name);
    await runTransition(s.mctx(), (await s.fm.transitionPlan(cont.id, "to_in_progress")).id, ALL);
    expect(cont.location).toBe("in_progress"); expect((await where()).name).toBe(name); expect((await s.drive.getItem((await where()).parentId!))!.name).toBe("Projects in Progress");
    await runTransition(s.mctx(), (await s.fm.transitionPlan(cont.id, "to_completed")).id, ALL);
    expect(cont.location).toBe("completed"); expect((await where()).id).toBe(id); expect((await where()).name).toBe(name);
    await runTransition(s.mctx(), (await s.fm.transitionPlan(cont.id, "return_to_in_progress")).id, ALL);
    expect(cont.location).toBe("in_progress"); expect((await where()).id).toBe(id); expect((await where()).name).toBe(name);
    expect(s.fm.conts.size).toBe(1); expect(s.fm.binds.map((b) => b.pathKey.split("/").slice(-2).join("/"))).toEqual([`${name}/Sales`, `${name}/Project`]);
    expect((await listNames(s, id)).sort()).toEqual(["Project", "Sales"]);
  });
});
