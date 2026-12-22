"use server";

import { z } from "zod";
import type { SupabaseClient } from "@supabase/supabase-js";
import { db, runtimeFor, scopeOf } from "@/lib/m365/context";
import { verifyWorkspaceRoot, type Deps, type Workspace } from "@/lib/m365/service";
import { DIAG_CLEANUP_GUIDANCE, DIAG_ENQUIRY_TITLE_PREFIX } from "@/lib/m365/diagnostic-payload";
import { diagCheckCopy, diagCopy, diagDownloadAddress, diagDuplicateStart, diagDuplicateVerify, diagPermissions, diagRevision, diagStart, diagVerifyUpload, diagnosticEnvOn, type DiagReport } from "@/lib/m365/diagnostic";

// TEMPORARY founder-only Microsoft capability diagnostic (server actions). Default OFF. NOT RUN against anything real (Unverified). Removal plan:
// docs/enginious-os/modules/m365-capability-diagnostic-removal.md
//
// Gate, in this order, before any Microsoft contact: (1) Production + M365_DIAGNOSTIC=1, (2) the record is the approved fictional enquiry (title prefix, owned by this person),
// (3) this person is an active founder of the company, (4) the existing pilot answer (company switch, listed person, listed enquiry, approved roots), (5) authority to provision,
// (6) the recorded workspace is where it was prepared. The browser sends the enquiry id and nothing else (no path, address or item id). Nothing is stored or logged; every refusal is generic.
const NOT_AVAILABLE = "The diagnostic is not available.";
const UNCHECKED = "The diagnostic could not be checked just now. Nothing was changed. Try again.";
export type DiagStop = { ok: false; message: string };
export type DiagResult = { ok: true; report: DiagReport } | DiagStop;
export type DiagSessionResult = { ok: true; report: DiagReport; session?: { address: string; expiresAt: string | null } } | DiagStop;
export type DiagAddressResult = { ok: true; report: DiagReport; address?: string; size?: number } | DiagStop;
type Gate = { stop: DiagStop } | { d: Deps; ws: Workspace };
const uuid = z.string().uuid();

async function gate(opportunityId: string, o: { touchCloud: boolean }): Promise<Gate> {
  if (!diagnosticEnvOn(process.env)) return { stop: { ok: false, message: NOT_AVAILABLE } };                 // before the database, before anything
  if (!uuid.safeParse(opportunityId).success) return { stop: { ok: false, message: NOT_AVAILABLE } };
  try {
    const client: SupabaseClient = await db();
    const { data: auth } = await client.auth.getUser(); const me = auth.user?.id;
    if (!me) return { stop: { ok: false, message: NOT_AVAILABLE } };
    const scope = await scopeOf(client, "enquiry", opportunityId);                                    // read as the signed-in person
    if (!scope) return { stop: { ok: false, message: NOT_AVAILABLE } };
    const opp = await client.from("crm_opportunities").select("title, owner_id").eq("id", opportunityId).maybeSingle();
    if (opp.error) return { stop: { ok: false, message: UNCHECKED } };
    const title = String((opp.data as { title?: string } | null)?.title ?? "");
    if (!opp.data || !title.startsWith(DIAG_ENQUIRY_TITLE_PREFIX) || (opp.data as { owner_id?: string }).owner_id !== me) return { stop: { ok: false, message: NOT_AVAILABLE } };
    const founder = await client.rpc("crm_is_founder", { p_company_id: scope.companyId });
    if (founder.error) return { stop: { ok: false, message: UNCHECKED } };
    if (founder.data !== true) return { stop: { ok: false, message: NOT_AVAILABLE } };
    const rt = await runtimeFor(client, scope);
    if ("off" in rt || rt.diagnostic !== true) return { stop: { ok: false, message: NOT_AVAILABLE } };
    if (!(await rt.deps.store.isEnabled())) return { stop: { ok: false, message: NOT_AVAILABLE } };    // company switch + listed person + listed enquiry (file_pilot_scopes) + approved roots
    if ((await rt.deps.store.authority?.("enquiry", opportunityId, null)) !== "provision") return { stop: { ok: false, message: NOT_AVAILABLE } };
    const ws = await rt.deps.store.getWorkspace("enquiry", opportunityId);
    if (!ws) return { stop: { ok: false, message: "There is no working folder yet for the test enquiry. Prepare it first." } };
    if (o.touchCloud) { const moved = await verifyWorkspaceRoot(rt.deps, ws); if (moved) return { stop: { ok: false, message: "The working folder could not be proven. Nothing was changed." } }; }
    return { d: rt.deps, ws };
  } catch { return { stop: { ok: false, message: UNCHECKED } }; }
}
const run = async (id: string, f: (d: Deps, ws: Workspace) => Promise<DiagReport>): Promise<DiagResult> => { const g = await gate(id, { touchCloud: true }); return "stop" in g ? g.stop : { ok: true, report: await f(g.d, g.ws) }; };
const runSession = async (id: string, f: (d: Deps, ws: Workspace) => Promise<{ report: DiagReport; session?: { address: string; expiresAt: string | null } }>): Promise<DiagSessionResult> => {
  const g = await gate(id, { touchCloud: true }); if ("stop" in g) return g.stop; const r = await f(g.d, g.ws); return { ok: true, report: r.report, ...(r.session ? { session: r.session } : {}) };
};

/** Does the panel show at all? No Microsoft contact. false for everyone but the approved founder on the approved enquiry in Production with the switch on. */
export async function getDiagnosticAvailable(opportunityId: string): Promise<boolean> { const g = await gate(opportunityId, { touchCloud: false }); return !("stop" in g); }

/** (1) Refuse when diagnostic names exist; otherwise create the upload session. The address is shown to the browser once and goes to the upload client only. */
export async function diagnosticStartUpload(opportunityId: string): Promise<DiagSessionResult> { return runSession(opportunityId, diagStart); }
/** (3) After the browser upload and resume check. */
export async function diagnosticVerifyUpload(opportunityId: string): Promise<DiagResult> { return run(opportunityId, diagVerifyUpload); }
/** (4) Duplicate name: create a second session. */
export async function diagnosticStartDuplicate(opportunityId: string): Promise<DiagSessionResult & { baseline?: string }> {
  const g = await gate(opportunityId, { touchCloud: true }); if ("stop" in g) return g.stop; const r = await diagDuplicateStart(g.d, g.ws);
  return { ok: true, report: r.report, ...(r.session ? { session: r.session } : {}), ...(r.baseline ? { baseline: r.baseline } : {}) };
}
/** (4) Duplicate name: confirm the original is unchanged. The only browser input is whether ITS final upload was refused (a pass needs both). */
export async function diagnosticVerifyDuplicate(opportunityId: string, browserRefused: boolean, baseline?: string): Promise<DiagResult> { return run(opportunityId, (d, ws) => diagDuplicateVerify(d, ws, browserRefused === true, typeof baseline === "string" && baseline.length < 2000 ? baseline : undefined)); }
/** (4) Server-side copy into the diagnostic Protected folder with bounded monitoring. */
export async function diagnosticCopy(opportunityId: string): Promise<DiagResult> { return run(opportunityId, diagCopy); }
/** "Check again" for the copy. Never starts a copy. */
export async function diagnosticCheckCopy(opportunityId: string): Promise<DiagResult> { return run(opportunityId, diagCheckCopy); }
/** (5) Revision metadata of the copy. */
export async function diagnosticReadRevision(opportunityId: string): Promise<DiagResult> { return run(opportunityId, diagRevision); }
/** (6) A temporary download address (issued once, never stored). The browser compares every byte with the seed. */
export async function diagnosticDownloadAddress(opportunityId: string, which: "source" | "copy"): Promise<DiagAddressResult> {
  const g = await gate(opportunityId, { touchCloud: true }); if ("stop" in g) return g.stop;
  const r = await diagDownloadAddress(g.d, g.ws, which === "copy" ? "copy" : "source");
  return { ok: true, report: r.report, ...(r.address ? { address: r.address, size: r.size } : {}) };
}
/** (7) Permission visibility, categories only. */
export async function diagnosticPermissions(opportunityId: string): Promise<DiagResult> { return run(opportunityId, diagPermissions); }
/** (8) Manual cleanup guidance. Nothing is deleted. */
export async function diagnosticCleanupGuidance(opportunityId: string): Promise<{ ok: true; lines: string[] } | DiagStop> {
  const g = await gate(opportunityId, { touchCloud: false }); if ("stop" in g) return g.stop; return { ok: true, lines: DIAG_CLEANUP_GUIDANCE };
}
