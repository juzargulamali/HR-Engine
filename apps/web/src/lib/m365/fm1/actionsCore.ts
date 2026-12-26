import type { SupabaseClient } from "@supabase/supabase-js";
import { scopeOf, runtimeFor, type Scope } from "../context";
import type { Runtime } from "../runtime";
import { ConfigMismatch, IncompatibleScope, PermissionUnreadable } from "../store";
import { verifyWorkspaceRoot, type Deps, type Workspace } from "../service";
import { CloudError } from "../types";
import { diagnoseWorkspaceChain, ensureActivationFolders, ensureJobContainer, linkProjectToContainer, reconcileFlaggedContainer, type Fm1Ctx, type Outcome } from "./containerService";
import { jobFolderLabel, jobYear } from "./names";
import { directOpenAllowed } from "./access";
import { reconcileTransition, requiredConfirmations, runTransition, type MoveDeps } from "./moveService";
import { COMPAT_UNCERTAIN, createFm1Store, fm1Installation, functionAbsent, Fm1DbError, type ContainerRow, type Fm1Flags, type Fm1Store, type TransitionRow } from "./store";
import { GUIDANCE, type ActivationFoldersResult, type Confirmation, type Fm1Result, type FolderGuidanceCode, type JobFolderView, type MovePlanResult, type MoveRunResult, type TransitionKind } from "./types";

// The testable heart of the FM1 server actions (lib/actions/fm1Container.ts is a thin "use server" wrapper). ORDER IS THE SAFETY RULE, as in fileWorkspace.ts and crm-gate.ts:
//  (1) environment switches, (2) the pilot answer and the owner-approved configuration (database), (3) the company's cloud switch, (4) the FM1 switch (database), (5) this person's rights on THIS scope.
// Nothing touches the cloud before all five. A failed read is "could not load", never "off" and never "allowed". Nothing here returns or stores a token or a temporary address.
type Live = Exclude<Runtime, { off: true }>;
export type Env = { client: SupabaseClient; rt: Live; fm: Fm1Store; scope: Scope; actorId: string; flags: Fm1Flags; authority: "provision" | "task" | "read" };
export type Gated = { stop: Fm1Result & { silent?: boolean } } | { env: Env };
const RANK = { read: 1, task: 2, provision: 3 } as const;
const UNREADABLE = "Microsoft folder management could not be checked. Nothing was changed. Try again.";
export type EnvFactory = { fm?: (client: SupabaseClient, actorId: string) => Fm1Store };

export async function actorOf(client: SupabaseClient): Promise<string> { const { data } = await client.auth.getUser(); return data.user?.id ?? ""; }

/** The five answers, in order. `silent` = FM1 simply does not apply here (off / not installed / not this journey): the UI shows nothing new. */
export async function gateFm1(client: SupabaseClient, kind: "enquiry" | "project", scopeId: string, need: "read" | "provision", f: EnvFactory = {}): Promise<Gated> {
  const scope = await scopeOf(client, kind, scopeId);
  if (!scope) return { stop: { ok: false, message: "The record could not be loaded.", code: "unreadable" } };
  const rt = await runtimeFor(client, scope);
  if ("off" in rt) return { stop: { ok: false, message: rt.reason, code: "off", silent: true } };
  try {
    if (!(await rt.deps.store.isEnabled())) return { stop: { ok: false, message: GUIDANCE.off, code: "off", silent: true } };
    const on = await client.rpc("file_cloud_enabled", { p_kind: kind, p_scope: scopeId });
    if (on.error || (on.data !== true && on.data !== false)) return { stop: { ok: false, message: UNREADABLE, code: "unreadable" } };
    if (on.data !== true) return { stop: { ok: false, message: GUIDANCE.off, code: "off", silent: true } };
  } catch (e) {
    if (e instanceof ConfigMismatch) return { stop: { ok: false, message: GUIDANCE.config, code: "config" } };
    return { stop: { ok: false, message: e instanceof PermissionUnreadable ? e.message : UNREADABLE, code: "unreadable" } };
  }
  const actorId = await actorOf(client);
  const fm = f.fm ? f.fm(client, actorId) : createFm1Store({ db: client, admin: (await import("../context")).adminClient(), actorId });
  let flags: Fm1Flags;
  try { flags = await fm.flags(); } catch (e) {
    // QA3: "not installed" needs the database to say fm1_flags ITSELF is absent AND every other row 92 marker to be absent too (an established pre-92 schema). A failed nested dependency, a partial install or a stale
    // function cache is uncertain: nothing is created and no legacy route is taken on a guess.
    if (e instanceof Fm1DbError && functionAbsent({ code: e.code, detail: e.detail }, "fm1_flags") && (await fm1Installation(client)) === "absent") return { stop: { ok: false, message: GUIDANCE.off, code: "off", silent: true } };
    return { stop: { ok: false, message: e instanceof Fm1DbError && functionAbsent({ code: e.code, detail: e.detail }, "fm1_flags") ? COMPAT_UNCERTAIN : UNREADABLE, code: "unreadable" } };
  }
  if (!flags.fm1) return { stop: { ok: false, message: GUIDANCE.off, code: "off", silent: true } };
  let authority: "provision" | "task" | "read" | null;
  try { authority = (await rt.deps.store.authority?.(kind, scopeId, null)) ?? null; } catch { return { stop: { ok: false, message: UNREADABLE, code: "unreadable" } }; }
  if (!authority || RANK[authority] < RANK[need]) return { stop: { ok: false, message: need === "provision" ? "Only the person who manages this can prepare its job folder." : "You do not have access to this job folder.", code: "not_allowed" } };
  return { env: { client, rt, fm, scope, actorId, flags, authority } };
}

const ctxOf = (e: Env): Fm1Ctx => ({ deps: e.rt.deps, fm: e.fm, companyId: e.scope.companyId, tenant: e.rt.refs?.tenant ?? "", site: e.rt.refs?.site ?? "" });
const moveCtx = (e: Env): MoveDeps => ({ ...ctxOf(e), flags: e.flags });
const asResult = (o: Outcome): Fm1Result => o.kind === "ready" ? { ok: true, message: o.created ? "The job folder is ready." : "The job folder was already there." } : o.kind === "off" ? { ok: false, message: GUIDANCE.off, code: "off" } : { ok: false, message: o.message, code: o.code };

// ---------------------------------------------------------------------------------------------------------------------------------------------------------------------
// The view (ONE database call, no cloud call)
// ---------------------------------------------------------------------------------------------------------------------------------------------------------------------
const causeCode = (k: string | null | undefined): FolderGuidanceCode | null => k === "renamed" || k === "displaced" || k === "forbidden" || k === "ambiguous" || k === "config" ? k : k === "missing" || k === "not_found" ? "missing" : null;
export function guidanceFor(row: Pick<ContainerRow, "state" | "lastErrorKind">): string | undefined {
  const c = causeCode(row.lastErrorKind);
  if (row.state === "moving") return GUIDANCE.moving;
  if (row.state === "needs_review") return c ? GUIDANCE[c as keyof typeof GUIDANCE] : GUIDANCE.needs_review;
  if (row.state === "pending") return c ? GUIDANCE[c as keyof typeof GUIDANCE] : GUIDANCE.pending;
  return undefined;
}
export function transitionGuidance(t: NonNullable<ContainerRow["openTransition"]>): string {
  const c = causeCode(t.lastErrorKind);
  if (t.state === "needs_review") return c ? GUIDANCE[c as keyof typeof GUIDANCE] : GUIDANCE.needs_review;
  if (t.state === "moving") return `${GUIDANCE.moving} It can be tried again.`;
  if (t.state === "planned") return "Planned. Check the destination and risks, then confirm to move.";
  if (t.state === "confirmed") return "Confirmed. Ready to move.";
  return "";
}
export function viewOf(kind: "enquiry" | "project", row: ContainerRow, now = Date.now()): JobFolderView {
  const state = row.state === "retired" ? "needs_review" : row.state;
  const own = kind === "enquiry" ? row.salesWorkspaceId : row.projectWorkspaceId;
  const direct = row.boundaryValid && state === "ready" && !!own;
  const t = row.openTransition;
  return {
    mode: "container", state, location: row.location, path: row.path, containerId: row.id,
    canOpenDirect: direct, directBlockedReason: direct ? undefined : state !== "ready" ? (guidanceFor(row) ?? GUIDANCE.pending) : !row.boundaryValid ? GUIDANCE.boundary : !own ? GUIDANCE.pending : undefined,
    winConfirmed: row.winConfirmed, destination: row.destination ?? undefined, risks: row.risks,
    openTransition: t ? { id: t.id, kind: t.kind, state: t.state, attempts: t.attempts, guidance: transitionGuidance(t), confirmed: t.confirmed } : undefined,
    retry: state === "pending" ? { due: !row.nextAttemptAfter || Date.parse(row.nextAttemptAfter) <= now, at: row.nextAttemptAfter } : undefined,
    canPlan: row.canPlan && row.movesEnabled && row.boundaryValid && state === "ready" && (!t || t.state === "planned") && !!row.destination,   // a PLAN recorded at the win is what the person is about to confirm: the move dialog reads it back (planning is idempotent); a confirmed or running move has its own retry
    canConfirm: row.canConfirm && (state === "needs_review" || (!!t && (t.state === "planned" || t.state === "confirmed" || t.state === "moving"))),   // a manager reviews a flagged folder or confirms an open move
    guidance: guidanceFor(row),
    canPrepare: (kind === "project" || row.canPlan) && state === "ready" && !own,                                   // the job folder is ready but this record's own child folder is not bound yet (a project listed after acceptance, or a lost reply): one button prepares it
  };
}

export async function jobFolderView(client: SupabaseClient, kind: "enquiry" | "project", scopeId: string, f: EnvFactory = {}): Promise<JobFolderView> {
  const g = await gateFm1(client, kind, scopeId, "read", f);
  if ("stop" in g) return g.stop.silent ? { mode: "off" } : { mode: "failed", message: g.stop.message };
  try {
    const row = await g.env.fm.view(kind, scopeId);
    if (row) return viewOf(kind, row);
    // no job folder yet. A record with a genuine legacy workspace keeps it (nothing new is shown); a record WITHOUT any workspace that is listed for FM1 shows the one reachable action: Prepare job folder.
    const legacy = await g.env.rt.deps.store.getWorkspace(kind, scopeId);
    return legacy ? { mode: "legacy" } : { mode: "unprepared", canPrepare: g.env.authority === "provision" };
  } catch { return { mode: "failed", message: "The job folder could not be loaded. Nothing was changed." }; }
}

// ---------------------------------------------------------------------------------------------------------------------------------------------------------------------
// Enquiry job folder: create / retry
// ---------------------------------------------------------------------------------------------------------------------------------------------------------------------
async function opportunityFacts(client: SupabaseClient, scope: Scope): Promise<{ opportunityId: string; reference: string; title: string; year: number } | null> {
  const { data, error } = await client.from("crm_opportunities").select("reference, title, created_at, client_org_id").eq("id", scope.id).maybeSingle();
  if (error || !data) return null;
  // The end client's name (trusted CRM field). A client that cannot be read just now is simply left out of the name: the folder is then `<reference> - <title>`, never a failure and never the agency.
  let clientName: string | null = null;
  if (data.client_org_id) {
    const org = await client.from("crm_organisations").select("name, kind").eq("id", String(data.client_org_id)).maybeSingle();
    if (!org.error && org.data && org.data.kind !== "agency") clientName = String(org.data.name ?? "");
  }
  return { opportunityId: scope.id, reference: String(data.reference), title: jobFolderLabel({ client: clientName, title: String(data.title ?? "") }), year: jobYear(String(data.created_at)) };
}
/**
 * Prepare (or retry) the job folder of an enquiry. `handled` false = FM1 does not apply (legacy: the caller uses the normal working folder exactly as before). An enquiry that already has a legacy workspace
 * is never given a job folder. When FM1 applies there is NO fallback to the legacy route, whatever the outcome.
 */
export async function prepareEnquiryContainer(client: SupabaseClient, opportunityId: string, f: EnvFactory = {}): Promise<{ handled: boolean; result: Fm1Result }> {
  const g = await gateFm1(client, "enquiry", opportunityId, "provision", f);
  if ("stop" in g) return { handled: false, result: g.stop };
  const e = g.env;
  try {
    const existing = await e.fm.view("enquiry", opportunityId);
    if (existing && existing.state === "ready" && existing.salesWorkspaceId) return { handled: true, result: { ok: true, message: "The job folder was already there." } };   // converged: no cloud call at all
    if (!existing) {
      const legacy = await e.rt.deps.store.getWorkspace("enquiry", opportunityId);
      if (legacy) return { handled: false, result: { ok: false, message: "This enquiry uses the normal working folder.", code: "off" } };   // never re-home an existing workspace
    }
  } catch (err) { if (err instanceof IncompatibleScope) return { handled: false, result: { ok: false, message: err.message, code: "config" } }; return { handled: true, result: { ok: false, message: GUIDANCE.unreadable, code: "unreadable" } }; }
  const facts = await opportunityFacts(client, e.scope);
  if (!facts) return { handled: true, result: { ok: false, message: "The enquiry could not be loaded. Nothing was changed.", code: "unreadable" } };
  const o = await ensureJobContainer(ctxOf(e), facts);
  return { handled: o.kind !== "off", result: asResult(o) };
}

/** PM acceptance: join the project to the enquiry's job folder. `handled` false = no job folder for this enquiry (legacy route as today). */
export async function linkProject(client: SupabaseClient, projectId: string, f: EnvFactory = {}): Promise<{ handled: boolean; result: Fm1Result }> {
  const g = await gateFm1(client, "project", projectId, "provision", f);
  if ("stop" in g) return { handled: false, result: g.stop };
  const o = await linkProjectToContainer(ctxOf(g.env), projectId);
  if (o.kind === "legacy") return { handled: false, result: { ok: false, message: "This project uses the normal working folder.", code: "off" } };
  if (o.kind === "linked") return { handled: true, result: { ok: true, message: o.created ? "The project folder is ready inside the job folder." : "The project folder was already there." } };
  return { handled: true, result: { ok: false, message: o.message, code: o.code } };
}

/** The confirmed-win event: record the plan to Projects in Progress (database only, no cloud call, no move). Quiet: never affects the win. */
export async function planWinTransition(client: SupabaseClient, opportunityId: string, f: EnvFactory = {}): Promise<void> {
  const g = await gateFm1(client, "enquiry", opportunityId, "provision", f);
  if ("stop" in g || !g.env.flags.moves || !g.env.flags.boundaryValid) return;
  const row = await g.env.fm.view("enquiry", opportunityId).catch(() => null);
  if (!row || row.state !== "ready" || row.location !== "enquiries" || row.openTransition) return;
  await g.env.fm.transitionPlan(row.id, "to_in_progress").catch(() => undefined);
}

// ---------------------------------------------------------------------------------------------------------------------------------------------------------------------
// Activation folders
// ---------------------------------------------------------------------------------------------------------------------------------------------------------------------
export async function activationFolders(client: SupabaseClient, projectId: string, itemId: string, f: EnvFactory = {}): Promise<ActivationFoldersResult> {
  const g = await gateFm1(client, "project", projectId, "provision", f);
  if ("stop" in g) return { ...g.stop, created: [], kept: [], flagged: [] };
  const e = g.env;
  const row = await e.fm.view("project", projectId).catch(() => null);
  if (!row) return { ok: false, message: "This project uses the normal working folder, so activation folders are not made.", code: "off" };
  if (row.state !== "ready") return { ok: false, message: guidanceFor(row) ?? GUIDANCE.pending, code: row.state === "moving" ? "moving" : "needs_review" };
  let ws: Workspace | null;
  try { ws = await e.rt.deps.store.getWorkspace("project", projectId); } catch (err) { return { ok: false, message: err instanceof IncompatibleScope ? err.message : GUIDANCE.unreadable, code: "unreadable" }; }
  if (!ws) return { ok: false, message: "The project folder is not ready yet. Try again in a moment.", code: "retry" };
  const moved = await verifyWorkspaceRoot(e.rt.deps, ws);
  if (moved) { const why = await diagnoseWorkspaceChain(e.rt.deps, ws); return { ok: false, message: why ? GUIDANCE[why] : moved, code: why ?? "unreadable" }; }
  // the activation: read as the signed-in person; unconfirmed, removed or unreadable activations make nothing
  const item = await e.client.from("proj_dp_items").select("id, title, released_at, removed_at").eq("id", itemId).eq("project_id", projectId).maybeSingle();
  if (item.error) return { ok: false, message: "The activation could not be loaded. Nothing was changed.", code: "unreadable" };
  if (!item.data || item.data.removed_at) return { ok: false, message: "That activation could not be found.", code: "not_allowed" };
  const link = await e.client.from("proj_trk_scope_links").select("source_key").eq("project_id", projectId).eq("item_id", itemId).limit(1);
  if (link.error) return { ok: false, message: "The activation could not be loaded. Nothing was changed.", code: "unreadable" };
  if (!item.data.released_at && !(link.data ?? []).length) return { ok: false, message: "Confirm the activation in the Tracker first. Folders are made only for confirmed activations.", code: "not_allowed" };
  const [lines, langs] = await Promise.all([
    e.client.from("proj_dp_lines").select("section, description").eq("item_id", itemId).is("removed_at", null),
    e.client.from("proj_trk_item_langs").select("language, applicable").eq("item_id", itemId),
  ]);
  if (lines.error || langs.error) return { ok: false, message: "The activation could not be loaded. Nothing was changed.", code: "unreadable" };
  const languages = ((langs.data ?? []) as { language: string; applicable: boolean }[]).filter((l) => l.applicable && (l.language === "en" || l.language === "ar")).map((l) => l.language as "en" | "ar");
  const out = await ensureActivationFolders(ctxOf(e), row.id, ws, { itemId, title: String(item.data.title ?? ""), lines: ((lines.data ?? []) as { section: string; description: string }[]).map((l) => ({ section: String(l.section), description: String(l.description) })), languages });
  return { ok: out.ok, message: out.message, code: out.code, created: out.created, kept: out.kept, flagged: out.flagged };
}

// ---------------------------------------------------------------------------------------------------------------------------------------------------------------------
// Moves
// ---------------------------------------------------------------------------------------------------------------------------------------------------------------------
/** The scope THIS person can act through for a container: its project when there is one and they may, else its enquiry. The database re-checks authority inside every move function. */
async function gateForContainer(client: SupabaseClient, c: { opportunityId: string | null; projectId: string | null }, f: EnvFactory): Promise<Gated> {
  const tries: ["enquiry" | "project", string][] = [];
  if (c.projectId) tries.push(["project", c.projectId]);
  if (c.opportunityId) tries.push(["enquiry", c.opportunityId]);
  let last: Gated = { stop: { ok: false, message: "This job folder could not be found.", code: "not_allowed" } };
  for (const [k, id] of tries) { const g = await gateFm1(client, k, id, "read", f); if ("env" in g) return g; last = g; }
  return last;
}
const DENIED = { ok: false, message: "You do not have access to this job folder.", code: "not_allowed" as const };

export async function planMoveCore(client: SupabaseClient, containerId: string, kind: TransitionKind, f: EnvFactory = {}): Promise<MovePlanResult> {
  const probe = await readContainer(client, containerId, f); if (!probe) return DENIED;
  const g = await gateForContainer(client, probe.ids, f); if ("stop" in g) return g.stop;
  const e = g.env;
  if (!e.flags.moves) return { ok: false, message: "Moving job folders is not switched on here. Nothing was changed.", code: "off" };
  if (!e.flags.boundaryValid) return { ok: false, message: "The owner has not confirmed who can see these folders (or the confirmation is out of date), so job folders are not moved. Nothing was changed.", code: "boundary" };
  const row = probe.row;
  if (row.state === "moving") return { ok: false, message: GUIDANCE.moving, code: "moving" };
  if (row.state === "needs_review") return { ok: false, message: guidanceFor(row) ?? GUIDANCE.needs_review, code: "needs_review" };
  let t: TransitionRow;
  try { t = await e.fm.transitionPlan(containerId, kind); }
  catch (err) { return { ok: false, message: (err as Error).message.replace(/^[^:]*:\s*/, "") || "That move cannot be planned now.", code: "not_allowed" }; }
  const need = requiredConfirmations(t, false);
  return { ok: true, message: "Check the destination and risks, then confirm each check to move the folder.", plan: { transitionId: t.id, kind: t.kind, fromPath: t.fromPath, toPath: t.toPathIntended, risks: t.risks, requires: need, state: t.state } };
}

async function readContainer(client: SupabaseClient, containerId: string, f: EnvFactory): Promise<{ row: ContainerRow; ids: { opportunityId: string | null; projectId: string | null } } | null> {
  // the container is read AS the person (row level security): a stranger or another company gets nothing
  const fm = f.fm ? f.fm(client, "") : createFm1Store({ db: client, admin: null, actorId: "" });
  try { const row = await fm.get(containerId); return row ? { row, ids: { opportunityId: row.opportunityId, projectId: row.projectId } } : null; }
  catch { return null; }
}

const confSchema = (x: unknown): Confirmation | null => {
  const r = x as Record<string, unknown> | null; if (!r || typeof r !== "object") return null;
  const b = (k: string) => r[k] === true;
  const note = typeof r.note === "string" ? r.note.slice(0, 300) : undefined;
  return { activeEditing: b("activeEditing"), linkedMedia: b("linkedMedia"), accessBoundary: b("accessBoundary"), documents: b("documents"), ...(note ? { note } : {}) };
};
export { confSchema as parseConfirmation };

async function transitionEnv(client: SupabaseClient, transitionId: string, f: EnvFactory): Promise<{ env: Env } | { stop: MoveRunResult }> {
  const fm0 = f.fm ? f.fm(client, "") : createFm1Store({ db: client, admin: null, actorId: "" });
  let t: TransitionRow | null = null; let c: ContainerRow | null = null;
  try { t = await fm0.getTransition(transitionId); c = t ? await fm0.get(t.containerId) : null; } catch { return { stop: { ok: false, message: UNREADABLE, code: "unreadable", state: "refused" } }; }
  if (!t || !c) return { stop: { ...DENIED, state: "refused" } };
  const g = await gateForContainer(client, { opportunityId: c.opportunityId, projectId: c.projectId }, f);
  if ("stop" in g) return { stop: { ...g.stop, state: "refused" } };
  return { env: g.env };
}
export async function confirmAndRunMoveCore(client: SupabaseClient, transitionId: string, confirmation: Confirmation, f: EnvFactory = {}): Promise<MoveRunResult> {
  const r = await transitionEnv(client, transitionId, f); if ("stop" in r) return r.stop;
  return runTransition(moveCtx(r.env), transitionId, confirmation);
}
export async function retryMoveCore(client: SupabaseClient, transitionId: string, f: EnvFactory = {}): Promise<MoveRunResult> {
  const r = await transitionEnv(client, transitionId, f); if ("stop" in r) return r.stop;
  return reconcileTransition(moveCtx(r.env), transitionId);
}
export async function reconcileContainerCore(client: SupabaseClient, containerId: string, confirmation: Confirmation, f: EnvFactory = {}): Promise<Fm1Result> {
  const probe = await readContainer(client, containerId, f); if (!probe) return DENIED;
  const g = await gateForContainer(client, probe.ids, f); if ("stop" in g) return g.stop;
  const row = probe.row;
  if (!row.canConfirm) return { ok: false, message: "Only a manager can review a job folder.", code: "not_allowed" };
  if (row.state !== "needs_review") return { ok: false, message: "This job folder does not need a review.", code: "not_allowed" };
  if (!confirmation.accessBoundary) return { ok: false, message: "Please confirm that who can see this folder was checked. Nothing was changed.", code: "not_allowed" };
  return reconcileFlaggedContainer(ctxOf(g.env), { id: row.id, itemId: row.itemId }, confirmation);
}

// ---------------------------------------------------------------------------------------------------------------------------------------------------------------------
// Open folder (on demand, own scope only, nothing stored)
// ---------------------------------------------------------------------------------------------------------------------------------------------------------------------
export async function openFolderCore(client: SupabaseClient, kind: "enquiry" | "project", scopeId: string, f: EnvFactory = {}): Promise<Fm1Result & { webUrl?: string | null; legacy?: boolean }> {
  const g = await gateFm1(client, kind, scopeId, "read", f);
  if ("stop" in g) return g.stop.silent ? { ok: false, message: g.stop.message, code: "off", legacy: true } : g.stop;
  const e = g.env;
  let row: ContainerRow | null;
  try { row = await e.fm.view(kind, scopeId); } catch { return { ok: false, message: GUIDANCE.unreadable, code: "unreadable" }; }
  if (!row) return { ok: false, message: GUIDANCE.off, code: "off", legacy: true };           // no job folder: the caller uses the normal Open folder
  if (row.state !== "ready") return { ok: false, message: guidanceFor(row) ?? GUIDANCE.pending, code: row.state === "moving" ? "moving" : row.state === "needs_review" ? "needs_review" : "retry" };
  if (!e.flags.boundaryValid) return { ok: false, message: GUIDANCE.boundary, code: "boundary" };
  let ws: Workspace | null;
  try { ws = await e.rt.deps.store.getWorkspace(kind, scopeId); } catch (err) { return { ok: false, message: err instanceof IncompatibleScope ? err.message : GUIDANCE.unreadable, code: "unreadable" }; }
  if (!ws) return { ok: false, message: GUIDANCE.pending, code: "retry" };
  const moved = await verifyWorkspaceRoot(e.rt.deps, ws);
  if (moved) { const why = await diagnoseWorkspaceChain(e.rt.deps, ws); return { ok: false, message: why ? GUIDANCE[why] : moved, code: why ?? "unreadable" }; }
  const access = await directOpenAllowed(e.fm, e.rt.deps.port, { id: row.id, itemId: row.itemId }, kind, { rootItemId: ws.rootItemId });   // current, complete, owner-approved access evidence for the exact folders, before any address is returned
  if (!access.ok) return { ok: false, message: access.message, code: "boundary" };
  try { const root = await e.rt.deps.port.getItem(ws.rootItemId); return root?.webUrl ? { ok: true, message: "", webUrl: root.webUrl } : { ok: false, message: "The folder has no web address to open. Open it from Microsoft.", code: "unreadable" }; }
  catch (err) { return { ok: false, message: err instanceof CloudError && err.kind === "forbidden" ? GUIDANCE.forbidden : err instanceof CloudError && err.kind === "not_found" ? GUIDANCE.missing : GUIDANCE.unreadable, code: err instanceof CloudError && err.kind === "forbidden" ? "forbidden" : err instanceof CloudError && err.kind === "not_found" ? "missing" : "unreadable" }; }
}

// ---------------------------------------------------------------------------------------------------------------------------------------------------------------------
// Used by the existing gates: which route does a workspace take (a POSITIVE answer, never a guess)
// ---------------------------------------------------------------------------------------------------------------------------------------------------------------------
const COULD_NOT_CHECK = "The job folder could not be checked just now. Nothing was changed. Try again.";
/**
 * Where a workspace belongs, as the database says it. Exactly three answers:
 *   legacy      = the database POSITIVELY said so (`legacy`), or row 92 is positively ABSENT (the state function and every marker function reported absent by name: an established old schema): the old behaviour, unchanged.
 *   fm1         = a job-folder child with a state this app recognises (ready, moving, needs_review).
 *   unavailable = anything else: a failed call, no answer, an unrecognised or malformed state, a present function that fails. Work stops; nothing is created and no legacy route is taken on a guess.
 */
export type WorkspaceRoute = { kind: "legacy" } | { kind: "fm1"; state: "ready" | "moving" | "needs_review" } | { kind: "unavailable"; message: string };
export async function workspaceRoute(client: SupabaseClient, workspaceId: string): Promise<WorkspaceRoute> {
  try {
    const { data, error } = await client.rpc("fm1_container_state", { p_workspace: workspaceId });
    if (error) {
      // QA3: legacy only for an ESTABLISHED old schema: the database names fm1_container_state itself as absent AND every row 92 marker function is absent too. A failure inside the function (a missing nested
      // function), a partial installation and a stale function cache all leave row 92 at least partly present: unavailable, with a retry message, never the old route.
      if (functionAbsent(error as { code?: string; message?: string }, "fm1_container_state") && (await fm1Installation(client)) === "absent") return { kind: "legacy" };
      return { kind: "unavailable", message: functionAbsent(error as { code?: string; message?: string }, "fm1_container_state") ? COMPAT_UNCERTAIN : COULD_NOT_CHECK };
    }
    if (data === "legacy") return { kind: "legacy" };
    if (data === "ready" || data === "moving" || data === "needs_review") return { kind: "fm1", state: data };
    return { kind: "unavailable", message: COULD_NOT_CHECK };                                // null, empty or an unknown word is never "fine"
  } catch { return { kind: "unavailable", message: COULD_NOT_CHECK }; }
}

/** One database answer for a workspace about to be used by a file action. `null` = the file action may go on (legacy or a ready job folder). A sentence = it must stop (moving, needs review or uncertain). */
export async function containerBlock(client: SupabaseClient, workspaceId: string): Promise<string | null> {
  const r = await workspaceRoute(client, workspaceId);
  if (r.kind === "unavailable") return r.message;
  if (r.kind === "fm1") return r.state === "moving" ? GUIDANCE.moving : r.state === "needs_review" ? GUIDANCE.needs_review : null;
  return null;
}

/**
 * The explicit "Check now" reads a bounded number of folder pages. A job folder is prepared with a skeleton of empty section and activation folders, which would use up the ordinary budget before the
 * task folders (Work/<task>/<language>) are reached. ONLY a confirmed job-folder workspace gets the bigger budget; a legacy reply, a failed read or an unrecognised answer keeps the ordinary 20 pages.
 */
export const JOB_FOLDER_MAX_PAGES = 80;
export async function checkBudget(client: SupabaseClient, workspaceId: string, deps: Deps): Promise<Deps> {
  const r = await workspaceRoute(client, workspaceId);
  return r.kind === "fm1" ? { ...deps, maxPages: JOB_FOLDER_MAX_PAGES } : deps;
}

/**
 * A direct (Microsoft) address for a workspace. `null` = fine (a legacy workspace, exactly as before) or the address may be given because the database found CURRENT, COMPLETE, owner-approved access evidence for
 * the exact folders (the app reads who can open them first and records it; it never grants anything). A sentence = no direct address; the authorised in-app route stays available. A failed read stops.
 */
export async function directOpenBlock(client: SupabaseClient, deps: Deps, kind: "enquiry" | "project", scopeId: string, ws: { id: string; rootItemId: string }, f: EnvFactory = {}): Promise<string | null> {
  const r = await workspaceRoute(client, ws.id);
  if (r.kind === "legacy") return null;
  if (r.kind === "unavailable") return r.message;
  if (r.state === "moving") return GUIDANCE.moving;
  if (r.state === "needs_review") return GUIDANCE.needs_review;
  const fm = f.fm ? f.fm(client, await actorOf(client)) : createFm1Store({ db: client, admin: (await import("../context")).adminClient(), actorId: await actorOf(client) });
  let flags: Fm1Flags; let row: ContainerRow | null;
  try { flags = await fm.flags(); row = await fm.view(kind, scopeId); } catch { return COULD_NOT_CHECK; }
  if (!row) return COULD_NOT_CHECK;
  if (!flags.boundaryValid) return GUIDANCE.boundary;                                         // cheap refusals come first: no Microsoft read when the owner has not confirmed the site
  const d = await directOpenAllowed(fm, deps.port, { id: row.id, itemId: row.itemId }, kind, { rootItemId: ws.rootItemId });
  return d.ok ? null : d.message;
}

/**
 * The "prepare the working folder" button of a record. Three outcomes, never a guess:
 *   null = the OLD route (positively legacy: FM1 is off or not installed here, or this record already has a genuine legacy workspace). The caller runs the old route unchanged.
 *   { ok:false } = FM1 applies but cannot be confirmed or prepared just now: the person is told, and NO legacy workspace is created.
 *   { ok:true } = the one job folder (with this record's own child) is ready.
 * A record listed for FM1 later (after it was saved) with no workspace at all is prepared here as a job folder, never as a second legacy workspace.
 */
export async function routeOpenWorkspace(client: SupabaseClient, kind: "enquiry" | "project", scopeId: string, f: EnvFactory = {}): Promise<{ ok: boolean; message: string; path?: string } | null> {
  const g = await gateFm1(client, kind, scopeId, "provision", f);
  if ("stop" in g) return g.stop.silent ? null : { ok: false, message: g.stop.message };   // silent = positively off / not installed / not this journey; anything else is uncertain and creates nothing
  let row: ContainerRow | null;
  try { row = await g.env.fm.view(kind, scopeId); } catch { return { ok: false, message: GUIDANCE.unreadable }; }
  if (!row) {
    try { if (await g.env.rt.deps.store.getWorkspace(kind, scopeId)) return null; }          // a genuine legacy workspace is kept exactly as it is
    catch (err) { return { ok: false, message: err instanceof IncompatibleScope ? err.message : GUIDANCE.unreadable }; }
  }
  const r = kind === "enquiry" ? await prepareEnquiryContainer(client, scopeId, f) : await prepareProjectJob(client, scopeId, f);
  if (!r.handled && r.result.code === "off") return null;                                    // the database says this record has no job folder to join: the old route
  return { ok: r.result.ok, message: r.result.message, path: r.result.ok ? (await g.env.fm.view(kind, scopeId).catch(() => null))?.path : undefined };
}

/** A project's job folder: join the enquiry's (linkProject); when the enquiry has none yet and this person may start it, start it (one container) and join. */
export async function prepareProjectJob(client: SupabaseClient, projectId: string, f: EnvFactory = {}): Promise<{ handled: boolean; result: Fm1Result }> {
  const first = await linkProject(client, projectId, f);
  if (first.handled || first.result.code !== "off") return first;
  const { data } = await client.from("proj_projects").select("crm_opportunity_id").eq("id", projectId).maybeSingle();
  const opp = (data as { crm_opportunity_id?: string | null } | null)?.crm_opportunity_id;
  if (!opp) return first;
  const made = await prepareEnquiryContainer(client, opp, f);
  if (!made.handled || !made.result.ok) return made.result.code === "off" ? first : made;    // the database says the enquiry has no job folder to make: the old route. A person who may not start it is told so (never a legacy folder made on their behalf)
  return linkProject(client, projectId, f);
}

/** A database-only answer (no Microsoft call): may a direct address for this record's workspace be shown right now? True for a legacy workspace (as before); for a job folder only when the database holds current, complete, approved evidence. */
export async function directAddressAllowed(client: SupabaseClient, kind: "enquiry" | "project", scopeId: string, workspaceId: string, f: EnvFactory = {}): Promise<boolean> {
  const r = await workspaceRoute(client, workspaceId);
  if (r.kind === "legacy") return true;
  if (r.kind !== "fm1" || r.state !== "ready") return false;
  try {
    const fm = f.fm ? f.fm(client, "") : createFm1Store({ db: client, admin: null, actorId: "" });
    const row = await fm.view(kind, scopeId); if (!row) return false;
    const c = await fm.directOpenCheck(row.id, kind); return c?.allowed === true;
  } catch { return false; }
}
