"use server";

import { revalidatePath } from "next/cache";
import { createClient } from "@/lib/supabase/server";
import { postLeaveLedgerAdjustment } from "./ledgerAdjustments";
import { plainMessage } from "@/lib/messages/plain";

interface AdjustBalancePayload {
  employee_id: string;
  leave_type_code: string;
  amount_days: number;
  note?: string;
}

/**
 * Authorize an AI draft — docs/04-user-journeys.md §4.11 step 3: this
 * calls the exact same Server Action a manual correction would, under HR
 * Admin's own identity/RLS, pre-filled from the draft. There is no
 * separate write path for AI-originated changes; if the normal action
 * rejects the payload, the draft stays pending and nothing changes.
 */
export async function authorizeAiDraft(draftId: string): Promise<{ error: string | null; notice?: string }> {
  const supabase = await createClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();
  if (!user) return { error: "Not signed in." };

  const { data: draft } = await supabase.from("ai_drafts").select("entity_type, proposed_action, proposed_payload, status").eq("id", draftId).maybeSingle();
  if (!draft) return { error: "Draft not found." };
  if (draft.status !== "draft") return { error: "This draft has already been decided." };

  // Atomically claim the draft before doing anything consequential. The
  // status check above is a plain SELECT with no lock, so a double-clicked
  // "Authorize" (draft-decision-buttons.tsx only disables the button
  // client-side once React re-renders, not before) could otherwise let two
  // concurrent calls both pass it and both post the ledger adjustment
  // below, double-correcting the employee's balance. The .eq("status",
  // "draft") makes this a compare-and-swap: only the request that actually
  // flips the row from draft to authorized proceeds.
  const { data: claimed } = await supabase
    .from("ai_drafts")
    .update({ status: "authorized", authorized_by: user.id, authorized_at: new Date().toISOString() })
    .eq("id", draftId)
    .eq("status", "draft")
    .select("id")
    .maybeSingle();
  if (!claimed) return { error: "This draft has already been decided." };

  let referenceId: string | undefined;
  if (draft.entity_type === "leave_ledger" && draft.proposed_action === "adjust_balance") {
    const payload = draft.proposed_payload as unknown as AdjustBalancePayload;
    const result = await postLeaveLedgerAdjustment({
      employeeId: payload.employee_id,
      leaveTypeCode: payload.leave_type_code,
      amountDays: payload.amount_days,
      note: payload.note,
      // HR Batch 1: authorising no longer posts. It prepares the change for a second HR Admin; the same draft always prepares the same change.
      reference: `HR suggestion ${draftId}`,
      idempotencyKey: `ai-draft:${draftId}`,
    });
    if (result.error) {
      // Undo the claim so the draft goes back to "draft" and can be
      // retried, instead of being stuck "authorized" with no ledger entry
      // actually behind it.
      await supabase.from("ai_drafts").update({ status: "draft", authorized_by: null, authorized_at: null }).eq("id", draftId);
      return result;
    }
    // The back-link is the prepared change (leave_balance_change_reviews); the ledger entry is linked from it once a second HR Admin approves.
    referenceId = result.reviewId;
  } else {
    await supabase.from("ai_drafts").update({ status: "draft", authorized_by: null, authorized_at: null }).eq("id", draftId);
    return { error: `No authorize handler is wired up yet for ${draft.entity_type}/${draft.proposed_action}.` };
  }

  const { error } = await supabase.from("ai_drafts").update({ reference_id: referenceId }).eq("id", draftId);
  if (error) return { error: plainMessage(error.message) };

  revalidatePath("/ai-suggestions");
  return { error: null, notice: "Sent to a second HR Admin for review. Nothing has been posted: the balance changes only when a different HR Admin approves it on the employee's Leave tab." };
}

export async function rejectAiDraft(draftId: string): Promise<{ error: string | null }> {
  const supabase = await createClient();
  // Reject only a pending draft, and report success only when exactly one row changed (a zero-row update is not a rejection).
  const { data, error } = await supabase.from("ai_drafts").update({ status: "rejected" }).eq("id", draftId).eq("status", "draft").select("id");
  if (error || !data || data.length !== 1) {
    return { error: "Could not reject this suggestion. It may already have been decided, or you may not have access to it." };
  }
  revalidatePath("/ai-suggestions");
  return { error: null };
}
