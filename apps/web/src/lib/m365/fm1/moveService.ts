import { protectedApartFrom, proveAncestry, verifyRoots, isValidChild } from "../service";
import { CloudError, type CloudItem, type PermissionsView } from "../types";
import { driftSentence, incompleteSentence, readAudiences, type Target } from "./access";
import { assessPermissions, permissionFingerprint } from "./boundary";
import { afterUnflagged, causeOf, diagnoseContainer, ensureBranch, flagObservedFolder, workingRootId, type Fm1Ctx } from "./containerService";
import { BRANCH_NAMES } from "./names";
import { Fm1DbError, type BeganMove, type CompletionGate, type Fm1Flags, type Observed, type TransitionRow } from "./store";
import { gateSentence } from "../../fm2/gateText";
import { GUIDANCE, type Confirmation, type ConfirmationKey, type FolderGuidanceCode, type MoveRunResult } from "./types";

// The guarded move of ONE job folder between the approved branches (FM1). A Microsoft folder transition only: no copy, no delete, no backup or archive claim.
// Safety rules (design 2.1.4 / 2.1.5):
//  - Everything is decided BEFORE the first write: flags, boundary attestation, human confirmations, no pending file work, required documents, identity, ancestry, destination, permissions.
//  - The move is by item id; the ids of the folder and everything under it are expected to survive. After ANY outcome (success, error, timeout) the actual place is re-read by id.
//  - A lost reply is reconciled, never repeated blindly: if the folder already sits at the intended parent, the transition is finished without a second move.
//  - Anything unexpected (renamed, displaced, missing, visible permissions changed) stops at "needs review". The OS never grants or widens access to finish a move.
//  - Cross-system atomicity is not claimed: the database transition record and the cloud move can disagree for a while; while they do, file actions for the job fail closed.

export type MoveDeps = Fm1Ctx & { flags: Fm1Flags };
const MAX_LIST_PAGES = 10;

const refuse = (code: FolderGuidanceCode, message: string, t?: TransitionRow): MoveRunResult => ({ ok: false, message, code, state: "refused", transitionId: t?.id, attempts: t?.attempts });
const guide = (code: string): string => (GUIDANCE as Record<string, string>)[code] ?? GUIDANCE.needs_review;

/** The confirmations a person must give for this kind of move. The database may require more; this is the least this code accepts. */
export function requiredConfirmations(t: Pick<TransitionRow, "kind" | "requires">, documentsUnchecked: boolean): ConfirmationKey[] {
  const base: ConfirmationKey[] = ["accessBoundary"];
  if (t.kind === "to_completed" || t.kind === "return_to_in_progress" || t.kind === "return_to_enquiries") base.push("activeEditing", "linkedMedia");
  if (t.kind === "to_completed" && documentsUnchecked) base.push("documents");
  return [...new Set([...base, ...t.requires])];
}

async function listNames(c: Fm1Ctx, folderId: string): Promise<CloudItem[]> {
  const out: CloudItem[] = []; let cursor: string | null = null; let pages = 0;
  do { if (pages++ >= MAX_LIST_PAGES) throw new CloudError("unavailable", "too large to prove unique"); const pg = await c.deps.port.listChildren(folderId, cursor); out.push(...pg.items); cursor = pg.nextCursor; } while (cursor);
  return out;
}

type Planned = { ok: true; item: CloudItem; destParent: CloudItem; destPath: string; fpBefore: string } | { ok: false; res: MoveRunResult };

/** The recorded version this move was planned and checked against: the generation that belongs to the TRANSITION, with the folder and place it recorded then. */
const versionOf = (t: TransitionRow) => ({ generation: t.generation, itemId: t.containerItemId || null, parentItemId: t.fromParentItemId, path: t.fromPath || null });

/**
 * The review flag did not land because the job folder is no longer the version this move was checked against (another caller completed it, a manager accepted a new place, a move is in flight), or it could not be
 * written. Read what the database says NOW and report exactly that: a finished move is finished, an active move is a safe wait (this caller never sends), a review is a review, anything else is a neutral retry.
 */
async function settleUnflagged(c: MoveDeps, t: TransitionRow): Promise<MoveRunResult> {
  const t1 = await c.fm.getTransition(t.id).catch(() => null);
  if (t1?.state === "moved_verified") return { ok: true, message: "The job folder is already in its new place.", state: "moved", transitionId: t.id, attempts: t1.attempts };
  if (t1?.state === "moving") return reconcileTransition(c, t.id, false);                    // a follower: reads by id, follows the database, never sends
  if (t1?.state === "needs_review") return { ...refuse("needs_review", GUIDANCE.needs_review, t1), state: "needs_review" };
  const cur = await afterUnflagged(c, t.containerId);
  return cur.kind === "needs_review" ? { ...refuse("needs_review", cur.message, t), state: "needs_review" } : { ok: false, message: cur.message, code: cur.code, state: "retry_later", transitionId: t.id, attempts: t.attempts };
}

/** Everything that can be checked without writing. Returns the destination parent and the permission fingerprint, or the refusal with its own sentence. */
async function verifyPlan(c: MoveDeps, t: TransitionRow): Promise<Planned> {
  const port = c.deps.port; const d = c.deps;
  try {
    const dg = await diagnoseContainer(c, { itemId: t.containerItemId, parentItemId: t.fromParentItemId, name: t.fromName });
    if (!dg.ok) {
      if (dg.code === "renamed" || dg.code === "displaced" || dg.code === "missing") {
        const f = await flagObservedFolder(c, t.containerId, dg.code, versionOf(t));
        if (f.kind !== "flagged") return { ok: false, res: await settleUnflagged(c, t) };   // the record is no longer the version that was checked: read the current outcome, claim nothing about the folder
      }
      return { ok: false, res: refuse(dg.code, guide(dg.code), t) };
    }
    const item = dg.item;
    // children: both scoped areas (when they exist) are still directly inside this job folder
    const kids = [t.salesItemId, t.projectItemId].filter((x): x is string => !!x);
    for (const id of kids) { const k = await port.getItem(id); if (!k || k.id !== id || !k.isFolder || k.isShortcut || k.driveId !== d.driveId || k.parentId !== item.id) { const f = await flagObservedFolder(c, t.containerId, "displaced", versionOf(t)); return { ok: false, res: f.kind === "flagged" ? refuse("displaced", GUIDANCE.displaced, t) : await settleUnflagged(c, t) }; } }
    // ancestry of the source: inside the verified working root, apart from the Protected area
    const bad = await verifyRoots(d); if (bad) return { ok: false, res: refuse("config", GUIDANCE.config, t) };
    const root = await workingRootId(d);
    const srcChain = await proveAncestry(d, item);
    if (!srcChain || !srcChain.includes(root)) return { ok: false, res: refuse("displaced", GUIDANCE.displaced, t) };
    if (await protectedApartFrom(d, item.id, srcChain, root)) return { ok: false, res: refuse("boundary", "The Protected area could not be proven apart from this job folder, so nothing was moved.", t) };
    // destination: an approved branch (and year) proven from the cloud, never a path or a name from the client
    const branch = await ensureBranch(c, t.toBranchKind);
    let destParent: CloudItem = branch; let destPath: string = BRANCH_NAMES[t.toBranchKind];
    if (t.toYear !== null) { const y = await port.ensureFolder(branch.id, String(t.toYear)); if (!isValidChild(d, y, branch.id, String(t.toYear))) return { ok: false, res: refuse("displaced", GUIDANCE.displaced, t) }; destParent = y; destPath = `${destPath}/${t.toYear}`; }
    const dstChain = await proveAncestry(d, destParent);
    if (!dstChain || !dstChain.includes(root) || dstChain.includes(item.id) || destParent.id === item.id) return { ok: false, res: refuse("no_destination", "The destination could not be proven to be an approved folder, so nothing was moved.", t) };
    if (await protectedApartFrom(d, destParent.id, dstChain, root)) return { ok: false, res: refuse("boundary", "The Protected area could not be proven apart from the destination, so nothing was moved.", t) };
    if (destParent.id !== item.parentId) {
      const same = (await listNames(c, destParent.id)).filter((x) => x.name === t.toName && x.id !== item.id);
      if (same.length) return { ok: false, res: refuse("ambiguous", "A folder with this name is already at the destination. Nothing was moved; a manager reviews it.", t) };
    }
    // WHO CAN OPEN the exact folders (QA2): source parent, destination parent, the job folder and each bound child. Read from the cloud, recorded with the database BEFORE the move starts, never granted or repaired.
    // An unreadable list is a retryable stop; a sharing link or an unnamed entry is unsafe; a list that is only partly visible (the live Microsoft view) cannot establish access, so the move stays unavailable.
    if (!port.permissionsView) return { ok: false, res: refuse("boundary", "Folder permissions cannot be read here, so nothing was moved.", t) };
    const targets: Target[] = [{ role: "source_parent", id: t.fromParentItemId ?? item.parentId ?? "" }, { role: "destination_parent", id: destParent.id }, { role: "container", id: item.id }, ...(t.salesItemId ? [{ role: "sales_root", id: t.salesItemId } as Target] : []), ...(t.projectItemId ? [{ role: "project_root", id: t.projectItemId } as Target] : [])];
    if (!targets[0]!.id) return { ok: false, res: refuse("displaced", GUIDANCE.displaced, t) };
    const { readings, views } = await readAudiences(port, targets);
    for (const tg of targets) {
      const v = views[tg.role]; if (!v) return { ok: false, res: refuse("unreadable", GUIDANCE.unreadable, t) };
      const a = assessPermissions(v);
      if (!a.ok) return { ok: false, res: refuse(a.code === "unreadable" ? "unreadable" : "boundary", a.code === "unreadable" ? GUIDANCE.unreadable : "The folder permissions are not safe to move under (a sharing link or an entry that does not say who it is for). Nothing was moved.", t) };
    }
    const rec = await c.fm.recordAccessEvidence(t.containerId, readings);                   // the evidence is kept whatever the outcome (it is the record of what was seen)
    if (rec.flagged || rec.drift.length > 0) return { ok: false, res: refuse("boundary", driftSentence(rec.drift), t) };   // the database held the job folder for review: said plainly, nothing moved
    const partial = incompleteSentence(readings); if (partial) return { ok: false, res: refuse("boundary", partial, t) };
    const kidViews: Record<string, PermissionsView> = {};
    for (const k of ["sales_root", "project_root"] as const) if (views[k]) kidViews[k === "sales_root" ? "sales" : "project"] = views[k]!;
    return { ok: true, item, destParent, destPath: `${destPath}/${t.toName}`, fpBefore: permissionFingerprint(kidViews) };
  } catch (e) {
    const { code } = causeOf(e);
    return { ok: false, res: refuse(code === "ambiguous" ? "ambiguous" : code, guide(code), t) };
  }
}

/** What the cloud shows NOW about the job folder, in the shape the database reconciles. Read only. A failed read is `found:false` with its kind (never a guess about where the folder is). */
async function observe(c: MoveDeps, t: TransitionRow, destParentId: string | null): Promise<Observed> {
  let it: CloudItem | null;
  try { it = await c.deps.port.getItem(t.containerItemId); }
  catch (e) { const k = causeOf(e).code; return { found: false, errorKind: k === "forbidden" ? "forbidden" : k === "missing" ? "not_found" : "unavailable" }; }
  if (!it) return { found: false, errorKind: "not_found" };
  const o: Observed = { found: true, itemId: it.id, parentItemId: it.parentId ?? undefined, name: it.name, chainOk: false, permReadable: false };
  if (it.id !== t.containerItemId || !it.isFolder || it.isShortcut || it.driveId !== c.deps.driveId) return o;
  if (destParentId && it.parentId === destParentId && it.name === t.toName) {
    // at the intended place: prove the chain and that nothing visible about the children's access changed
    try {
      const root = await workingRootId(c.deps);
      const chain = await proveAncestry(c.deps, it);
      const apart = chain ? await protectedApartFrom(c.deps, it.id, chain, root) : "x";
      const kidsOk = await Promise.all([t.salesItemId, t.projectItemId].filter((x): x is string => !!x).map(async (id) => { const k = await c.deps.port.getItem(id); return !!k && k.id === id && k.isFolder && !k.isShortcut && k.parentId === it!.id; }));
      // who can open the destination, the job folder and each child NOW, recorded with the database (after the move, and again on every recovery) so a change is detected and kept as evidence
      const targets: Target[] = [{ role: "destination_parent", id: destParentId }, { role: "container", id: it.id }, ...(t.salesItemId ? [{ role: "sales_root", id: t.salesItemId } as Target] : []), ...(t.projectItemId ? [{ role: "project_root", id: t.projectItemId } as Target] : [])];
      const { readings, views: seen } = await readAudiences(c.deps.port, targets);
      if (targets.some((x) => !seen[x.role] || !seen[x.role]!.readable)) return { found: false, errorKind: "unavailable" };   // unreadable now: uncertain, retry later (never a verdict)
      await c.fm.recordAccessEvidence(t.containerId, readings);
      const views: Record<string, PermissionsView> = {};
      if (seen.sales_root) views.sales = seen.sales_root; if (seen.project_root) views.project = seen.project_root;
      o.permReadable = true; o.permFpAfter = permissionFingerprint(views);
      o.chainOk = !!chain && chain.includes(root) && chain.includes(destParentId) && !apart && kidsOk.every(Boolean);
      o.path = t.toPathIntended;
    } catch (e) { return { found: false, errorKind: causeOf(e).code === "forbidden" ? "forbidden" : "unavailable" }; }
  }
  return o;
}

function causeText(cause: string | undefined): { code: FolderGuidanceCode; message: string } {
  if (cause === "active") return { code: "moving", message: "This move is already being made by another request. Nothing was sent again. Check again in a moment; nothing is lost." };
  if (cause === "permissions") return { code: "needs_review", message: "The job folder was moved, but who can see it is not what it was before (or could not be read). Nothing was changed to fix it. A manager reviews it with the owner." };
  const code = (cause === "missing" || cause === "forbidden" || cause === "renamed" || cause === "displaced") ? cause : cause === "unreadable" ? "unreadable" : "needs_review";
  return { code, message: guide(code) };
}

/** Resolve the intended destination parent id WITHOUT creating anything (reads the approved branch/year folders by name through their recorded parents). Null when it cannot be found now. */
async function intendedParent(_c: MoveDeps, t: TransitionRow): Promise<string | null> {
  return t.toParentItemId;                                                                   // recorded by the database at `begin` (the evidence of the INTENDED place)
}

/** Reconcile one transition with what the cloud shows, then follow the database's answer. At most ONE further move is ever made per call, and only when the folder is still at its old place with its old name. */
export async function reconcileTransition(c: MoveDeps, transitionId: string, allowRetryMove = true): Promise<MoveRunResult> {
  const t0 = await c.fm.getTransition(transitionId);
  if (!t0) return refuse("not_allowed", "This move could not be found.");
  if (t0.state === "moved_verified") return { ok: true, message: "The job folder is already in its new place.", state: "moved", transitionId, attempts: t0.attempts };
  if (t0.state === "cancelled") return refuse("not_allowed", "This move was cancelled.", t0);
  if (t0.state === "planned") return refuse("not_allowed", "This move has not been confirmed yet.", t0);
  if (t0.state === "confirmed") return allowRetryMove ? runTransition(c, transitionId, null, false) : refuse("retry", GUIDANCE.pending, t0);   // already reconciled back to its old place (or never begun): the guarded move runs again from the top
  const dest = await intendedParent(c, t0);
  const o = await observe(c, t0, dest);
  let ans;
  try { ans = await c.fm.transitionReconcile(transitionId, o); }
  catch { return { ok: false, message: GUIDANCE.unreadable, code: "unreadable", state: "retry_later", transitionId, attempts: t0.attempts }; }
  const unreadableNow = !o.found && o.errorKind !== "not_found";
  if (ans.action === "finished" || ans.action === "noop") {
    const t = await c.fm.getTransition(transitionId).catch(() => null);
    return t?.state === "moved_verified" || ans.action === "finished" ? { ok: true, message: "The job folder is in its new place and was checked.", state: "moved", transitionId, attempts: t?.attempts ?? t0.attempts } : { ok: false, message: GUIDANCE.moving, code: "moving", state: "retry_later", transitionId, attempts: t0.attempts };
  }
  if (ans.action === "needs_review") { const k = causeText(ans.cause); return { ok: false, message: k.message, code: k.code, state: "needs_review", transitionId, attempts: t0.attempts }; }
  if (ans.action === "wait") { const k = causeText(ans.cause ?? (o.errorKind === "forbidden" ? "forbidden" : "unreadable")); void unreadableNow; return { ok: false, message: k.message, code: k.code, state: "retry_later", transitionId, attempts: t0.attempts }; }
  // action === "retry": at the old place with the old name -> one more guarded move
  if (!allowRetryMove) return { ok: false, message: GUIDANCE.pending, code: "retry", state: "retry_later", transitionId, attempts: t0.attempts };
  return runTransition(c, transitionId, null, false);
}

/** The database refused to start the move (nothing was moved). Its own reason, in plain words. null = not a refusal (a failure to answer), so the caller treats it as a retryable problem. */
function beginRefusal(e: unknown, t: TransitionRow): MoveRunResult | null {
  if (!(e instanceof Fm1DbError) || !e.refused) return null;
  const raw = e.message.replace(/^fm1_transition_begin:\s*/, "");
  if (/Current access to the folders could not be established/i.test(raw)) return refuse("boundary", `${raw.replace(/\s*\(.*\)\s*$/, "")}. Nothing was moved, changed or granted. A manager asks the owner to review who can see these folders.`, t);
  if (/needs re-confirmation/i.test(raw)) return refuse("reconfirm", "The documentation check changed after you confirmed this move. Nothing was moved. Review the checks and confirm again.", t);   // QA3: the move dialog confirms again (a fresh snapshot)
  if (/open_file_work/i.test(raw)) return refuse("pending_work", "Some uploads, transfers or protected copies are not finished yet. Nothing was moved; finish or cancel them first.", t);
  if (/This job folder is being moved/i.test(raw)) return refuse("moving", GUIDANCE.moving, t);
  return refuse("not_allowed", `${raw.replace(/\s*\(.*\)\s*$/, "")}. Nothing was changed.`.replace(/\.\.$/, "."), t);
}

/** Confirm (when a confirmation is given), verify, move, re-read and finish. Idempotent and safe to call again after any interruption. */
export async function runTransition(c: MoveDeps, transitionId: string, confirmation: Confirmation | null, allowReconcileRetry = true): Promise<MoveRunResult> {
  const t = await c.fm.getTransition(transitionId);
  if (!t) return refuse("not_allowed", "This move could not be found.");
  if (t.state === "moved_verified") return { ok: true, message: "The job folder is already in its new place.", state: "moved", transitionId, attempts: t.attempts };
  if (t.state === "cancelled") return refuse("not_allowed", "This move was cancelled.", t);
  if (t.state === "needs_review") return { ...refuse("needs_review", GUIDANCE.needs_review, t), state: "needs_review" };
  if (t.state === "moving") return reconcileTransition(c, transitionId, allowReconcileRetry);   // an earlier attempt may have happened: read first, never move blindly
  if (!c.flags.fm1 || !c.flags.moves) return refuse("off", "Moving job folders is not switched on here. Nothing was changed.", t);
  if (!c.flags.boundaryValid) return refuse("boundary", "The owner has not confirmed who can see these folders (or the confirmation is out of date), so job folders are not moved. Nothing was changed.", t);
  if (!c.deps.port.moveItem) return refuse("config", "This connection cannot move folders. Nothing was changed.", t);
  const row = await c.fm.get(t.containerId).catch(() => null);
  if (!row) return refuse("unreadable", GUIDANCE.unreadable, t);
  // human confirmations: nothing is assumed; every required one must be an explicit "a person checked this"
  let gate: CompletionGate = { state: "ok", unresolved: 0, reason: null, required: 0, open: 0, missing: 0, changed: 0, unchecked: 0, denied: 0, failedRead: 0, exceptionsPending: 0, optionalOpen: 0 };
  if (t.kind === "to_completed") {
    if (!row.projectId) return refuse("not_allowed", "There is no project for this job yet, so it cannot move to Completed Projects.", t);
    try { gate = await c.fm.completionGate(row.projectId); } catch { return refuse("unreadable", "Whether the required documents are complete could not be checked. Nothing was changed. Try again.", t); }
    if (gate.state === "blocked") return refuse("pending_work", `${gateSentence(gate)} Nothing was moved.`, t);
  }
  const need = requiredConfirmations(t, gate.state === "unchecked");
  // A confirmation is an explicit "a person checked this" for every required item. On a retry the one the database already recorded for this transition counts (the person confirmed once, with the plan in front of them).
  if (confirmation) { const missingConf = need.filter((k) => confirmation[k] !== true); if (missingConf.length) return refuse("not_allowed", "Please confirm each check before the folder is moved. Nothing was changed.", t); }
  else if (!t.confirmed) return refuse("not_allowed", "Please confirm each check before the folder is moved. Nothing was changed.", t);
  // pending uploads and copies block completion and return moves (a warning only for the first move)
  if (t.kind !== "to_in_progress") {
    let w; try { w = await c.fm.openFileWork(t.containerId); } catch { return refuse("unreadable", "Pending uploads could not be checked. Nothing was changed. Try again.", t); }
    if (w.total > 0) return refuse("pending_work", "Some uploads or protected copies are not finished yet. Nothing was moved; finish or cancel them first.", t);
  }
  const planned = await verifyPlan(c, t);
  if (!planned.ok) return planned.res;
  try {
    // QA3: a confirmation given NOW is always recorded: the database keeps an unchanged confirmation as it is, and re-records the documentation snapshot when the evidence moved (the re-confirmation path)
    if (confirmation) await c.fm.transitionConfirm(transitionId, confirmation);
    let begun: BeganMove;
    try { begun = await c.fm.transitionBegin(transitionId, { parentItemId: planned.destParent.id, permFpBefore: planned.fpBefore }); }
    catch (e) { const r = beginRefusal(e, t); if (r) return r; throw e; }                     // a refusal by the database is a stop BEFORE anything is moved
    // QA3: only the caller that TOOK OWNERSHIP of the attempt may send the move. A caller that finds the attempt already open (a second window, a retry after a lost reply) is a follower: it reads the folder by id and
    // follows the database's answer, and never sends. A young open attempt is left exactly as it is; an old one (nobody finished it) is put back to confirmed so the NEXT call can own it.
    if (!begun.tookOwnership) return reconcileTransition(c, transitionId, false);
    // the one write
    let moveError: unknown = null;
    try { await c.deps.port.moveItem(planned.item.id, planned.destParent.id, { expectedName: t.fromName, ifMatchEtag: planned.item.etag }); } catch (e) { moveError = e; }
    // ALWAYS re-read by id: a thrown error (timeout, lost reply) says nothing about what happened
    const after: TransitionRow = { ...t, toParentItemId: planned.destParent.id, toPathIntended: planned.destPath, permFpBefore: planned.fpBefore };
    const o = await observe(c, after, planned.destParent.id);
    if (o.found && o.itemId === t.containerItemId && o.parentItemId === planned.destParent.id && o.name === t.toName) {
      if (o.chainOk && o.permFpAfter === planned.fpBefore) {
        const fin = await c.fm.transitionFinish(transitionId, o);
        // the database has the last word: it also re-checks the access evidence captured after the move (the job folder's audience must still be the approved one). Anything but "verified" is held for review, never shown as a clean move.
        if (fin.state === "moved_verified" || fin.state === "moved") return { ok: true, message: "The job folder was moved and checked.", state: "moved", transitionId, attempts: begun.attempts };
        return { ok: false, message: "The job folder was moved, but who can open it is not the approved audience (or could not be read completely). Nothing was changed to fix it. A manager reviews it with the owner.", code: "needs_review", state: "needs_review", transitionId, attempts: begun.attempts };
      }
      await c.fm.transitionFinish(transitionId, o).catch(() => undefined);                    // moved, but the chain or the visible permissions are not as before: the database records needs review (it compares the evidence itself), nothing is "fixed"
      return { ok: false, message: "The job folder was moved, but who can see it is not what it was before. Nothing was changed to fix it. A manager reviews it with the owner.", code: "needs_review", state: "needs_review", transitionId, attempts: begun.attempts };
    }
    if (moveError instanceof CloudError && (moveError.kind === "conflict")) { await c.fm.transitionReconcile(transitionId, o, true).catch(() => undefined); return { ok: false, message: "The folder could not be moved (the name is already used there or it changed). Nothing was changed.", code: "ambiguous", state: "refused", transitionId, attempts: begun.attempts }; }
    const ans = await c.fm.transitionReconcile(transitionId, o, true).catch(() => null);                // the owner's own send has ended: it may put a folder still at its old place back to confirmed
    if (ans?.action === "needs_review") { const k = causeText(ans.cause); return { ok: false, message: k.message, code: k.code, state: "needs_review", transitionId, attempts: begun.attempts }; }
    const k = causeText(moveError ? causeOf(moveError).code === "forbidden" ? "forbidden" : "unreadable" : "unreadable");
    return { ok: false, message: `${k.message} The move is recorded and can be tried again; nothing was lost.`, code: k.code, state: "retry_later", transitionId, attempts: begun.attempts };
  } catch (e) {
    const { code } = causeOf(e);
    return { ok: false, message: `${guide(code)} The move was not finished.`, code, state: "retry_later", transitionId, attempts: t.attempts };
  }
}
