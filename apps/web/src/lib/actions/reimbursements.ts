"use server";

import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { z } from "zod";
import { createClient } from "@/lib/supabase/server";
import type { ActionState } from "./companies";
import { callOnce, COULD_NOT_CONFIRM, databaseAnswered, freshStatus } from "./uncertain-outcome";
import { resolveInitialApprover } from "./approvals";
import { addNumberedClaimLine } from "@enginious-hr/domain";
import { DELETE_CLOSEOUT_FAILED, DELETE_LOOKUP_FAILED, DELETE_NOT_DONE, deleteRecordWithFile, discardHrUpload, evidenceOf, readBackHrUpload, removeHrFile, repeatIsThisFile, rowIdFor, signHrUpload } from "@/lib/hr-upload-server";
import { companyOfPath, msLookup, msRemove } from "@/lib/m365/hr-private";
import { refusalOf, sanitizeForStoragePath, UPLOAD_PAGE_OUT_OF_DATE, validateUploadMeta, type PrepareUploadResult } from "@/lib/upload-rules";

async function currentEmployee(supabase: Awaited<ReturnType<typeof createClient>>) {
  const {
    data: { user },
  } = await supabase.auth.getUser();
  if (!user) return null;
  const { data: employee } = await supabase
    .from("employees")
    .select("id, company_id")
    .eq("user_id", user.id)
    .is("deleted_at", null)
    .maybeSingle();
  return employee ? { ...employee, userId: user.id } : null;
}

const createClaimSchema = z.object({ currency: z.string().length(3, "3-letter currency code, e.g. AED") });

export async function createDraftClaim(_prevState: ActionState, formData: FormData): Promise<ActionState> {
  const parsed = createClaimSchema.safeParse(Object.fromEntries(formData));
  if (!parsed.success) return { error: parsed.error.issues[0]?.message ?? "Invalid input." };

  const supabase = await createClient();
  const employee = await currentEmployee(supabase);
  if (!employee) return { error: "No employee record is linked to your account." };

  const { data, error } = await supabase
    .from("reimbursement_claims")
    .insert({ employee_id: employee.id, currency: parsed.data.currency.toUpperCase() })
    .select("id")
    .single();
  if (error || !data) return { error: error?.message ?? "Could not create the claim." };

  revalidatePath("/reimbursements");
  redirect(`/reimbursements/${data.id}`);
}

const addLineSchema = z.object({
  claimId: z.string().uuid(),
  expenseDate: z.string().min(1),
  category: z.string().min(1),
  amount: z.coerce.number().positive("Amount must be greater than zero"),
  description: z.string().optional(),
});

/** `<company>/<employee>/receipts/<submission>-<name>`: the receipts bucket's convention, with the one-time submission id as the retry key. */
const receiptPath = (companyId: string, employeeId: string, submission: string, name: string) => `${companyId}/${employeeId}/receipts/${submission}-${sanitizeForStoragePath(name)}`;

/** The signed-in employee and the claim, which must be their own and still a draft (the same rule the database enforces on the lines). */
async function ownDraftClaim(supabase: Awaited<ReturnType<typeof createClient>>, claimId: string) {
  const employee = await currentEmployee(supabase);
  if (!employee) return { error: "No employee record is linked to your account." } as const;
  const { data: claim } = await supabase.from("reimbursement_claims").select("id, employee_id, status").eq("id", claimId).maybeSingle();
  if (!claim || claim.employee_id !== employee.id) return { error: "That claim was not found." } as const;
  if (claim.status !== "draft") return { error: "Receipts and lines can only be added while the claim is a draft." } as const;
  return { error: null, employee } as const;
}

/**
 * Step 1 of adding a claim line WITH a receipt (see addClaimLine). Authorises the employee for THIS claim from the database (their own, still a draft), checks the declared file
 * against the displayed limits (PDF, JPEG, PNG or WebP, up to 10 MB) and returns the one-time upload link for the private receipts bucket. Nothing is recorded.
 */
export async function prepareReceiptUpload(input: { claimId: string; submissionId: string; name: string; size: number; type: string; sha256?: string }): Promise<PrepareUploadResult> {
  const claimId = z.string().uuid().safeParse(input.claimId);
  const submission = z.string().uuid().safeParse(input.submissionId);
  if (!claimId.success) return { error: "That claim was not found." };
  if (!submission.success) return { error: UPLOAD_PAGE_OUT_OF_DATE };
  const metaError = validateUploadMeta(input);
  if (metaError) return { error: metaError };
  const supabase = await createClient();
  const own = await ownDraftClaim(supabase, claimId.data);
  if (own.error) return { error: own.error };
  return signHrUpload("receipts", receiptPath(own.employee.company_id, own.employee.id, submission.data, input.name), input);
}

/**
 * The receipt does not pass through this action (a server action accepts 1 MB by default and a Vercel function 4.5 MB): the browser sends it straight to the private bucket
 * after prepareReceiptUpload, and this action reads it back (real size and leading bytes) before the line links it. The form posts only the declared `receiptName`,
 * `receiptType` and `receiptSize`. Retry-safe for a line with a receipt: the stored path comes from the form's one-time `submissionId`, so a repeat returns the line already
 * saved instead of numbering a second one. A receipt that fails a check, or a line that cannot be saved, deletes the file again.
 */
export async function addClaimLine(_prevState: ActionState, formData: FormData): Promise<ActionState> {
  const parsed = addLineSchema.safeParse(Object.fromEntries(formData));
  if (!parsed.success) return { error: parsed.error.issues[0]?.message ?? "Invalid input." };
  const d = parsed.data;
  const legacy = formData.get("receipt");
  if (legacy instanceof File && legacy.size > 0) return { error: UPLOAD_PAGE_OUT_OF_DATE };

  const supabase = await createClient();
  const own = await ownDraftClaim(supabase, d.claimId);
  if (own.error) return { error: own.error };
  const employee = own.employee;

  let receiptFilePath: string | null = null;
  const receiptName = String(formData.get("receiptName") ?? "");
  if (receiptName) {
    const declared = { name: receiptName, type: String(formData.get("receiptType") ?? ""), size: Number(formData.get("receiptSize") ?? 0) };
    const validationError = validateUploadMeta(declared);
    if (validationError) return { error: validationError };
    const submission = z.string().uuid().safeParse(String(formData.get("submissionId") ?? ""));
    if (!submission.success) return { error: UPLOAD_PAGE_OUT_OF_DATE };
    receiptFilePath = receiptPath(employee.company_id, employee.id, submission.data, receiptName);

    // A repeat of a submission that was already saved is a success that adds nothing.
    const evidence = evidenceOf((k) => formData.get(k));
    const { data: again } = await supabase.from("reimbursement_claim_lines").select("id").eq("claim_id", d.claimId).eq("receipt_file_path", receiptFilePath).maybeSingle();
    if (again && (await repeatIsThisFile("receipts", receiptFilePath, declared, evidence))) return { error: null };
    const checked = await readBackHrUpload("receipts", receiptFilePath, declared, evidence);
    if (checked.error) return refusalOf(checked);
  }

  // Next number = highest existing + 1, retried when a simultaneous add takes it (unique (claim_id, line_no)).
  const result = await addNumberedClaimLine({
    async highestLineNo() {
      const { data, error } = await supabase
        .from("reimbursement_claim_lines")
        .select("line_no")
        .eq("claim_id", d.claimId)
        .order("line_no", { ascending: false })
        .limit(1)
        .maybeSingle();
      return { value: data?.line_no ?? null, error: error ? "Could not read this claim's lines." : null };
    },
    async insertLine(lineNo) {
      const { error } = await supabase.from("reimbursement_claim_lines").insert({
        ...(receiptFilePath ? { id: rowIdFor("reimbursement_claim_lines", d.claimId, receiptFilePath) } : {}),   // the stored key's own id: a simultaneous save of the same receipt cannot add a second line
        claim_id: d.claimId,
        line_no: lineNo,
        expense_date: d.expenseDate,
        category: d.category,
        amount: d.amount,
        description: d.description || null,
        receipt_file_path: receiptFilePath,
      });
      if (error && receiptFilePath && error.code === "23505") {
        // the primary key is the stored key's own id: a conflict on it means a simultaneous save of this very receipt already added the line, so this attempt is complete (a line-number clash is retried as before)
        const { data: same } = await supabase.from("reimbursement_claim_lines").select("id").eq("claim_id", d.claimId).eq("receipt_file_path", receiptFilePath).maybeSingle();
        if (same) return { error: null };
      }
      return { error: error ? { code: error.code, message: error.message } : null };
    },
  });
  if (!result.ok) {
    if (receiptFilePath) {
      // A simultaneous retry may have saved the line a moment earlier: then the receipt is in use and stays.
      const { data: raced } = await supabase.from("reimbursement_claim_lines").select("id").eq("claim_id", d.claimId).eq("receipt_file_path", receiptFilePath).maybeSingle();
      if (raced) return { error: null };
      // Without this, a failed line insert leaves the receipt orphaned in storage with nothing ever pointing at it.
      await discardHrUpload("receipts", receiptFilePath);
    }
    return { error: result.reason === "error" ? `Could not add the line: ${result.message}` : result.message };
  }

  revalidatePath(`/reimbursements/${d.claimId}`);
  return { error: null };
}

/**
 * Storage removal is best-effort — if it fails, the row still goes (same
 * remove-then-delete order as deleteLetter()), since a receipt with no line
 * left pointing at it is unreachable through the UI either way.
 */
export async function deleteClaimLine(lineId: string, claimId: string): Promise<{ error: string | null }> {
  const supabase = await createClient();
  const { data: line } = await supabase.from("reimbursement_claim_lines").select("receipt_file_path").eq("id", lineId).maybeSingle();
  const done = await deleteRecordWithFile("receipts", line?.receipt_file_path, () => supabase.storage.from("receipts"), async () => {
    const { data, error } = await supabase.from("reimbursement_claim_lines").delete().eq("id", lineId).select("id");
    return { error: error?.message ?? null, deleted: (data?.length ?? 0) > 0 };
  });
  revalidatePath(`/reimbursements/${claimId}`);
  return done;
}

/** The database's own refusals are written for the person; an unexpected failure gets one plain sentence instead of a raw error. */
const CLAIM_REFUSALS = /^(Add an expense before submitting\.|Claim not found|This claim |This account is not active|No approver could be resolved|No approval workflow|This workflow has no first step|The resolved approver)/;
const claimRefusal = (message: string | undefined, fallback: string) => (message && CLAIM_REFUSALS.test(message) ? message : fallback);

/**
 * One database call (submit_reimbursement_claim): the status move, the "at least one expense" rule and the routing to the first approver
 * succeed or fail together. A refusal or a routing failure leaves the claim a draft with its expenses and receipts, so it can be corrected
 * and submitted again; nothing is cancelled on failure. A repeated submit of a claim that is already waiting changes nothing.
 */
export async function submitClaim(claimId: string): Promise<{ error: string | null }> {
  const supabase = await createClient();
  const employee = await currentEmployee(supabase);
  if (!employee) return { error: "No employee record is linked to your account." };

  const resolved = await resolveInitialApprover(supabase, "reimbursement_claim", employee.company_id, employee.id, employee.userId);
  if ("error" in resolved) return resolved;

  const { data, error } = await callOnce(() => supabase.rpc("submit_reimbursement_claim", { p_claim_id: claimId }));
  revalidatePath("/reimbursements");
  revalidatePath(`/reimbursements/${claimId}`);
  revalidatePath("/approvals");
  if (data === "submitted" || data === "already_submitted") return { error: null };
  // The database refused (nothing changed): its own words when they are written for the person, one plain sentence otherwise.
  if (error && (CLAIM_REFUSALS.test(error.message ?? "") || databaseAnswered(error))) return { error: claimRefusal(error.message, "The claim was not submitted. It is still a draft: check it and try again.") };
  // No answer (lost connection or lost reply): the claim may have been submitted. Read it once; never say "still a draft" on a guess.
  const now = await freshStatus(supabase, "reimbursement_claims", claimId);
  if (now === "submitted" || now === "pending_approval") return { error: null };
  return { error: COULD_NOT_CONFIRM };
}

/**
 * One database call (cancel_reimbursement_claim): the claim is cancelled and every open approval step is closed in the same transaction,
 * so it leaves the approver's queue at once. A claim that was already decided is refused with its status; nothing reports success unless
 * the database confirmed it.
 */
export async function cancelClaim(claimId: string): Promise<{ error: string | null }> {
  const supabase = await createClient();
  const { data, error } = await callOnce(() => supabase.rpc("cancel_reimbursement_claim", { p_claim_id: claimId }));
  revalidatePath("/reimbursements");
  revalidatePath(`/reimbursements/${claimId}`);
  revalidatePath("/approvals");
  if (data === "cancelled" || data === "already_cancelled") return { error: null };
  if (error && (CLAIM_REFUSALS.test(error.message ?? "") || databaseAnswered(error))) return { error: claimRefusal(error.message, "The claim was not cancelled. Reload the page and check its status.") };
  // No answer: the claim may have been cancelled. Read it once; never say "not cancelled" on a guess.
  if ((await freshStatus(supabase, "reimbursement_claims", claimId)) === "cancelled") return { error: null };
  return { error: COULD_NOT_CONFIRM };
}

/**
 * RLS (reimbursement_delete_draft) only permits this while the claim is
 * still a draft — once submitted, "Cancel claim" above is the only way
 * out, same as leave_requests never getting a delete option either.
 * reimbursement_claim_lines cascades on delete, but their receipt files in
 * Storage don't — remove those first or they're orphaned.
 */
export async function deleteDraftClaim(claimId: string): Promise<{ error: string | null }> {
  const supabase = await createClient();
  const { data: lines } = await supabase.from("reimbursement_claim_lines").select("receipt_file_path").eq("claim_id", claimId);
  const receiptPaths = (lines ?? []).map((l) => l.receipt_file_path).filter((p): p is string => Boolean(p));
  // Microsoft references end only AFTER the claim row (and with it its lines) is really deleted; old private objects are removed first, as before.
  const inMs: string[] = [];
  for (const rp of receiptPaths) { const f = await msLookup("receipts", rp); if (f === "unreadable") return { error: DELETE_LOOKUP_FAILED }; if (f === "none") await removeHrFile("receipts", rp, () => supabase.storage.from("receipts")); else inMs.push(rp); }
  const { data, error } = await supabase.from("reimbursement_claims").delete().eq("id", claimId).select("id");
  revalidatePath("/reimbursements");
  if (error) return { error: error.message };
  if (inMs.length > 0) {
    if ((data?.length ?? 0) === 0) return { error: DELETE_NOT_DONE };
    let ok = true; for (const rp of inMs) ok = (await msRemove("receipts", rp, companyOfPath(rp))) && ok;
    if (!ok) return { error: DELETE_CLOSEOUT_FAILED };
  }
  return { error: null };
}
