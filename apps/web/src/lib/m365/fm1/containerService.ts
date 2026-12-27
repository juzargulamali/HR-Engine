import { isValidChild, protectedApartFrom, proveAncestry, verifyRoots, type Deps, type Workspace } from "../service";
import { CloudError, type CloudItem } from "../types";
import { ACTIVATIONS_FOLDER, activationFolderName, activationPlan, PROJECT_SECTIONS, type ActivationLine } from "./templates";
import { BRANCH_NAMES, containerName, isContainerNameFor, PROJECT_CHILD, safeJobName, SALES_CHILD, type BranchKind } from "./names";
import { Fm1DbError, type FlagVersion, type Fm1Store } from "./store";
import { GUIDANCE, type FolderGuidanceCode } from "./types";

// Orchestration of the one job folder (FM1) over the cloud-file port and the OS records. Rules that hold for everything here:
//  - The caller has ALREADY validated actor, company, role, scope, record, pilot, environment, configuration and approved roots (the server action gate). Nothing here widens that.
//  - The database row is written BEFORE any cloud call (write-ahead intent), so repeated saves, concurrent users and lost replies converge on the same job.
//  - Identity is the Microsoft item id. A name is evidence. A folder that is not provably the right one is never adopted, moved, renamed or recreated over: it is flagged for a person.
//  - A cloud or database failure is an outcome with a distinct sentence, never a throw into the caller's business action.

export type Fm1Ctx = { deps: Deps; fm: Fm1Store; companyId: string; tenant: string; site: string };
export type Outcome =
  | { kind: "off" }
  | { kind: "ready"; containerId: string; path: string; created: boolean }
  | { kind: "pending"; containerId: string | null; code: FolderGuidanceCode; message: string }
  | { kind: "needs_review"; containerId: string; code: FolderGuidanceCode; message: string };

const MAX_LIST_PAGES = 10;
const guidance = (c: FolderGuidanceCode): string => GUIDANCE[c === "retry" ? "pending" : (c as keyof typeof GUIDANCE)] ?? GUIDANCE.pending;
class Stop extends Error { constructor(public code: FolderGuidanceCode, public mark: string) { super(code); } }

/** A failed cloud call as a cause: not_found = missing, forbidden = forbidden, anything else temporary = unreadable. */
export function causeOf(e: unknown): { code: FolderGuidanceCode; mark: string } {
  if (e instanceof Stop) return { code: e.code, mark: e.mark };
  if (e instanceof CloudError) return e.kind === "not_found" ? { code: "missing", mark: "not_found" } : e.kind === "forbidden" ? { code: "forbidden", mark: "forbidden" } : e.kind === "conflict" ? { code: "ambiguous", mark: "conflict" } : { code: "unreadable", mark: e.kind === "timeout" || e.kind === "throttled" ? e.kind : "unavailable" };
  if (e instanceof Fm1DbError) return { code: "unreadable", mark: "unavailable" };
  return { code: "unreadable", mark: "unavailable" };
}

/** The working root's real id (the configured "root" alias resolved), the folder every approved branch lives directly under. */
export async function workingRootId(d: Deps): Promise<string> {
  if (d.rootFolderId !== "root") return d.rootFolderId;
  const r = await d.port.getItem("root"); if (!r || !r.isFolder) throw new Stop("config", "config"); return r.id;
}

const lastSegment = (path: string) => path.split("/").filter(Boolean).pop() ?? "";

/** The approved branch folder, proved from the cloud's own answer every time it is used: a real folder, directly under the working root, with the approved name, in the verified drive. Recorded once with the database. */
export async function ensureBranch(c: Fm1Ctx, kind: BranchKind): Promise<CloudItem> {
  const root = await workingRootId(c.deps);
  const name = BRANCH_NAMES[kind];
  const b = await c.deps.port.ensureFolder(root, name);
  if (!isValidChild(c.deps, b, root, name)) throw new Stop("displaced", "conflict");
  try { await c.fm.recordBranch(c.companyId, kind, b.id, name, root, c.deps.driveId); }
  catch (e) { if (e instanceof Fm1DbError && e.refused) throw new Stop("displaced", "conflict"); throw e; }   // the database recorded a DIFFERENT folder for this branch: this one is not the approved one
  return b;
}
async function ensureChild(c: Fm1Ctx, parent: CloudItem | string, name: string): Promise<CloudItem> {
  const pid = typeof parent === "string" ? parent : parent.id;
  const x = await c.deps.port.ensureFolder(pid, name);
  if (!isValidChild(c.deps, x, pid, name)) throw new Stop("displaced", "conflict");
  return x;
}
async function listAll(c: Fm1Ctx, folderId: string): Promise<CloudItem[]> {
  const out: CloudItem[] = []; let cursor: string | null = null; let pages = 0;
  do {
    if (pages++ >= MAX_LIST_PAGES) throw new Stop("ambiguous", "ambiguous");                // could not prove uniqueness: fail closed
    const pg = await c.deps.port.listChildren(folderId, cursor); out.push(...pg.items); cursor = pg.nextCursor;
  } while (cursor);
  return out;
}

/**
 * Hold a READY job folder for review, but ONLY if it is still the exact recorded version the caller checked (the guarded database function). Every input is the caller's own observation: a missing part of the version is
 * never filled in, a failed write is never read as "flagged", and nothing falls back to an unguarded write. `changed` = the record is no longer that version, or is not ready: nothing was written, and the caller reads the current outcome.
 */
export type FlagAttempt = { kind: "flagged" } | { kind: "changed" } | { kind: "failed" };
export async function flagObservedFolder(c: Fm1Ctx, containerId: string, reason: "renamed" | "displaced" | "missing", v: { generation: number | null; itemId: string | null; parentItemId: string | null; path: string | null }): Promise<FlagAttempt> {
  if (v.generation === null || !v.itemId || !v.parentItemId || !v.path) return { kind: "failed" };
  try {
    const r = await c.fm.flagObserved(containerId, reason, { generation: v.generation, itemId: v.itemId, parentItemId: v.parentItemId, path: v.path } satisfies FlagVersion);
    return r.outcome === "flagged" ? { kind: "flagged" } : { kind: "changed" };
  } catch { return { kind: "failed" }; }
}

/** After a flag that did not land: what the authorised reader sees NOW, said accurately. An active move is a safe wait, another person's review is a review, anything else is a neutral retry (never a claim about where the folder is). */
async function afterUnflagged(c: Fm1Ctx, containerId: string): Promise<{ kind: "pending"; code: FolderGuidanceCode; message: string } | { kind: "needs_review"; code: FolderGuidanceCode; message: string }> {
  const cur = await c.fm.get(containerId).catch(() => null);
  if (cur?.state === "moving") return { kind: "pending", code: "moving", message: GUIDANCE.moving };
  if (cur?.state === "needs_review") return { kind: "needs_review", code: "needs_review", message: GUIDANCE.needs_review };
  return { kind: "pending", code: "retry", message: GUIDANCE.pending };
}
export { afterUnflagged };

export type Diagnosis = { ok: true; item: CloudItem } | { ok: false; code: "missing" | "forbidden" | "unreadable" | "renamed" | "displaced" };
/** Is this recorded folder still the one that was recorded: found by id, a real folder of the drive, under the recorded parent, with the recorded name? Distinct cause otherwise. */
export async function diagnoseContainer(c: Fm1Ctx, rec: { itemId: string; parentItemId: string | null; name: string }): Promise<Diagnosis> {
  let it: CloudItem | null;
  try { it = await c.deps.port.getItem(rec.itemId); } catch (e) { const k = causeOf(e).code; return { ok: false, code: k === "forbidden" ? "forbidden" : k === "missing" ? "missing" : "unreadable" }; }
  if (!it) return { ok: false, code: "missing" };
  if (it.id !== rec.itemId || !it.isFolder || it.isShortcut || it.driveId !== c.deps.driveId) return { ok: false, code: "displaced" };
  if (rec.parentItemId && it.parentId !== rec.parentItemId) return { ok: false, code: "displaced" };
  if (it.name !== rec.name) return { ok: false, code: "renamed" };
  return { ok: true, item: it };
}

/** Why a recorded workspace root is not where it was prepared: missing / forbidden / unreadable / renamed (same depth, a name differs) / displaced. Read only. Null when the whole recorded chain is intact. */
export async function diagnoseWorkspaceChain(d: Deps, ws: Workspace): Promise<"missing" | "forbidden" | "unreadable" | "renamed" | "displaced" | null> {
  const segs = ws.pathKey.split("/").filter(Boolean);
  try {
    let cur: CloudItem | null = await d.port.getItem(ws.rootItemId);
    if (!cur) return "missing";
    if (cur.id !== ws.rootItemId || !cur.isFolder || cur.isShortcut || cur.driveId !== d.driveId) return "displaced";
    const names: string[] = [];
    const rootId = d.rootFolderId === "root" ? ((await d.port.getItem("root"))?.id ?? "root") : d.rootFolderId;
    for (let hops = 0; hops < 16; hops++) {
      if (cur.id === rootId) { names.reverse(); if (names.length !== segs.length) return "displaced"; return names.every((n, i) => n === segs[i]) ? null : "renamed"; }
      names.push(cur.name);
      if (!cur.parentId) return "displaced";
      const p: CloudItem | null = await d.port.getItem(cur.parentId);
      if (!p) return "missing";                                                          // an ancestor (the job folder itself) is gone
      if (p.id !== cur.parentId || !p.isFolder || p.isShortcut || p.driveId !== d.driveId) return "displaced";
      cur = p;
    }
    return "displaced";
  } catch (e) { const k = causeOf(e).code; return k === "forbidden" ? "forbidden" : k === "missing" ? "missing" : "unreadable"; }
}

// ---------------------------------------------------------------------------------------------------------------------------------------------------------------------
// Enquiry job folder
// ---------------------------------------------------------------------------------------------------------------------------------------------------------------------
export type OpportunityFacts = { opportunityId: string; reference: string; title: string; year: number };

/** Prepare (or retry) the one job folder of an enquiry. Idempotent: the same enquiry never gets a second folder. */
export async function ensureJobContainer(c: Fm1Ctx, o: OpportunityFacts): Promise<Outcome> {
  let row;
  try { row = await c.fm.begin(o.opportunityId, o.year, safeJobName(o.title)); }
  catch (e) { return { kind: "pending", containerId: null, code: "unreadable", message: GUIDANCE.unreadable }; }   // the enquiry is saved either way; nothing was created
  if (!row) return { kind: "off" };                                                         // the database says FM1 does not apply: nothing was written, nothing is shown
  if (row.state === "needs_review") return { kind: "needs_review", containerId: row.id, code: "needs_review", message: GUIDANCE.needs_review };
  try {
    if (row.itemId && row.recordedPath) {
      const name = lastSegment(row.recordedPath);
      const dg = await diagnoseContainer(c, { itemId: row.itemId, parentItemId: row.recordedParentItemId, name });
      if (!dg.ok) {
        if (dg.code === "renamed" || dg.code === "displaced" || dg.code === "missing") {
          const f = await flagObservedFolder(c, row.id, dg.code, { generation: row.generation, itemId: row.itemId, parentItemId: row.recordedParentItemId, path: row.recordedPath });
          if (f.kind === "flagged") return { kind: "needs_review", containerId: row.id, code: dg.code, message: guidance(dg.code) };
          return { ...(await afterUnflagged(c, row.id)), containerId: row.id };           // the record changed since it was read (or the flag could not be written): the current state is read, nothing is claimed about the folder
        }
        return { kind: "pending", containerId: row.id, code: dg.code, message: guidance(dg.code) };
      }
      await finishSalesChild(c, row.id, dg.item, row.recordedPath);
      return { kind: "ready", containerId: row.id, path: row.recordedPath, created: false };
    }
    if (!row.attemptsDue) {
      // backoff not over: say so without touching the cloud (the person's button is enabled by the database when due)
      return { kind: "pending", containerId: row.id, code: "retry", message: GUIDANCE.pending };
    }
    const bad = await verifyRoots(c.deps); if (bad) throw new Stop("config", "config");
    const branch = await ensureBranch(c, "enquiries");
    const year = await ensureChild(c, branch, String(o.year));
    const wanted = row.intendedName || containerName(o.reference, o.title);                 // the database fixed the name (reference + safe title); a different spelling here would never be confirmed
    const kids = await listAll(c, year.id);
    const matches = kids.filter((k) => isContainerNameFor(o.reference, k.name) && !(k.isShortcut));
    let folder: CloudItem;
    if (matches.length === 0) folder = await ensureChild(c, year, wanted);
    else if (matches.length === 1 && matches[0]!.isFolder && matches[0]!.driveId === c.deps.driveId) {
      const m = matches[0]!;
      const inside = await listAll(c, m.id);
      if (!inside.every((x) => x.isFolder && (x.name === SALES_CHILD || x.name === PROJECT_CHILD))) throw new Stop("ambiguous", "ambiguous");   // a folder with other content is never adopted
      folder = m;
    } else throw new Stop("ambiguous", "ambiguous");
    if (folder.parentId !== year.id) throw new Stop("displaced", "conflict");
    const path = `${row.intendedParent || `${BRANCH_NAMES.enquiries}/${o.year}`}/${folder.name}`;
    await c.fm.confirm(row.id, { itemId: folder.id, parentItemId: year.id, path, tenant: c.tenant, site: c.site, drive: c.deps.driveId });
    await finishSalesChild(c, row.id, folder, path);
    return { kind: "ready", containerId: row.id, path, created: true };
  } catch (e) {
    const { code, mark } = causeOf(e);
    if (e instanceof Fm1DbError && e.code === "23505") return { kind: "needs_review", containerId: row.id, code: "ambiguous", message: GUIDANCE.ambiguous };
    await c.fm.markAttempt(row.id, mark).catch(() => undefined);                           // the attempt and its error KIND are recorded; the DB computes the backoff
    return code === "ambiguous" ? { kind: "needs_review", containerId: row.id, code, message: guidance(code) } : { kind: "pending", containerId: row.id, code, message: guidance(code) };
  }
}

async function finishSalesChild(c: Fm1Ctx, containerId: string, folder: CloudItem, path: string) {
  const sales = await ensureChild(c, folder, SALES_CHILD);
  await c.fm.bindWorkspace(containerId, "enquiry", sales.id, `${path}/${SALES_CHILD}`);
}

// ---------------------------------------------------------------------------------------------------------------------------------------------------------------------
// PM acceptance: the project joins the SAME job folder
// ---------------------------------------------------------------------------------------------------------------------------------------------------------------------
export type LinkOutcome = { kind: "legacy" } | { kind: "linked"; containerId: string; created: boolean } | { kind: "pending"; code: FolderGuidanceCode; message: string } | { kind: "needs_review"; code: FolderGuidanceCode; message: string };

/** Link the accepted project to the enquiry's job folder and prepare its Project area and sections. Repeats never create a second workspace or a second set of sections. */
export async function linkProjectToContainer(c: Fm1Ctx, projectId: string): Promise<LinkOutcome> {
  let link;
  try { link = await c.fm.linkProject(projectId); } catch (e) { return { kind: "pending", code: "unreadable", message: GUIDANCE.unreadable }; }
  if (!link) return { kind: "legacy" };                                                      // no job folder for this enquiry: the project keeps the old Projects/<year>/<ref> route
  if (link.state === "needs_review") return { kind: "needs_review", code: "needs_review", message: GUIDANCE.needs_review };
  if (link.state === "moving") return { kind: "pending", code: "moving", message: GUIDANCE.moving };
  if (link.state !== "ready" || !link.itemId || !link.path) return { kind: "pending", code: "retry", message: "The enquiry's job folder is not ready yet, so the project folder waits for it. The handover is not affected. Try again in a moment." };
  try {
    const dg = await diagnoseContainer(c, { itemId: link.itemId, parentItemId: link.parentItemId, name: lastSegment(link.path) });
    if (!dg.ok) {
      if (dg.code === "renamed" || dg.code === "displaced" || dg.code === "missing") {
        const f = await flagObservedFolder(c, link.containerId, dg.code, { generation: link.generation, itemId: link.itemId, parentItemId: link.parentItemId, path: link.path });
        if (f.kind === "flagged") return { kind: "needs_review", code: dg.code, message: guidance(dg.code) };
        return await afterUnflagged(c, link.containerId);
      }
      return { kind: "pending", code: dg.code, message: guidance(dg.code) };
    }
    const bad = await verifyRoots(c.deps); if (bad) throw new Stop("config", "config");
    const proj = await ensureChild(c, dg.item, PROJECT_CHILD);
    for (const s of PROJECT_SECTIONS) await ensureChild(c, proj, s);
    await c.fm.bindWorkspace(link.containerId, "project", proj.id, `${link.path}/${PROJECT_CHILD}`);
    return { kind: "linked", containerId: link.containerId, created: !link.projectWorkspaceId };
  } catch (e) { const { code } = causeOf(e); return { kind: "pending", code, message: guidance(code) }; }
}

// ---------------------------------------------------------------------------------------------------------------------------------------------------------------------
// Activation folders
// ---------------------------------------------------------------------------------------------------------------------------------------------------------------------
export type ActivationFacts = { itemId: string; title: string; lines: ActivationLine[]; languages: ("en" | "ar")[] };
export type ActivationOutcome = { ok: boolean; message: string; code?: FolderGuidanceCode; created: string[]; kept: string[]; flagged: { name: string; reason: string }[] };
const leadNumber = (n: string) => { const m = /^(\d+)\s/.exec(n); return m ? Number(m[1]) : 0; };

/** Create only the relevant folders of ONE confirmed activation under the project's Activations folder. Safe to repeat; never recreates over, moves or deletes existing content; ambiguity is flagged. */
export async function ensureActivationFolders(c: Fm1Ctx, containerId: string, projectWs: Workspace, a: ActivationFacts): Promise<ActivationOutcome> {
  const out: ActivationOutcome = { ok: true, message: "", created: [], kept: [], flagged: [] };
  try {
    const existing = await c.fm.activationFolders(containerId);
    const rec = existing.find((r) => r.itemId === a.itemId);
    const acts = await ensureChild(c, projectWs.rootItemId, ACTIVATIONS_FOLDER);
    let folder: CloudItem; let planName: string;
    if (rec) {
      const it = await c.deps.port.getItem(rec.folderItemId);
      if (!it) { out.flagged.push({ name: rec.name, reason: "The activation folder is missing. It was not recreated; a manager reviews it." }); out.ok = false; out.message = out.flagged[0]!.reason; return out; }
      if (it.id !== rec.folderItemId || !it.isFolder || it.isShortcut || it.driveId !== c.deps.driveId || it.parentId !== acts.id) { out.flagged.push({ name: rec.name, reason: "The activation folder is not where it was made. It was not touched; a manager reviews it." }); out.ok = false; out.message = out.flagged[0]!.reason; return out; }
      if (it.name !== rec.name) { out.flagged.push({ name: rec.name, reason: "The activation folder was renamed outside the OS. It was not touched; a manager reviews it." }); out.ok = false; out.message = out.flagged[0]!.reason; return out; }
      folder = it; planName = rec.name;
    } else {
      const ordinal = Math.max(0, ...existing.map((r) => leadNumber(r.name))) + 1;
      planName = activationFolderName(ordinal, a.title);
      const prefix = `${String(ordinal).padStart(2, "0")} `;
      const siblings = await listAll(c, acts.id);
      if (siblings.some((s) => s.name.startsWith(prefix) && s.name !== planName)) { out.ok = false; out.code = "ambiguous"; out.flagged.push({ name: planName, reason: "A different folder already uses this activation number. Nothing was created; a manager reviews it." }); out.message = out.flagged[0]!.reason; return out; }
      folder = await ensureChild(c, acts, planName);
      out.created.push(planName);
    }
    const plan = activationPlan({ ordinal: leadNumber(planName), title: a.title, lines: a.lines, languages: a.languages });
    const recorded: { name: string; itemId: string; parentName: string | null }[] = [];
    const have = new Set(rec?.children.map((x) => x.name) ?? []);
    for (const ch of plan.children) {
      const cf = await ensureChild(c, folder, ch.name); recorded.push({ name: ch.name, itemId: cf.id, parentName: null });
      if (!have.has(ch.name) && rec) out.created.push(`${planName}/${ch.name}`);
      for (const lang of ch.children) { const lf = await ensureChild(c, cf, lang); recorded.push({ name: `${ch.name}/${lang}`, itemId: lf.id, parentName: ch.name }); }
    }
    for (const old of rec?.children ?? []) if (!recorded.some((r) => r.name === old.name)) out.kept.push(`${planName}/${old.name}`);   // kept: no longer in the plan, never deleted
    await c.fm.recordActivationFolder(containerId, a.itemId, folder.id, planName, recorded);
    out.message = out.created.length ? "The activation folders are ready." : "The activation folders were already there.";
    return out;
  } catch (e) { const { code } = causeOf(e); return { ok: false, message: guidance(code), code, created: out.created, kept: out.kept, flagged: out.flagged }; }
}

// ---------------------------------------------------------------------------------------------------------------------------------------------------------------------
// Review of a flagged job folder
// ---------------------------------------------------------------------------------------------------------------------------------------------------------------------
/** A manager accepts an externally renamed or displaced job folder, found by ITS ID, only when it still lies under an approved branch of the verified working root and not in the Protected area. The old and new evidence are recorded by the database. */
export async function reconcileFlaggedContainer(c: Fm1Ctx, container: { id: string; itemId: string | null }, confirmation: import("./types").Confirmation): Promise<{ ok: boolean; message: string; code?: FolderGuidanceCode }> {
  if (!container.itemId) return { ok: false, message: GUIDANCE.needs_review, code: "not_allowed" as FolderGuidanceCode };
  try {
    const bad = await verifyRoots(c.deps); if (bad) return { ok: false, message: GUIDANCE.config, code: "config" };
    const it = await c.deps.port.getItem(container.itemId);
    if (!it) return { ok: false, message: GUIDANCE.missing, code: "missing" };
    if (it.id !== container.itemId || !it.isFolder || it.isShortcut || it.driveId !== c.deps.driveId || !it.parentId) return { ok: false, message: GUIDANCE.displaced, code: "displaced" };
    const root = await workingRootId(c.deps);
    const chain = await proveAncestry(c.deps, it);
    if (!chain || !chain.includes(root)) return { ok: false, message: GUIDANCE.displaced, code: "displaced" };
    const names: string[] = [];
    let cur: CloudItem = it;
    for (let i = 0; i < 16 && cur.id !== root; i++) { names.push(cur.name); const p: CloudItem | null = cur.parentId ? await c.deps.port.getItem(cur.parentId) : null; if (!p) return { ok: false, message: GUIDANCE.displaced, code: "displaced" }; cur = p; }
    names.reverse();
    const branchKind = (Object.keys(BRANCH_NAMES) as BranchKind[]).find((k) => BRANCH_NAMES[k] === names[0]);
    if (!branchKind || names.length < 2) return { ok: false, message: "The job folder is not under one of the approved folders (Enquiries, Projects in Progress, Completed Projects). Nothing was changed.", code: "displaced" };
    await ensureBranch(c, branchKind);                                                       // proves the first folder under the root is the approved branch (and records it)
    const apart = await protectedApartFrom(c.deps, it.id, chain, root); if (apart) return { ok: false, message: apart, code: "boundary" };
    await c.fm.containerReconcile(container.id, { found: true, itemId: it.id, parentItemId: it.parentId, name: it.name, path: names.join("/"), branchKind, chainOk: true, permReadable: true }, confirmation);
    return { ok: true, message: "The job folder was reviewed and accepted where it is now." };
  } catch (e) { const { code } = causeOf(e); return { ok: false, message: guidance(code), code }; }
}

export { proveAncestry };
