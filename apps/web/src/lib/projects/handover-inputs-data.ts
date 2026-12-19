import "server-only";
import type { SupabaseClient } from "@supabase/supabase-js";
import { createClient } from "@/lib/supabase/server";

// The inputs Sales chose to hand over (migration 20270124000400). The database decides who may see them (proj_handover_inputs); a read that fails is reported as "failed",
// never as "none chosen" and never as "no access" (a refusal is "denied").
export type HandoverInputState = "available" | "withdrawn" | "unavailable";
export type ReviewState = "with_handover" | "awaiting_review" | "reviewed";
export interface HandoverInput { id: string; fileId: string; label: string; name: string | null; mimeType: string | null; sizeBytes: number | null; language: "en" | "ar" | "both"; selectedAt: string; receivedAt: string | null; state: HandoverInputState; reviewState: ReviewState; replaces: string | null; replacedBy: string | null }
export type HandoverInputsResult = { kind: "ok"; inputs: HandoverInput[] } | { kind: "denied" } | { kind: "failed" };

type Raw = { id: string; file_id: string; label: string | null; name: string | null; mime_type: string | null; size_bytes: number | null; language: "en" | "ar" | "both"; selected_at: string; received_at: string | null; state: HandoverInputState; review_state: ReviewState; replaces: string | null; replaced_by: string | null };

/** asProject = the project screens: a person who is also in Sales is then read as the project audience only (approved inputs, nothing about unavailable files). */
export async function loadHandoverInputs(handoverId: string, client?: SupabaseClient, asProject = false): Promise<HandoverInputsResult> {
  try {
    const db = client ?? ((await createClient()) as unknown as SupabaseClient);
    const { data, error } = await db.rpc("proj_handover_inputs", { p_handover_id: handoverId, p_as_project: asProject });
    if (error) {
      if (/not allowed|42501/i.test(`${error.code ?? ""} ${error.message}`)) return { kind: "denied" };
      console.error("[projects] handover inputs read failed", error.message);
      return { kind: "failed" };
    }
    return { kind: "ok", inputs: ((data ?? []) as Raw[]).map((r) => ({ id: r.id, fileId: r.file_id, label: r.label ?? r.name ?? "File", name: r.name, mimeType: r.mime_type, sizeBytes: r.size_bytes, language: r.language ?? "both", selectedAt: r.selected_at, receivedAt: r.received_at, state: r.state, reviewState: r.review_state ?? "with_handover", replaces: r.replaces ?? null, replacedBy: r.replaced_by ?? null })) };
  } catch (e) {
    console.error("[projects] handover inputs read threw", e);
    return { kind: "failed" };
  }
}

/** The enquiry's own files that may be OFFERED for hand-over: uploaded, not removed, not a priced or authorising original, and a type the PM can preview. Read as the signed-in person. */
export interface OfferableFile { id: string; label: string; name: string; sizeBytes: number | null; purpose: string }
export type OfferableResult = { kind: "ok"; files: OfferableFile[] } | { kind: "failed" };
export async function loadOfferableFiles(opportunityId: string, client?: SupabaseClient): Promise<OfferableResult> {
  try {
    const db = client ?? ((await createClient()) as unknown as SupabaseClient);
    const [files, proposals] = await Promise.all([
      db.from("crm_files").select("id, label, original_name, size_bytes, purpose, mime_type, kind, deleted_at")
        .eq("opportunity_id", opportunityId).eq("kind", "file").is("deleted_at", null).not("purpose", "in", "(purchase_order,proposal,authorised_email)")
        .in("mime_type", ["application/pdf", "image/jpeg", "image/png", "image/webp"]).order("created_at", { ascending: false }),
      db.from("crm_proposals").select("file_id").eq("opportunity_id", opportunityId).not("file_id", "is", null),
    ]);
    if (files.error || proposals.error) { console.error("[crm] offerable files read failed", (files.error ?? proposals.error)?.message); return { kind: "failed" }; }
    const linked = new Set((proposals.data ?? []).map((p: { file_id: string }) => p.file_id));     // a proposal-linked file is never offered, whatever it is labelled
    return { kind: "ok", files: (files.data ?? []).filter((f: { id: string }) => !linked.has(f.id)).map((f: { id: string; label: string | null; original_name: string | null; size_bytes: number | null; purpose: string }) => ({ id: f.id, label: f.label ?? f.original_name ?? "File", name: f.original_name ?? "", sizeBytes: f.size_bytes, purpose: f.purpose })) };
  } catch (e) { console.error("[crm] offerable files read threw", e); return { kind: "failed" }; }
}

/** The accepted handover behind a project (null when none), then its inputs as this member may see them. A failed read is "failed", never "no files". */
export async function loadProjectSalesInputs(projectId: string, client?: SupabaseClient): Promise<{ kind: "none" } | { kind: "failed" } | { kind: "ok"; handoverId: string; inputs: HandoverInput[] }> {
  try {
    const db = client ?? ((await createClient()) as unknown as SupabaseClient);
    const h = await db.rpc("proj_project_handover_id", { p_project_id: projectId });
    if (h.error) { console.error("[projects] project handover lookup failed", h.error.message); return { kind: "failed" }; }
    if (!h.data) return { kind: "none" };
    const r = await loadHandoverInputs(String(h.data), db, true);
    if (r.kind === "failed") return { kind: "failed" };
    if (r.kind === "denied") return { kind: "none" };
    return { kind: "ok", handoverId: String(h.data), inputs: r.inputs };
  } catch (e) { console.error("[projects] project sales inputs threw", e); return { kind: "failed" }; }
}

export type AwaitingReview = { projectId: string; projectName: string; awaiting: number };
export async function loadSalesInputsAwaitingReview(client?: SupabaseClient): Promise<{ kind: "ok"; rows: AwaitingReview[] } | { kind: "failed" }> {
  try {
    const db = client ?? ((await createClient()) as unknown as SupabaseClient);
    const { data, error } = await db.rpc("proj_sales_inputs_awaiting_review");
    if (error) { console.error("[projects] sales inputs awaiting review failed", error.message); return { kind: "failed" }; }
    return { kind: "ok", rows: ((data ?? []) as { project_id: string; project_name: string; awaiting: number }[]).map((r) => ({ projectId: r.project_id, projectName: r.project_name, awaiting: r.awaiting })) };
  } catch (e) { console.error("[projects] sales inputs awaiting review threw", e); return { kind: "failed" }; }
}
