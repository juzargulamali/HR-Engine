import type { SupabaseClient } from "@supabase/supabase-js";
import type { Confirmation, Risk, TransitionKind } from "./types";

// The database side of FM1. Reads run as the signed-in person (the database decides what they may see); writes run through the service-role client with the VERIFIED actor, and the database
// re-checks authority, company, pilot and the cloud switch itself. No function here returns or stores a token or a temporary address (none are ever passed in).
type Raw = Record<string, any>;

export type Fm1Flags = { fm1: boolean; moves: boolean; boundaryValid: boolean };
export type ContainerRow = {
  id: string; state: "pending" | "ready" | "moving" | "needs_review" | "retired"; location: "enquiries" | "in_progress" | "completed"; generation: number; path: string; winConfirmed: boolean;
  opportunityId: string | null; projectId: string | null; itemId: string | null; parentItemId: string | null; attempts: number; nextAttemptAfter: string | null; lastErrorKind: string | null; salesWorkspaceId: string | null; projectWorkspaceId: string | null;
  boundaryValid: boolean; movesEnabled: boolean; canPlan: boolean; canConfirm: boolean; destination: { kind: TransitionKind; label: string } | null; risks: Risk[];
  openTransition: { id: string; kind: TransitionKind; state: string; attempts: number; lastErrorKind: string | null; fromPath: string; toPathIntended: string; confirmed: boolean } | null;
};
export type TransitionRow = {
  id: string; containerId: string; kind: TransitionKind; state: "planned" | "confirmed" | "moving" | "moved_verified" | "needs_review" | "cancelled"; attempts: number;
  fromParentItemId: string | null; fromName: string; fromPath: string; toParentItemId: string | null; toName: string; toPathIntended: string;
  toBranchKind: "enquiries" | "in_progress" | "completed"; toYear: number | null; requires: ("activeEditing" | "linkedMedia" | "accessBoundary" | "documents")[]; confirmed: boolean;
  containerItemId: string; salesItemId: string | null; projectItemId: string | null; permFpBefore: string | null; risks: Risk[];
  /** The job folder's generation when THIS move was planned (the version the move was checked against). null when the database did not say (an older build, or a person who may not act). */
  generation: number | null;
};
/** What `fm1_container_begin` answers: the write-ahead row and the name/path the DATABASE decided for the folder (reference + safe name, `Enquiries/<year>`); the server uses these, never its own spelling. */
export type BeginRow = { id: string; state: string; itemId: string | null; recordedPath: string | null; recordedParentItemId: string | null; /** The generation of the same locked read that gave the facts above. */ generation: number | null; attemptsDue: boolean; projectId: string | null; intendedName: string; intendedParent: string };
/** What the cloud showed about the job folder, as the database reconciles it. `found:false` + `errorKind` = the read failed or the item is gone; never contains a URL or token. */
export type Observed = { found: boolean; branchKind?: "enquiries" | "in_progress" | "completed"; errorKind?: "timeout" | "throttled" | "unavailable" | "forbidden" | "not_found"; itemId?: string; parentItemId?: string; name?: string; path?: string; chainOk?: boolean; permReadable?: boolean; permFpAfter?: string };
export type ReconcileAnswer = { state: string; action: "finished" | "retry" | "needs_review" | "wait" | "noop"; cause?: "missing" | "forbidden" | "unreadable" | "displaced" | "renamed" | "permissions" | "active" };
/** What `fm1_transition_begin` answers. `tookOwnership` is true ONLY for the caller that moved the transition from confirmed to moving: only that caller may send the move. A follower (`resumed` true) reconciles and never sends. */
export type BeganMove = { attempts: number; tookOwnership: boolean; resumed: boolean };
export type ActivationFolderRow = { itemId: string; folderItemId: string; name: string; state: string; children: { name: string; itemId: string }[] };
export type LinkRow = { containerId: string; state: string; itemId: string | null; parentItemId: string | null; path: string | null; projectWorkspaceId: string | null; /** The generation of the same locked read that gave the facts above. */ generation: number | null };
/** The recorded version a review flag is bound to: the facts the caller actually checked, with the generation that belongs to THEM (never a later read). */
export type FlagVersion = { generation: number; itemId: string; parentItemId: string; path: string };
/** The database's explicit answer: `flagged` (written), `stale` (the record is no longer the version that was checked: nothing written) or `not_ready` (not in the ready state: nothing written). */
export type FlagOutcome = { outcome: "flagged" | "stale" | "not_ready"; state: string | null };
export type OpenWork = { claims: number; attempts: number; submissions: number; transfers: number; transfersExpired: number; total: number };
/** The ONE documentation decision (`fm2_completion_gate`). `ok` = the database said clear. The counts keep missing, changed, unchecked, denied and could-not-read apart (they are never folded into one number). */
export type CompletionGate = {
  state: "ok" | "blocked" | "unchecked"; unresolved: number; reason: "no_requirements" | "unverified_files" | "off" | null;
  required: number; open: number; missing: number; changed: number; unchecked: number; denied: number; failedRead: number; exceptionsPending: number; optionalOpen: number;
};
export type AccessItem = { role: "source_parent" | "destination_parent" | "container" | "sales_root" | "project_root"; item_id: string; complete: boolean; inherits: boolean; inherits_from: string | null; audience_fp: string | null };
export type AccessRecorded = { recorded: number; drift: string[]; flagged: boolean };
export type DirectOpenCheck = { allowed: boolean; gaps: { role: string; code: string }[] };
export type TransferKind = "sales_request" | "sales_file" | "task_file" | "task_output" | "project_file" | "project_input";
export type TransferStarted = { tracked: boolean; id: string | null };

/** The seam the services run against. The real implementation is `createFm1Store`; tests use an in-memory one. */
export interface Fm1Store {
  view(kind: "enquiry" | "project", scopeId: string): Promise<ContainerRow | null>;
  get(containerId: string): Promise<ContainerRow | null>;
  getTransition(transitionId: string): Promise<TransitionRow | null>;
  flags(): Promise<Fm1Flags>;
  openFileWork(containerId: string): Promise<OpenWork>;
  recordAccessEvidence(containerId: string, items: AccessItem[]): Promise<AccessRecorded>;
  directOpenCheck(containerId: string, kind: "container" | "enquiry" | "project"): Promise<DirectOpenCheck | null>;
  transferStart(scopeKind: "enquiry" | "project", scopeId: string, itemKind: TransferKind, itemRef: string | null, key: string, expiresAt: string | null): Promise<TransferStarted>;
  transferFinish(transferId: string): Promise<void>;
  transferCancel(transferId: string, reason: string): Promise<void>;
  /** After Microsoft issued the upload session: report its own expiry (never the address). null = the session gave none: the transfer stays unresolved and keeps counting. */
  transferTrack(transferId: string, expiresAt: string | null): Promise<void>;
  completionGate(projectId: string): Promise<CompletionGate>;
  activationFolders(containerId: string): Promise<ActivationFolderRow[]>;
  begin(opportunityId: string, year: number, name: string): Promise<BeginRow | null>;
  confirm(containerId: string, c: { itemId: string; parentItemId: string; path: string; tenant: string; site: string; drive: string }): Promise<void>;
  markAttempt(containerId: string, error: string): Promise<void>;
  /** Hold a READY job folder for review ONLY if it is still the exact recorded version that was checked. Never an unguarded write: a stale or not-ready answer writes nothing. */
  flagObserved(containerId: string, reason: "renamed" | "displaced" | "missing", v: FlagVersion): Promise<FlagOutcome>;
  recordBranch(companyId: string, kind: string, itemId: string, name: string, parentId: string, drive: string): Promise<void>;
  bindWorkspace(containerId: string, scopeKind: "enquiry" | "project", rootItemId: string, pathKey: string): Promise<void>;
  linkProject(projectId: string): Promise<LinkRow | null>;
  transitionPlan(containerId: string, kind: TransitionKind): Promise<TransitionRow>;
  transitionConfirm(transitionId: string, c: Confirmation): Promise<void>;
  transitionBegin(transitionId: string, dest: { parentItemId: string; permFpBefore: string }): Promise<BeganMove>;
  transitionFinish(transitionId: string, o: Observed): Promise<{ state: string }>;
  /** `asOwner` true ONLY for the caller that took ownership of the attempt, after its own send ended (it may put a folder still at its old place back to confirmed at once). Anyone else leaves a young open attempt alone. */
  transitionReconcile(transitionId: string, o: Observed, asOwner?: boolean): Promise<ReconcileAnswer>;
  transitionCancel(transitionId: string, reason: string): Promise<void>;
  containerReconcile(containerId: string, o: Observed, c: Confirmation): Promise<void>;
  recordActivationFolder(containerId: string, itemId: string, folderItemId: string, name: string, children: { name: string; itemId: string; parentName: string | null }[]): Promise<void>;
}

/** The database refused or could not answer. `code` is the Postgres SQLSTATE when there is one. */
export class Fm1DbError extends Error { constructor(what: string, public code: string | null, public refused: boolean, /** The database's own words (never merged with the called function's name, so a nested failure cannot be mistaken for the top-level function being absent). */ public detail: string = "") { super(`${what}${refused ? "" : " (could not load)"}`); } }
/**
 * QA3: a function is ABSENT only when the database says so about THAT function by name (SQLSTATE 42883 or PostgREST PGRST202 naming it). A failure naming another function (a nested dependency of a function that
 * exists) is a failed dependency, never "absent". A bare code with no name proves nothing.
 */
export const functionAbsent = (e: { code?: string | null; message?: string; detail?: string } | null | undefined, fn: string): boolean =>
  !!e && (e.code === "42883" || e.code === "PGRST202") && new RegExp(`(^|[^a-z0-9_])(public\\.)?${fn}([^a-z0-9_]|$)`, "i").test(e.detail || e.message || "");
export type Installation = "absent" | "present" | "uncertain";
/** The deployment's own statement that the database has not had row 92 applied (the only evidence of a pre-92 schema that is independent of the schema cache). */
export const pre92Declared = (): boolean => process.env.FM1_SCHEMA_PRE92 === "1";
/** The sentence shown when the app cannot tell an older database from a stale or partial one. */
export const COMPAT_UNCERTAIN = "The job folder could not be checked. If this environment has not had the folder update installed yet, the owner must declare that (FM1_SCHEMA_PRE92=1) so the normal working folder is used; otherwise try again shortly.";
const MARKERS = ["fm1_flags", "fm2_flags"] as const;
/**
 * QA3: is row 92 positively ABSENT (an established pre-92 schema)? Every row 92 marker function must be reported absent BY NAME. Any other answer (data, a permission error, a nested failure, any error that is not
 * "this marker is absent") means row 92 is at least partly there: "present". A probe that could not be made is "uncertain". Only "absent" may take the old (legacy) route.
 */
export async function fm1Installation(client: { rpc: (fn: string, args?: Record<string, unknown>) => PromiseLike<{ error?: { code?: string; message?: string } | null }> }): Promise<Installation> {
  // QA4: a database that has NOT had row 92 applied and one whose function list is merely stale (or half installed) give the SAME answer (the function is "not found in the schema cache"). No further read of that same
  // cache can tell them apart, so the old route needs a positive statement from OUTSIDE the cache: the deployment declares that row 92 is not installed (FM1_SCHEMA_PRE92=1, removed when row 92 is installed).
  // Without it the answer is "uncertain" and nothing legacy is created, opened or uploaded. No probe is made then (no extra calls).
  if (!pre92Declared()) return "uncertain";
  try {
    for (const fn of MARKERS) { const r = await client.rpc(fn, {}); if (!r.error || !functionAbsent(r.error, fn)) return "present"; }
    return "absent";
  } catch { return "uncertain"; }
}
/** True when the FM1 functions are not installed at all (row 92 absent): the caller behaves exactly as before. */
export const isNotInstalled = (e: { code?: string | null; message?: string } | null | undefined): boolean =>
  !!e && (e.code === "42883" || e.code === "PGRST202" || /could not find the function public\.fm[12]_|function (public\.)?fm[12]_[a-z_]+\([^)]*\) does not exist/i.test(e.message ?? ""));   // ONLY a missing fm1_/fm2_ function: a present function that fails (a missing table or column, a bug) is a failed dependency, never "not installed"

const risks = (a: unknown): Risk[] => (Array.isArray(a) ? a : []).map((r: Raw) => ({ code: String(r.code ?? ""), text: String(r.text ?? "") }));
const nz = (x: unknown): string | null => (x === null || x === undefined ? null : String(x));
/** A version number the database stated, or null: a missing or malformed number is never read as 0. */
const num = (x: unknown): number | null => (typeof x === "number" && Number.isInteger(x) && x >= 0 ? x : null);
const STATES = new Set(["pending", "ready", "moving", "needs_review", "retired"]);
const LOCATIONS = new Set(["enquiries", "in_progress", "completed"]);
export const mapContainer = (j: Raw): ContainerRow => {
  if (!STATES.has(String(j.state)) || !LOCATIONS.has(String(j.location))) throw new Fm1DbError("fm1_container_view: the job folder state is not one this app recognises", null, false);   // a malformed state is never treated as work that may proceed
  const t = j.open_transition as Raw | null | undefined;
  return {
    id: String(j.id), state: j.state, location: j.location, generation: Number(j.generation ?? 0), path: String(j.path ?? ""), winConfirmed: j.win_confirmed === true, opportunityId: nz(j.opportunity_id), projectId: nz(j.project_id), itemId: nz(j.item_id), parentItemId: nz(j.parent_item_id), attempts: Number(j.attempts ?? 0),
    nextAttemptAfter: nz(j.next_attempt_after), lastErrorKind: nz(j.last_error_kind), salesWorkspaceId: nz(j.sales_workspace_id), projectWorkspaceId: nz(j.project_workspace_id), boundaryValid: j.boundary_valid === true, movesEnabled: j.moves_enabled === true,
    canPlan: j.can_plan === true, canConfirm: (j.can_confirm ?? j.can_plan) === true,
    destination: j.destination && typeof j.destination === "object" ? { kind: j.destination.kind, label: String(j.destination.label ?? "") } : j.destination && j.planned_kind ? { kind: j.planned_kind, label: `Move to ${String(j.destination)}` } : null, risks: risks(j.risks),
    openTransition: t ? { id: String(t.id), kind: t.kind, state: String(t.state), attempts: Number(t.attempts ?? 0), lastErrorKind: nz(t.last_error_kind), fromPath: String(t.from_path ?? ""), toPathIntended: String(t.to_path_intended ?? ""), confirmed: t.confirmed === true } : null,
  };
};
const CONF_KEYS: Record<string, "activeEditing" | "linkedMedia" | "accessBoundary" | "documents"> = { active_editing: "activeEditing", linked_media: "linkedMedia", access_boundary: "accessBoundary", documents: "documents", activeEditing: "activeEditing", linkedMedia: "linkedMedia", accessBoundary: "accessBoundary" };
export const mapTransition = (j: Raw): TransitionRow => ({
  id: String(j.id), containerId: String(j.container_id), kind: j.kind, state: j.state, attempts: Number(j.attempts ?? 0), fromParentItemId: nz(j.from_parent_item_id), fromName: String(j.from_name ?? ""), fromPath: String(j.from_path ?? ""),
  toParentItemId: nz(j.to_parent_item_id), toName: String(j.to_name ?? ""), toPathIntended: String(j.to_path_intended ?? ""), toBranchKind: j.to_branch_kind, toYear: j.to_year === null || j.to_year === undefined ? null : Number(j.to_year),
  requires: (Array.isArray(j.requires) ? j.requires : []).map((k: string) => CONF_KEYS[k]).filter((k: string | undefined): k is "activeEditing" | "linkedMedia" | "accessBoundary" | "documents" => !!k), confirmed: j.confirmed === true, containerItemId: String(j.container_item_id ?? ""), salesItemId: nz(j.sales_item_id), projectItemId: nz(j.project_item_id), permFpBefore: nz(j.perm_fp_before), risks: risks(j.risks), generation: num(j.generation),
});
const obs = (o: Observed): Raw => ({ found: o.found, branch_kind: o.branchKind, error_kind: o.errorKind, item_id: o.itemId, parent_item_id: o.parentItemId, name: o.name, path: o.path, chain_ok: o.chainOk, perm_readable: o.permReadable, perm_fp_after: o.permFpAfter });

/** The database's decision as the app uses it. An answer that is missing or has an unknown state is "unchecked", never clear. */
export function mapGate(d: unknown): CompletionGate {
  const r = (d && typeof d === "object" ? d : {}) as Raw; const n = (k: string) => Math.max(0, Number(r[k] ?? 0) || 0);
  const state = r.state === "clear" || r.state === "ok" ? "ok" : r.state === "blocked" ? "blocked" : "unchecked";
  const reason = r.reason === "no_requirements" || r.reason === "unverified_files" || r.reason === "off" ? r.reason : null;
  return { state, unresolved: n("unresolved"), reason, required: n("required"), open: n("open"), missing: n("missing"), changed: n("changed"), unchecked: n("unchecked"), denied: n("denied"), failedRead: n("failed_read"), exceptionsPending: n("exceptions_pending"), optionalOpen: n("optional_open") };
}

export function createFm1Store(env: { db: SupabaseClient; admin: SupabaseClient | null; actorId: string }): Fm1Store {
  const admin = (): SupabaseClient => { if (!env.admin) throw new Fm1DbError("the trusted server connection is not configured", null, true); return env.admin; };
  const read = async (fn: string, args: Raw): Promise<unknown> => { const { data, error } = await env.db.rpc(fn, args); if (error) throw new Fm1DbError(fn, (error as { code?: string }).code ?? null, false, error.message ?? ""); return data; };
  const write = async (fn: string, args: Raw): Promise<unknown> => { const { data, error } = await admin().rpc(fn, { p_actor: env.actorId, ...args }); if (error) throw new Fm1DbError(`${fn}: ${error.message}`, (error as { code?: string }).code ?? null, true, error.message ?? ""); return data; };
  return {
    async view(kind, scopeId) { const d = await read("fm1_container_view", { p_kind: kind, p_scope: scopeId }); return d ? mapContainer(d as Raw) : null; },
    async get(id) { const d = await read("fm1_container_get", { p_container: id }); return d ? mapContainer(d as Raw) : null; },
    async getTransition(id) { const d = await read("fm1_transition_get", { p_transition: id }); return d ? mapTransition(d as Raw) : null; },
    async flags() { const d = (await read("fm1_flags", {})) as Raw | null; return { fm1: d?.fm1 === true, moves: d?.moves === true, boundaryValid: d?.boundary_valid === true }; },
    async openFileWork(id) {
      const d = (await read("fm1_open_file_work", { p_container: id })) as Raw | null;
      if (!d || typeof d !== "object" || d.total === undefined) throw new Fm1DbError("fm1_open_file_work: no answer", null, false);   // no answer is never "no open work"
      const n = (k: string) => Number(d[k] ?? 0) || 0;
      return { claims: n("claims") + n("submission_claims"), attempts: n("attempts") + n("copy_attempts"), submissions: n("submissions") + n("submissions_uncopied"), transfers: n("transfers"), transfersExpired: n("transfers_expired"), total: n("total") };
    },
    async completionGate(projectId) { return mapGate(await read("fm2_completion_gate", { p_project: projectId })); },
    async recordAccessEvidence(id, items) {
      const d = (await write("fm1_access_evidence_record", { p_container: id, p_items: items })) as Raw | null;
      return { recorded: Number(d?.recorded ?? 0), drift: ((d?.drift ?? []) as Raw[]).map((x) => String(x.role)), flagged: d?.flagged === true };
    },
    async directOpenCheck(id, kind) { const d = (await read("fm1_direct_open_check", { p_container: id, p_kind: kind })) as Raw | null; return d ? { allowed: d.allowed === true, gaps: ((d.gaps ?? []) as Raw[]).map((g) => ({ role: String(g.role), code: String(g.code) })) } : null; },
    async transferStart(scopeKind, scopeId, itemKind, itemRef, key, expiresAt) {
      const d = (await write("fm1_transfer_start", { p_scope_kind: scopeKind, p_scope: scopeId, p_item_kind: itemKind, p_item_ref: itemRef, p_key: key, p_expires_at: expiresAt })) as Raw | null;
      return { tracked: d?.tracked === true, id: nz(d?.id) };
    },
    async transferFinish(id) { await write("fm1_transfer_finish", { p_transfer: id }); },
    async transferCancel(id, reason) { await write("fm1_transfer_cancel", { p_transfer: id, p_reason: reason }); },
    async transferTrack(id, expiresAt) { await write("fm1_transfer_track", { p_transfer: id, p_expires_at: expiresAt }); },
    async activationFolders(id) { const d = await read("fm1_activation_folders_list", { p_container: id }); return ((d ?? []) as Raw[]).map((r) => ({ itemId: String(r.item_id), folderItemId: String(r.folder_item_id), name: String(r.name), state: String(r.state ?? ""), children: ((r.children ?? []) as Raw[]).map((c) => ({ name: String(c.name), itemId: String(c.item_id) })) })); },
    async begin(opportunityId, year, name) {
      let d: Raw | null;
      try { d = (await write("fm1_container_begin", { p_opportunity: opportunityId, p_year: year, p_name: name })) as Raw | null; }
      catch (e) { if (e instanceof Fm1DbError && /not switched on for this company|switched off for this person or this record/i.test(e.message)) return null; throw e; }   // the database says FM1 does not apply: nothing was written
      return d ? { id: String(d.id), state: String(d.state), itemId: nz(d.item_id), recordedPath: nz(d.recorded_path), recordedParentItemId: nz(d.recorded_parent_item_id), generation: num(d.generation), attemptsDue: d.attempts_due === true, projectId: nz(d.project_id), intendedName: String(d.intended_name ?? ""), intendedParent: String(d.intended_parent ?? "") } : null;
    },
    async confirm(id, c) { await write("fm1_container_confirm", { p_container: id, p_item: c.itemId, p_parent_item: c.parentItemId, p_path: c.path, p_tenant: c.tenant, p_site: c.site, p_drive: c.drive }); },
    async markAttempt(id, error) { await write("fm1_container_mark_attempt", { p_container: id, p_error: error }); },
    async flagObserved(id, reason, v) {
      const d = (await write("fm1_container_flag_observed", { p_container: id, p_reason: reason, p_expected_generation: v.generation, p_expected_item_id: v.itemId, p_expected_parent_item_id: v.parentItemId, p_expected_path: v.path })) as Raw | null;
      const o = d?.outcome; if (o !== "flagged" && o !== "stale" && o !== "not_ready") throw new Fm1DbError("fm1_container_flag_observed: no clear answer", null, false);   // an unclear answer is never "flagged" and never "fine"
      return { outcome: o, state: nz(d?.state) };
    },
    async recordBranch(companyId, kind, itemId, name, parentId, drive) { await write("fm1_branch_record", { p_company: companyId, p_kind: kind, p_item: itemId, p_name: name, p_parent: parentId, p_drive: drive }); },
    async bindWorkspace(id, scopeKind, rootItemId, pathKey) { await write("fm1_workspace_bind", { p_container: id, p_scope_kind: scopeKind, p_root_item: rootItemId, p_path_key: pathKey }); },
    async linkProject(projectId) {
      const d = (await write("fm1_container_link_project", { p_project: projectId })) as Raw | null;
      return d ? { containerId: String(d.container_id), state: String(d.state), itemId: nz(d.item_id), parentItemId: nz(d.parent_item_id), path: nz(d.path), projectWorkspaceId: nz(d.project_workspace_id), generation: num(d.generation) } : null;
    },
    async transitionPlan(id, kind) {
      const p = (await write("fm1_transition_plan", { p_container: id, p_kind: kind })) as Raw;
      const full = await read("fm1_transition_get", { p_transition: String(p.id) });          // the plan answer is a summary; the full record (requires, risks, ids) is read as the person
      if (!full) throw new Fm1DbError("fm1_transition_plan: the plan could not be read back", null, false);
      return mapTransition(full as Raw);
    },
    async transitionConfirm(id, c) { await write("fm1_transition_confirm", { p_transition: id, p_confirmation: { active_editing: c.activeEditing, linked_media: c.linkedMedia, access_boundary: c.accessBoundary, documents: c.documents, note: c.note ?? null } }); },
    async transitionBegin(id, d) { const j = (await write("fm1_transition_begin", { p_transition: id, p_to_parent_item: d.parentItemId, p_perm_fp_before: d.permFpBefore })) as Raw; return { attempts: Number(j?.attempts ?? 0), tookOwnership: j?.took_ownership === true, resumed: j?.resumed === true }; },   // an answer that does not say "took_ownership" is a follower: it never sends
    async transitionFinish(id, o) { const j = (await write("fm1_transition_finish", { p_transition: id, p_observed: obs(o) })) as Raw; return { state: String(j?.state ?? "") }; },
    async transitionReconcile(id, o, asOwner = false) {
      const d = (await write("fm1_transition_reconcile", { p_transition: id, p_observed: obs(o), p_owner: asOwner })) as Raw;
      const st = String(d?.state ?? ""); const reason = String(d?.reason ?? "");
      if (st === "moved_verified") return { state: st, action: "finished" };
      if (st === "confirmed") return { state: st, action: "retry" };
      if (st === "needs_review") return { state: st, action: "needs_review", cause: reason === "not_found" ? "missing" : reason === "forbidden" ? "forbidden" : reason === "renamed" ? "renamed" : reason === "permissions" ? "permissions" : reason === "unavailable" ? "unreadable" : "displaced" };
      return { state: st, action: "wait", cause: reason === "attempt_active" ? "active" : reason === "forbidden" ? "forbidden" : "unreadable" };
    },
    async transitionCancel(id, reason) { await write("fm1_transition_cancel", { p_transition: id, p_reason: reason }); },
    async containerReconcile(id, o, c) { await write("fm1_container_reconcile", { p_container: id, p_observed: obs(o), p_confirmation: { reviewed: c.accessBoundary === true, active_editing: c.activeEditing, linked_media: c.linkedMedia, access_boundary: c.accessBoundary, documents: c.documents, note: c.note ?? null } }); },
    async recordActivationFolder(id, itemId, folderItemId, name, children) { await write("fm1_activation_folder_record", { p_container: id, p_item: itemId, p_folder_item: folderItemId, p_name: name, p_children: children.map((c) => ({ name: c.name, item_id: c.itemId, parent_name: c.parentName })) }); },
  };
}
