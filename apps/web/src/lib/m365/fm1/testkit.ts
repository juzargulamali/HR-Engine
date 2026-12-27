import { FakeDrive } from "../fake";
import type { Deps, WorkspaceStore } from "../service";
import { Fm1DbError, type AccessItem, type AccessRecorded, type ActivationFolderRow, type DirectOpenCheck, type TransferKind, type TransferStarted, type BeginRow, type CompletionGate, type FlagOutcome, type ContainerRow, type Fm1Flags, type Fm1Store, type LinkRow, type Observed, type OpenWork, type ReconcileAnswer, type TransitionRow } from "./store";
import type { Confirmation, TransitionKind } from "./types";
import type { Fm1Ctx } from "./containerService";
import type { MoveDeps } from "./moveService";

// TEST DOUBLE ONLY (never imported by application code). An in-memory stand-in for the FM1 database functions that mirrors the rules the real functions are specified to enforce (design 3.2):
// write-ahead row per enquiry, one job folder per enquiry (23505 on a different item), one workspace per scope and per root, one open transition per job, a reconcile decision table.
// SIMULATED: it proves THIS code's behaviour against that specification, not the SQL (the database agent's RLS tests prove the SQL).
type Cont = { id: string; opportunityId: string; companyId: string; projectId: string | null; state: ContainerRow["state"]; location: ContainerRow["location"]; generation: number; itemId: string | null; parentItemId: string | null; path: string | null; attempts: number; lastError: string | null; sales: string | null; project: string | null; won: boolean };
type Tr = TransitionRow & { permFpBefore: string | null; conf?: Confirmation };

export class MemFm1Store implements Fm1Store {
  flagsOn: Fm1Flags = { fm1: true, moves: true, boundaryValid: true };
  eligible = true; attemptsDue = true; openWork: OpenWork = { claims: 0, attempts: 0, submissions: 0, transfers: 0, transfersExpired: 0, total: 0 }; gate: CompletionGate = { state: "ok", unresolved: 0, reason: null, required: 1, open: 0, missing: 0, changed: 0, unchecked: 0, denied: 0, failedRead: 0, exceptionsPending: 0, optionalOpen: 0 }; canConfirm = true;
  conts = new Map<string, Cont>(); trs = new Map<string, Tr>(); binds: { container: string; scope: "enquiry" | "project"; root: string; pathKey: string }[] = []; branches = new Map<string, string>();
  acts = new Map<string, { containerId: string; itemId: string; folderItemId: string; name: string; children: { name: string; itemId: string }[] }>();
  calls: string[] = []; failNext: { fn: string; code?: string; times: number; message?: string }[] = [];
  private n = 0;
  private hit(fn: string) { this.calls.push(fn); const f = this.failNext.find((x) => x.fn === fn && x.times > 0); if (f) { f.times--; throw new Fm1DbError(f.message ?? fn, f.code ?? null, !!f.code, f.message ?? ""); } }
  private row(c: Cont): ContainerRow {
    const open = [...this.trs.values()].find((t) => t.containerId === c.id && ["planned", "confirmed", "moving", "needs_review"].includes(t.state));
    return { id: c.id, state: c.state, location: c.location, generation: c.generation, path: c.path ?? "", winConfirmed: c.won, opportunityId: c.opportunityId, projectId: c.projectId, itemId: this.canConfirm ? c.itemId : null, parentItemId: this.canConfirm ? c.parentItemId : null, attempts: c.attempts, nextAttemptAfter: null, lastErrorKind: c.lastError, salesWorkspaceId: c.sales, projectWorkspaceId: c.project, boundaryValid: this.flagsOn.boundaryValid, movesEnabled: this.flagsOn.moves, canPlan: true, canConfirm: this.canConfirm, destination: null, risks: [], openTransition: open ? { id: open.id, kind: open.kind, state: open.state, attempts: open.attempts, lastErrorKind: null, fromPath: open.fromPath, toPathIntended: open.toPathIntended, confirmed: open.confirmed } : null };
  }
  win(opportunityId: string) { [...this.conts.values()].find((c) => c.opportunityId === opportunityId)!.won = true; }
  byOpp(id: string) { return [...this.conts.values()].find((c) => c.opportunityId === id); }
  async view(kind: "enquiry" | "project", scopeId: string) { this.hit("view"); const c = [...this.conts.values()].find((x) => (kind === "enquiry" ? x.opportunityId : x.projectId) === scopeId); return c ? this.row(c) : null; }
  async get(id: string) { this.hit("get"); const c = this.conts.get(id); return c ? this.row(c) : null; }
  async getTransition(id: string) { this.hit("getTransition"); const t = this.trs.get(id); return t ? { ...t } : null; }
  async flags() { this.hit("flags"); return { ...this.flagsOn }; }
  async openFileWork() { this.hit("openFileWork"); const tr = [...this.transfers.values()].filter((x) => x.state === "started").length; return { ...this.openWork, transfers: tr, total: this.openWork.total + tr }; }
  // ---- simulated access evidence (mirrors fm1_access_evidence_record / fm1_access_gaps / fm1_direct_open_check; the SQL itself is proved by the database tests) ----
  evidence: { role: string; item: string; complete: boolean; fp: string | null; seq: number; inherits: boolean; from: string | null }[] = []; evSeq = 0; approved: Record<string, string> = {}; strictApproval = false; beganSeq = new Map<string, number>(); snapshot = new Map<string, Record<string, string | null>>();
  async recordAccessEvidence(containerId: string, items: AccessItem[]): Promise<AccessRecorded> {
    this.hit("recordAccessEvidence"); const drift: string[] = [];
    for (const i of items) {
      const prev = [...this.evidence].reverse().find((e) => e.role === i.role && e.item === i.item_id);
      this.evidence.push({ role: i.role, item: i.item_id, complete: i.complete, fp: i.audience_fp, seq: ++this.evSeq, inherits: i.inherits, from: i.inherits_from });
      if (i.complete && ((this.approved[i.role] && this.approved[i.role] !== i.audience_fp) || (prev?.complete && prev.fp !== i.audience_fp))) drift.push(i.role);
    }
    let flagged = false; const c = this.conts.get(containerId);
    if (c && c.state === "ready" && drift.some((r) => ["container", "sales_root", "project_root"].includes(r))) { c.state = "needs_review"; flagged = true; }
    return { recorded: items.length, drift, flagged };
  }
  private gaps(c: Cont, roles: Record<string, string | null | undefined>, since: number | null, before: Record<string, string | null> | null): { role: string; code: string }[] {
    const out: { role: string; code: string }[] = [];
    for (const [role, item] of Object.entries(roles)) {
      if (!item) continue;
      const e = [...this.evidence].reverse().find((x) => x.role === role && x.item === item);
      if (!e || (since !== null && e.seq <= since)) { out.push({ role, code: "no_evidence" }); continue; }
      if (!e.complete) { out.push({ role, code: "incomplete" }); continue; }
      if (["container", "sales_root", "project_root"].includes(role)) {
        const ap = this.approved[role];
        if (this.strictApproval && !ap) out.push({ role, code: "approved_audience_missing" }); else if (ap && ap !== e.fp) out.push({ role, code: "audience_not_approved" }); else if (before && role in before && before[role] !== e.fp) out.push({ role, code: "audience_drift" });
      }
    }
    return out;
  }
  async directOpenCheck(containerId: string, kind: "container" | "enquiry" | "project"): Promise<DirectOpenCheck | null> {
    this.hit("directOpenCheck"); const c = this.conts.get(containerId); if (!c) return null;
    const g = this.gaps(c, { container: c.itemId, ...(kind === "enquiry" ? { sales_root: c.sales } : kind === "project" ? { project_root: c.project } : {}) }, null, null);
    if (!this.flagsOn.boundaryValid) g.push({ role: "boundary", code: "statement_missing" });
    return { allowed: g.length === 0, gaps: g };
  }
  transfers = new Map<string, { id: string; key: string; scope: string; state: "started" | "finished" | "cancelled" }>();
  async transferStart(scopeKind: "enquiry" | "project", scopeId: string, _k: TransferKind, _ref: string | null, key: string): Promise<TransferStarted> {
    this.hit("transferStart"); const ex = [...this.transfers.values()].find((t) => t.key === key && t.scope === `${scopeKind}:${scopeId}`); if (ex) return { tracked: true, id: ex.id };
    if ([...this.conts.values()].some((c) => c.state === "moving")) throw new Fm1DbError("fm1_transfer_start: This job folder is being moved. Start the upload again when the move has finished", "23514", true);
    const t = { id: `xfer-${++this.n}`, key, scope: `${scopeKind}:${scopeId}`, state: "started" as const }; this.transfers.set(t.id, t); return { tracked: true, id: t.id };
  }
  async transferFinish(id: string) { this.hit("transferFinish"); const t = this.transfers.get(id); if (t && t.state === "started") t.state = "finished"; }
  async transferCancel(id: string) { this.hit("transferCancel"); const t = this.transfers.get(id); if (t && t.state === "started") t.state = "cancelled"; }
  tracked: { id: string; expiresAt: string | null }[] = [];
  async transferTrack(id: string, expiresAt: string | null) { this.hit("transferTrack"); this.tracked.push({ id, expiresAt }); }
  async completionGate() { this.hit("completionGate"); return this.gate; }
  async activationFolders(containerId: string): Promise<ActivationFolderRow[]> { return [...this.acts.values()].filter((a) => a.containerId === containerId).map((a) => ({ itemId: a.itemId, folderItemId: a.folderItemId, name: a.name, state: "ok", children: a.children })); }
  async begin(opportunityId: string, _year: number, _name: string): Promise<BeginRow | null> {
    this.hit("begin"); if (!this.eligible) return null;
    let c = this.byOpp(opportunityId);
    if (!c) { c = { id: `cont-${++this.n}`, opportunityId, companyId: "co-1", projectId: null, state: "pending", location: "enquiries", generation: 0, itemId: null, parentItemId: null, path: null, attempts: 0, lastError: null, sales: null, project: null, won: false }; this.conts.set(c.id, c); }
    return { id: c.id, state: c.state, itemId: c.itemId, recordedPath: c.path, recordedParentItemId: c.parentItemId, generation: c.generation, attemptsDue: this.attemptsDue, projectId: c.projectId, intendedName: "", intendedParent: "" };
  }
  async confirm(id: string, x: { itemId: string; parentItemId: string; path: string }) {
    this.hit("confirm"); const c = this.conts.get(id)!;
    if (c.itemId && c.itemId !== x.itemId) throw new Fm1DbError("confirm: already has a job folder", "23505", true);
    if ([...this.conts.values()].some((o) => o.id !== id && o.itemId === x.itemId)) throw new Fm1DbError("confirm: that folder belongs to another job", "23505", true);
    c.itemId = x.itemId; c.parentItemId = x.parentItemId; c.path = x.path; c.state = "ready";
  }
  async markAttempt(id: string, error: string) { this.hit("markAttempt"); const c = this.conts.get(id)!; c.attempts++; c.lastError = error; if (error === "ambiguous") c.state = "needs_review"; }
  /** Test seam: runs just before the guarded write, to change the record the way another caller or a manager would. */
  beforeFlag: (() => void) | null = null;
  async flagObserved(id: string, reason: "renamed" | "displaced" | "missing", v: { generation: number; itemId: string; parentItemId: string; path: string }): Promise<FlagOutcome> {
    this.hit("flag"); this.beforeFlag?.(); const c = this.conts.get(id)!;
    if (c.state !== "ready") return { outcome: "not_ready", state: c.state };
    if (c.generation !== v.generation || c.itemId !== v.itemId || c.parentItemId !== v.parentItemId || c.path !== v.path) return { outcome: "stale", state: c.state };
    c.state = "needs_review"; c.lastError = reason; return { outcome: "flagged", state: c.state };
  }
  async recordBranch(_co: string, kind: string, itemId: string) { this.hit("recordBranch"); const had = this.branches.get(kind); if (had && had !== itemId) throw new Fm1DbError("recordBranch: a different folder is recorded", "23505", true); this.branches.set(kind, itemId); }
  async bindWorkspace(containerId: string, scope: "enquiry" | "project", root: string, pathKey: string) {
    this.hit("bindWorkspace"); const had = this.binds.find((b) => b.container === containerId && b.scope === scope);
    if (had) { if (had.root !== root) throw new Fm1DbError("bind: never rebinds a different root", "23505", true); return; }
    if (this.binds.some((b) => b.root === root)) throw new Fm1DbError("bind: one root, one workspace", "23505", true);
    this.binds.push({ container: containerId, scope, root, pathKey }); const c = this.conts.get(containerId)!; if (scope === "enquiry") c.sales = root; else c.project = root;
  }
  projectOpp = new Map<string, string>();
  async linkProject(projectId: string): Promise<LinkRow | null> {
    this.hit("linkProject"); const opp = this.projectOpp.get(projectId); const c = opp ? this.byOpp(opp) : undefined; if (!c) return null;
    if (c.projectId && c.projectId !== projectId) throw new Fm1DbError("link: another project", "23505", true);
    c.projectId = projectId; return { containerId: c.id, state: c.state, itemId: c.itemId, parentItemId: c.parentItemId, path: c.path, projectWorkspaceId: c.project, generation: c.generation };
  }
  async transitionPlan(containerId: string, kind: TransitionKind): Promise<TransitionRow> {
    this.hit("transitionPlan"); const c = this.conts.get(containerId)!;
    const open = [...this.trs.values()].find((t) => t.containerId === containerId && ["planned", "confirmed", "moving", "needs_review"].includes(t.state)); if (open) return { ...open };
    const to = { to_in_progress: "in_progress", to_completed: "completed", return_to_in_progress: "in_progress", return_to_enquiries: "enquiries" }[kind] as "in_progress" | "completed" | "enquiries";
    const name = (c.path ?? "").split("/").pop() ?? "";
    const t: Tr = { id: `tr-${++this.n}`, containerId, kind, state: "planned", attempts: 0, fromParentItemId: c.parentItemId, fromName: name, fromPath: c.path ?? "", generation: c.generation, toParentItemId: null, toName: name, toPathIntended: `${{ in_progress: "Projects in Progress", completed: "Completed Projects", enquiries: "Enquiries" }[to]}/${kind === "to_completed" || kind === "return_to_enquiries" ? "2027/" : ""}${name}`, toBranchKind: to, toYear: kind === "to_completed" ? 2027 : kind === "return_to_enquiries" ? 2027 : null, requires: [], confirmed: false, containerItemId: c.itemId!, salesItemId: c.sales, projectItemId: c.project, permFpBefore: null, risks: [] };
    this.trs.set(t.id, t); return { ...t };
  }
  async transitionConfirm(id: string, c: Confirmation) { this.hit("transitionConfirm"); const t = this.trs.get(id)!; t.confirmed = true; t.conf = c; if (t.state === "planned") t.state = "confirmed"; }
  async transitionBegin(id: string, d: { parentItemId: string; permFpBefore: string }) {
    this.hit("transitionBegin"); const t = this.trs.get(id)!; if (t.state === "moving") return { attempts: t.attempts, tookOwnership: false, resumed: true };   // a second caller while the attempt is open: a follower
    if (t.state !== "confirmed") throw new Fm1DbError("begin: not confirmed", "23514", true);
    if (t.toBranchKind === "in_progress" && t.toParentItemId && t.toParentItemId !== d.parentItemId) throw new Fm1DbError("begin: not the approved destination", "23514", true);
    const cc = this.conts.get(t.containerId)!;
    const open = [...this.transfers.values()].filter((x) => x.state === "started").length + this.openWork.total; if (t.kind !== "to_in_progress" && open > 0) throw new Fm1DbError("fm1_transition_begin: The move is blocked: open_file_work", "23514", true);
    const roles = { source_parent: cc.parentItemId, destination_parent: d.parentItemId, container: cc.itemId, sales_root: cc.sales, project_root: cc.project };
    const gaps = this.gaps(cc, roles, null, null);
    if (gaps.length) throw new Fm1DbError(`fm1_transition_begin: Current access to the folders could not be established, so the move is refused (${gaps.map((g) => `${g.role}: ${g.code}`).join(", ")})`, "23514", true);
    this.snapshot.set(t.id, Object.fromEntries(["container", "sales_root", "project_root"].map((r) => [r, [...this.evidence].reverse().find((e) => e.role === r && e.item === (roles as Record<string, string | null>)[r])?.fp ?? null])));
    this.beganSeq.set(t.id, this.evSeq);
    t.state = "moving"; t.attempts++; t.toParentItemId = d.parentItemId; t.permFpBefore = d.permFpBefore; cc.state = "moving"; return { attempts: t.attempts, tookOwnership: true, resumed: false };
  }
  private apply(t: Tr, o: Observed) { const c = this.conts.get(t.containerId)!; t.state = "moved_verified"; c.state = "ready"; c.parentItemId = o.parentItemId ?? c.parentItemId; c.path = t.toPathIntended; c.location = t.toBranchKind; c.generation++; for (const b of this.binds.filter((x) => x.container === c.id)) b.pathKey = `${t.toPathIntended}/${b.scope === "enquiry" ? "Sales" : "Project"}`; }
  private review(t: Tr, reason: string) { t.state = "needs_review"; this.conts.get(t.containerId)!.state = "needs_review"; return { state: "needs_review", reason }; }
  /** Mirrors fm1_transition_finish: every mismatch is RECORDED as needs_review (not raised). */
  async transitionFinish(id: string, o: Observed) {
    this.hit("transitionFinish"); const t = this.trs.get(id)!; const c = this.conts.get(t.containerId)!;
    if (t.state === "moved_verified") return { state: "moved_verified" };
    if (t.state !== "moving") throw new Fm1DbError("finish: not in progress", "23514", true);
    const after = this.gaps(c, { destination_parent: t.toParentItemId, container: c.itemId, sales_root: c.sales, project_root: c.project }, this.beganSeq.get(id) ?? 0, this.snapshot.get(id) ?? null);
    if (after.length && o.found && o.itemId === c.itemId && o.parentItemId === t.toParentItemId && o.name === t.toName) return this.review(t, "permissions");
    const why = o.itemId !== c.itemId ? "displaced" : o.parentItemId !== t.toParentItemId ? "displaced" : o.name !== t.toName ? "renamed" : o.chainOk !== true ? "displaced" : o.permReadable !== true || !o.permFpAfter ? "permissions" : t.permFpBefore !== o.permFpAfter ? "permissions" : null;
    if (why) return this.review(t, why);
    this.apply(t, o); return { state: "moved_verified" };
  }
  /** Mirrors fm1_transition_reconcile. */
  /** `youngAttempt` mirrors the database: a non-owner leaves an open attempt younger than two minutes exactly as it is. */
  youngAttempt = false;
  async transitionReconcile(id: string, o: Observed, asOwner = false): Promise<ReconcileAnswer> {
    this.hit("transitionReconcile"); const t = this.trs.get(id)!; const c = this.conts.get(t.containerId)!;
    if (t.state === "moved_verified") return { state: t.state, action: "finished" };
    if (!o.found && o.errorKind) {
      if (["timeout", "throttled", "unavailable"].includes(o.errorKind)) return { state: t.state, action: "wait", cause: "unreadable" };
      const r = this.review(t, o.errorKind); return { state: r.state, action: "needs_review", cause: o.errorKind === "forbidden" ? "forbidden" : "missing" };
    }
    if (!o.found || o.itemId !== c.itemId) { this.review(t, "not_found"); return { state: "needs_review", action: "needs_review", cause: "missing" }; }
    if (o.parentItemId === t.toParentItemId && t.toParentItemId) { t.state = "moving"; const r = await this.transitionFinish(id, o); return r.state === "moved_verified" ? { state: r.state, action: "finished" } : { state: "needs_review", action: "needs_review", cause: (this.trs.get(id)!.state === "needs_review" ? (o.permReadable !== true || t.permFpBefore !== o.permFpAfter ? "permissions" : o.name !== t.toName ? "renamed" : "displaced") : "displaced") as ReconcileAnswer["cause"] }; }
    if (o.parentItemId === t.fromParentItemId && o.name === t.fromName && t.state === "moving") { if (!asOwner && this.youngAttempt) return { state: "moving", action: "wait", cause: "active" }; t.state = "confirmed"; c.state = "ready"; return { state: "confirmed", action: "retry" }; }
    const reason = o.name !== t.fromName && o.name !== t.toName ? "renamed" : "displaced"; this.review(t, reason); return { state: "needs_review", action: "needs_review", cause: reason };
  }
  async transitionCancel(id: string) { const t = this.trs.get(id)!; t.state = "cancelled"; }
  reconciled: { id: string; o: Observed; c: Confirmation }[] = [];
  async containerReconcile(id: string, o: Observed, c: Confirmation) { this.hit("containerReconcile"); this.reconciled.push({ id, o, c }); const k = this.conts.get(id)!; k.state = "ready"; k.itemId = o.itemId ?? k.itemId; k.parentItemId = o.parentItemId ?? k.parentItemId; k.path = o.path ?? k.path; }
  async recordActivationFolder(containerId: string, itemId: string, folderItemId: string, name: string, children: { name: string; itemId: string; parentName: string | null }[]) { this.hit("recordActivationFolder"); const had = this.acts.get(itemId)?.children ?? []; const merged = [...had]; for (const c of children) if (!merged.some((m) => m.name === c.name)) merged.push({ name: c.name, itemId: c.itemId }); this.acts.set(itemId, { containerId, itemId, folderItemId, name, children: merged }); }   // upsert: a recorded child is never removed
}

export const stubWorkspaceStore = {} as unknown as WorkspaceStore;
/** A fresh simulated drive + store + context. `moves` adds the flags the move service needs. */
export function setupFm1(over: Partial<Deps> = {}) {
  const drive = new FakeDrive(); const fm = new MemFm1Store();
  const deps: Deps = { enabled: true, port: drive, store: stubWorkspaceStore, rootFolderId: "root", driveId: drive.driveId, protectedRootId: drive.protectedRootId, ...over };
  const ctx: Fm1Ctx = { deps, fm, companyId: "co-1", tenant: "tenant-1", site: "site-1" };
  const mctx = (): MoveDeps => ({ ...ctx, flags: { ...fm.flagsOn } });
  return { drive, fm, deps, ctx, mctx };
}
