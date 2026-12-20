"use server";

import { z } from "zod";
import { revalidatePath } from "next/cache";
import type { SupabaseClient } from "@supabase/supabase-js";
import { createClient } from "@/lib/supabase/server";
import { friendlyCrmError } from "@/lib/crm/errors";
import type { ActionState } from "./companies";

// The enquiry document checklist (migration 20270124000600). The database decides who may change it (the enquiry owner or a founder); a peer can read it.
const uuid = z.string().uuid();
const db = async () => (await createClient()) as unknown as SupabaseClient;
const KINDS = ["client_brief", "purchase_order", "technical_drawing", "site_photos", "other"] as const;
const STATES = ["awaiting_client", "received", "needs_revision", "not_needed"] as const;

// A row is changed by its id and the revision the screen was showing. The database compares them under a row lock: a row that was removed, or changed by someone else since the screen loaded, is refused
// with a plain sentence, never overwritten or recreated. When that happens the page is refreshed so the person sees the latest record.
// (SQLSTATE 40001 is never used for these: PostgREST retries it and never answers. The refusals are 23514 with these sentences.)
const isConflict = (e: { code?: string; message: string }) => /changed by someone else|removed from the list by someone else/i.test(e.message);
const stripCode = (m: string) => m.replace(/^\d{5}:\s*/, "");

/** Change what a row says: where it stands, the next action and its file (attaching a file is state "received" with that file). Who chases is `setFileRequestOwner`. */
export async function saveFileRequest(input: { opportunityId: string; requestId: string; expectedRevision: number; state: string; nextAction?: string; fileId?: string | null }): Promise<ActionState> {
  const p = z.object({ opportunityId: uuid, requestId: uuid, expectedRevision: z.number().int().min(1), state: z.enum(STATES), nextAction: z.string().trim().max(300).optional(), fileId: uuid.nullish() }).safeParse(input);
  if (!p.success) return { error: p.error.issues[0]?.message ?? "Check the details." };
  if (p.data.state === "received" && !p.data.fileId) return { error: "Choose the file that was received. It must already be on this enquiry, so nothing is uploaded twice." };
  const { error } = await (await db()).rpc("crm_file_request_save", { p_request_id: p.data.requestId, p_expected_revision: p.data.expectedRevision, p_state: p.data.state, p_next_action: p.data.nextAction ?? null, p_file_id: p.data.fileId ?? null });
  if (error) { if (isConflict(error)) revalidatePath(`/sales/opportunities/${p.data.opportunityId}`); return { error: friendlyCrmError(stripCode(error.message)) }; }
  revalidatePath(`/sales/opportunities/${p.data.opportunityId}`);
  return { error: null };
}

/** Change only who chases a document. Nothing else on the row is written, so a file attached or a state set by someone else in the meantime stays. */
export async function setFileRequestOwner(input: { opportunityId: string; requestId: string; ownerId?: string | null }): Promise<ActionState> {
  const p = z.object({ opportunityId: uuid, requestId: uuid, ownerId: uuid.nullish() }).safeParse(input);
  if (!p.success) return { error: "Choose who chases this." };
  const { error } = await (await db()).rpc("crm_file_request_set_owner", { p_request_id: p.data.requestId, p_owner: p.data.ownerId ?? null });
  if (error) { if (isConflict(error)) revalidatePath(`/sales/opportunities/${p.data.opportunityId}`); return { error: friendlyCrmError(stripCode(error.message)) }; }
  revalidatePath(`/sales/opportunities/${p.data.opportunityId}`);
  return { error: null };
}

// ADD a requirement: never edits an existing one. The database refuses a name that is already on the list, compared without case or extra spaces (and says so), so a Received row keeps its file, owner and kind.
export async function addFileRequest(input: { opportunityId: string; label: string; kind: string; ownerId?: string | null }): Promise<ActionState> {
  const p = z.object({ opportunityId: uuid, label: z.string().trim().min(1, "Name the document.").max(120), kind: z.enum(KINDS), ownerId: uuid.nullish() }).safeParse(input);
  if (!p.success) return { error: p.error.issues[0]?.message ?? "Check the details." };
  const { error } = await (await db()).rpc("crm_file_request_add", { p_opportunity_id: p.data.opportunityId, p_label: p.data.label, p_kind: p.data.kind, p_owner: p.data.ownerId ?? null });
  if (error) return { error: friendlyCrmError(error.message) };
  revalidatePath(`/sales/opportunities/${p.data.opportunityId}`);
  return { error: null };
}

export async function removeFileRequest(opportunityId: string, requestId: string, expectedRevision: number): Promise<ActionState> {
  if (!uuid.safeParse(opportunityId).success || !uuid.safeParse(requestId).success || !Number.isInteger(expectedRevision) || expectedRevision < 1) return { error: "Missing item." };
  const { error } = await (await db()).rpc("crm_file_request_remove", { p_request_id: requestId, p_expected_revision: expectedRevision });
  if (error) { if (isConflict(error)) revalidatePath(`/sales/opportunities/${opportunityId}`); return { error: friendlyCrmError(stripCode(error.message)) }; }
  revalidatePath(`/sales/opportunities/${opportunityId}`);
  return { error: null };
}
