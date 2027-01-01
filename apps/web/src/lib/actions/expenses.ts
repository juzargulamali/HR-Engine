"use server";

import type { Colleague } from "@/lib/expenses/data";
import { revalidatePath } from "next/cache";
import { z } from "zod";
import { createClient } from "@/lib/supabase/server";
import { evidenceOf, readBackHrUpload, removeHrFile, signHrUpload } from "@/lib/hr-upload-server";
import { createAdminClient } from "@/lib/supabase/admin";
import { sanitizeForStoragePath, UPLOAD_PAGE_OUT_OF_DATE, validateUploadMeta, type PrepareUploadResult } from "@/lib/upload-rules";
import { expenseRpc, type ExpenseJob } from "@/lib/expenses/data";
import { callOnce, COULD_NOT_CONFIRM, databaseAnswered } from "./uncertain-outcome";
import { plainMessage } from "@/lib/messages/plain";

async function self(supabase: Awaited<ReturnType<typeof createClient>>) {
  const { data: { user } } = await supabase.auth.getUser();
  if (!user) return null;
  const { data } = await supabase.from("employees").select("id, company_id").eq("user_id", user.id).is("deleted_at", null).maybeSingle();
  return data;
}

function refresh(claimId?: string | null) {
  revalidatePath("/reimbursements");
  revalidatePath("/approvals");
  revalidatePath("/");
  if (claimId) revalidatePath(`/reimbursements/${claimId}`);
}

/** The database's refusals are written for the person. No answer at all is said as such, never as "nothing changed". */
const refusal = (error: { message?: string; code?: string } | null) => (error && databaseAnswered(error) ? (plainMessage(error?.message, "That was not saved.")) : COULD_NOT_CONFIRM);

async function run<T>(fn: string, args: Record<string, unknown>) {
  const supabase = await createClient();
  return callOnce<T>(() => expenseRpc(supabase, fn, args) as PromiseLike<{ data: T | null; error: { message?: string; code?: string } | null }>);
}

export async function prepareExpenseReceipt(input: { submissionId: string; name: string; size: number; type: string; sha256?: string }): Promise<PrepareUploadResult> {
  if (!z.string().uuid().safeParse(input.submissionId).success) return { error: UPLOAD_PAGE_OUT_OF_DATE };
  const metaError = validateUploadMeta(input);
  if (metaError) return { error: metaError };
  const employee = await self(await createClient());
  if (!employee) return { error: "No employee record is linked to your account." };
  return signHrUpload("receipts", `${employee.company_id}/${employee.id}/receipts/${input.submissionId}-${sanitizeForStoragePath(input.name)}`, input);
}

const receiptSchema = z.object({ submissionId: z.string().uuid(), name: z.string().min(1), type: z.string(), size: z.number(), attemptId: z.string().optional(), sha256: z.string().optional() });
const expenseSchema = z.object({
  claimId: z.string().uuid().nullish(), version: z.number().int().nullish(), clientKey: z.string().max(100), employeeId: z.string().uuid().nullish(),
  kind: z.enum(["project", "internal"]), projectId: z.string().uuid().nullish(), jobReference: z.string().max(200).nullish(),
  expenseDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/, "Choose the date of the expense."), amount: z.number().positive("Amount must be greater than zero."),
  currency: z.string().length(3, "3-letter currency code, e.g. AED"), category: z.string().max(60).optional(), purpose: z.string().max(500).optional(),
  paidBy: z.enum(["employee", "company_card", "company_bill", "advance"]).optional(), missingReceiptReason: z.string().max(500).optional(),
  originalRequired: z.boolean().optional(), duplicateReason: z.string().max(500).optional(), batchId: z.string().uuid().nullish(),
  receipt: receiptSchema.nullish(), receiptPath: z.string().max(500).nullish(), sharedReceipt: z.boolean().optional(), linkedClaimId: z.string().uuid().nullish(),
});
export type ExpenseInput = z.input<typeof expenseSchema>;
export type ExpenseResult = { error: string | null; claimId: string | null; version: number | null; stage: string | null; duplicate?: boolean; receiptPath?: string | null; startAgain?: boolean; uncertain?: boolean; conflict?: string };

/** Reads an uploaded file back from private storage before anything refers to it. The path is rebuilt from the signed-in person, never taken from the browser. */
async function storedUpload(receipt: z.infer<typeof receiptSchema>): Promise<{ path: string; sha: string | null; error: null } | { path: null; sha: null; error: string; startAgain?: boolean }> {
  const employee = await self(await createClient());
  if (!employee) return { path: null, sha: null, error: "No employee record is linked to your account, so a file cannot be attached." };
  const path = `${employee.company_id}/${employee.id}/receipts/${receipt.submissionId}-${sanitizeForStoragePath(receipt.name)}`;
  const evidence = evidenceOf((k) => (k === "attemptId" ? receipt.attemptId : k === "fileSha256" ? receipt.sha256 : null));
  const checked = await readBackHrUpload("receipts", path, receipt, evidence);
  if (checked.error) return { path: null, sha: null, error: checked.error, startAgain: "startAgain" in checked };
  return { path, sha: receipt.sha256 || null, error: null };
}

/** Removes a file that was uploaded for an expense that was never saved. The database says whether anything at all refers to it; only then is it removed. */
export async function discardUnusedReceipt(path: string): Promise<void> {
  await discardOne(path, false);
}

/** The database checks again that nothing refers to the file and records the discard; only then is it removed, through the file store's own lifecycle. */
async function discardOne(path: string, recovery: boolean): Promise<boolean> {
  if (typeof path !== "string" || path.length > 500) return false;
  const { data } = await run<boolean>("expense_discard_upload", { p_name: path, p_recovery: recovery });
  if (data !== true) return false;
  const supabase = createAdminClient();
  return (await removeHrFile("receipts", path, () => supabase.storage.from("receipts")).catch(() => "left_in_place")) === "removed";
}

/** The person's own uploads that nothing refers to, removed when they ask. `removed` counts files actually removed. */
export async function removeUnusedUploads(paths: string[]): Promise<{ removed: number; asked: number }> {
  const list = (Array.isArray(paths) ? paths : []).slice(0, 50);
  let removed = 0;
  for (const p of list) if (await discardOne(p, true)) removed++;
  refresh();
  return { removed, asked: list.length };
}

export async function discardBatch(batch: string, version: number): Promise<{ error: string | null }> {
  if (!z.string().uuid().safeParse(batch).success || !Number.isInteger(version)) return { error: "That batch was not found." };
  const done = await run<string[]>("expense_batch_discard", { p_batch: batch, p_version: version });
  if (done.error || !Array.isArray(done.data)) return { error: refusal(done.error) };
  for (const p of done.data) await discardOne(p, false);
  revalidatePath("/reimbursements/import");
  return { error: null };
}

type Saved = { claim_id: string; version: number; stage: string; replayed?: boolean; same?: boolean; saved?: { amount: number; currency: string; expense_date: string; purpose: string | null } };

/** What an earlier attempt saved, in words, when it is not what is on screen (or a decision has been taken on it since). */
function savedElsewhere(found: Saved): string {
  const s = found.saved;
  const what = s ? `${s.currency} ${s.amount}, dated ${s.expense_date}${s.purpose ? `, “${s.purpose}”` : ""}` : "";
  if (found.stage === "returned") return "This was already saved and sent, and has since been returned. Nothing on this screen was saved or sent. Open it to read why, then send it again from there.";
  if (found.stage === "rejected" || found.stage === "withdrawn") return `This was already saved and has since been ${found.stage}. Nothing on this screen was saved or sent. Open it to check.`;
  if (found.stage === "draft") return `An earlier attempt is saved as a draft with different details: ${what}. Nothing was changed or sent. Open it to check, then send it from there.`;
  return `This was already sent with different details: ${what}. Nothing on this screen was saved. Open it to check.`;
}

/** One button: the expense is saved (retry-safe on its client key) and sent. A refusal at sending leaves the saved draft, which the next press reuses. */
export async function saveExpense(raw: ExpenseInput): Promise<ExpenseResult> {
  const none = { claimId: raw.claimId ?? null, version: raw.version ?? null, stage: null };
  const parsed = expenseSchema.safeParse(raw);
  if (!parsed.success) return { ...none, error: parsed.error.issues[0]?.message ?? "Check the details." };
  const d = parsed.data;
  const supabase = await createClient();
  let path = d.receiptPath ?? null;
  let sha: string | null = null;
  if (d.receipt) {
    const stored = await storedUpload(d.receipt);
    // Nothing has been written yet at this point, so what is (and is not) saved is known.
    if (stored.error !== null) return { ...none, error: `${stored.error} ${d.claimId ? "Your saved draft is unchanged." : "Nothing was saved this time."}`, startAgain: stored.startAgain };
    path = stored.path;
    sha = stored.sha;
  }
  const write = (claimId: string | null, version: number | null) => run<Saved>("expense_save", {
    p: {
      claim_id: claimId, version, client_key: d.clientKey, employee_id: d.employeeId ?? null, kind: d.kind, project_id: d.projectId ?? null,
      job_reference: d.jobReference ?? null, expense_date: d.expenseDate, amount: d.amount, currency: d.currency, category: d.category ?? null, purpose: d.purpose ?? null,
      paid_by: d.paidBy ?? "employee", missing_receipt_reason: d.missingReceiptReason ?? null, original_required: d.originalRequired ?? false,
      receipt_path: path, receipt_sha256: sha, batch_id: d.batchId ?? null, shared_receipt: d.sharedReceipt ? "true" : null, linked_claim_id: d.linkedClaimId ?? null,
    },
  });
  const saved = await write(d.claimId ?? null, d.version ?? null);
  // The same key found the expense an earlier attempt made and its answer was lost. It goes on only if it is exactly what is on screen; the version
  // just read is no proof the person saw it. Otherwise nothing is written or sent, and they open what was saved.
  const found = saved.data;
  if (!d.claimId && found?.replayed && (!found.same || ["returned", "rejected", "withdrawn"].includes(found.stage))) {
    return { ...none, receiptPath: path, stage: found.stage, error: savedElsewhere(found), conflict: found.claim_id };
  }
  if (!saved.data) return { ...none, error: refusal(saved.error), receiptPath: path, uncertain: !(saved.error && databaseAnswered(saved.error)), conflict: d.claimId && saved.error?.code === "P0001" ? d.claimId : undefined };
  const at = { claimId: saved.data.claim_id, version: saved.data.version, receiptPath: path };
  if (!["draft", "returned"].includes(saved.data.stage)) { refresh(at.claimId); return { ...at, stage: saved.data.stage, error: null }; }
  const sent = await run<{ stage: string }>("expense_submit", { p_claim: at.claimId, p_version: at.version, p_duplicate_reason: d.duplicateReason ?? null });
  refresh(at.claimId);
  if (!sent.data) {
    // The draft is confirmed saved (it was read back above); only the sending failed or went unanswered, and each is said as such.
    const error = sent.error && databaseAnswered(sent.error)
      ? `Saved as a draft, but not sent. ${plainMessage(sent.error.message, "Open the draft to check it, then send it.")}`
      : "Saved as a draft. We couldn’t confirm that it was sent. Open it to check before sending it again.";
    return { ...at, stage: "draft", error, duplicate: sent.error?.code === "23505" };
  }
  return { ...at, stage: sent.data.stage, error: null };
}

/** A direct reimbursement or later evidence: the file is read back first, then recorded with it. */
export async function attachProof(input: { kind: "pay"; claimId: string; paidOn: string; amount: number; currency: string; reference: string; receipt: ExpenseInput["receipt"] }
  | { kind: "evidence"; claimId: string; note: string; receipt: ExpenseInput["receipt"] }): Promise<{ error: string | null; startAgain?: boolean }> {
  const receipt = receiptSchema.safeParse(input.receipt);
  if (!z.string().uuid().safeParse(input.claimId).success) return { error: "Check the details and try again." };
  if (!receipt.success) return { error: input.kind === "pay" ? "Attach the proof of payment." : "Attach the new evidence." };
  const stored = await storedUpload(receipt.data);
  if (stored.error !== null) return { error: stored.error, startAgain: stored.startAgain };
  const done = input.kind === "pay"
    ? await run("expense_record_payment", { p_claim: input.claimId, p_paid_on: input.paidOn, p_amount: input.amount, p_currency: input.currency, p_reference: input.reference, p_note: null, p_evidence_path: stored.path, p_evidence_sha256: stored.sha })
    : await run("expense_add_evidence", { p_claim: input.claimId, p_path: stored.path, p_sha256: stored.sha, p_note: input.note });
  refresh(input.claimId);
  return { error: done.error ? refusal(done.error) : null };
}

/** The claimant's proof of a direct payment made under the manager's approval. Recording it is not payment: the approver confirms. */
export async function attachDirectProof(input: { claimId: string; paidOn: string; reference: string; replaces: string | null; receipt: ExpenseInput["receipt"] }): Promise<{ error: string | null; startAgain?: boolean }> {
  const receipt = receiptSchema.safeParse(input.receipt);
  if (!z.string().uuid().safeParse(input.claimId).success) return { error: "Check the details and try again." };
  if (!receipt.success) return { error: "Attach the proof of payment." };
  const stored = await storedUpload(receipt.data);
  if (stored.error !== null) return { error: stored.error, startAgain: stored.startAgain };
  const done = await run("expense_direct_proof", { p_claim: input.claimId, p_paid_on: input.paidOn, p_reference: input.reference, p_evidence_path: stored.path, p_evidence_sha256: stored.sha, p_replaces: input.replaces });
  refresh(input.claimId);
  return { error: done.error ? refusal(done.error) : null };
}

/** A bank reversal of a direct payment, with its evidence. It changes no money: a second Finance person checks it first. */
export async function attachReversal(input: { claimId: string; paymentId: string; amount: number; reversedOn: string; reason: string; receipt: ExpenseInput["receipt"] }): Promise<{ error: string | null; startAgain?: boolean }> {
  const receipt = receiptSchema.safeParse(input.receipt);
  if (![input.claimId, input.paymentId].every((v) => z.string().uuid().safeParse(v).success) || !(input.amount > 0)) return { error: "Check the details and try again." };
  if (!receipt.success) return { error: "Attach the bank evidence." };
  const stored = await storedUpload(receipt.data);
  if (stored.error !== null) return { error: stored.error, startAgain: stored.startAgain };
  const done = await run("expense_reversal_report", { p_payment: input.paymentId, p_amount: input.amount, p_reversed_on: input.reversedOn, p_reason: input.reason, p_evidence_path: stored.path, p_evidence_sha256: stored.sha });
  refresh(input.claimId);
  return { error: done.error ? refusal(done.error) : null };
}

/** The jobs that can be used for a cost of this date. `null` = they could not be read. */
export async function jobsOn(date: string, employeeId: string | null): Promise<ExpenseJob[] | null> {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) return null;
  const { data, error } = await run<ExpenseJob[]>("expense_jobs", { p_query: null, p_on: date, p_for_employee: employeeId });
  return error ? null : data ?? [];
}

/**
 * One person found by their exact name or employee number, for an entry on their behalf: the only way to reach somebody who has left, who is never
 * listed. The database decides who may be found. `null` = the search could not be made.
 */
export async function findColleague(query: string): Promise<Colleague[] | null> {
  const q = String(query ?? "").trim();
  if (!q || q.length > 200) return [];
  const { data, error } = await run<Colleague[]>("expense_colleagues", { p_query: q });
  if (error) return null;
  const wanted = q.toLowerCase();
  // only exact matches are offered here; the listed people are already in the list
  return (data ?? []).filter((c) => c.employee_number.toLowerCase() === wanted || c.name.toLowerCase().split(", left ")[0] === wanted);
}

export async function routePreview(kind: "project" | "internal", projectId: string | null, employeeId: string | null): Promise<string | null> {
  const { data } = await run<string>("expense_route_preview", { p_kind: kind, p_project: projectId, p_employee: employeeId });
  return data ?? null;
}

const id = z.string().uuid();
const note = z.string().trim().max(500);
/** Every decision a person can take on one expense, with exactly the arguments the database function takes. */
const ACTIONS = {
  withdraw: ["expense_withdraw", z.object({ p_claim: id })],
  confirm: ["expense_confirm", z.object({ p_claim: id, p_version: z.number(), p_accept: z.boolean(), p_note: note.nullish() })],
  confirmOffline: ["expense_confirm_offline", z.object({ p_claim: id, p_version: z.number(), p_how: note })],
  resolveStranded: ["expense_resolve_stranded", z.object({ p_claim: id, p_version: z.number(), p_reason: note })],
  review: ["expense_review", z.object({ p_claim: id, p_version: z.number(), p_decision: z.enum(["approve", "return", "reject"]), p_reason: note.nullish() })],
  finance: ["expense_finance_decide", z.object({ p_claim: id, p_version: z.number(), p_decision: z.enum(["approve", "return", "reject"]), p: z.record(z.string(), z.union([z.string().max(500), z.boolean()])) })],
  founder: ["expense_founder_decide", z.object({ p_claim: id, p_version: z.number(), p_approve: z.boolean(), p_reason: note.nullish() })],
  split: ["expense_split", z.object({ p_claim: id, p_version: z.number(), p_parts: z.array(z.object({ project_id: id.nullable(), amount: z.number().positive(), covers: z.string().max(200).optional() })).min(1).max(20) })],
  convert: ["expense_convert", z.object({ p_claim: id, p_version: z.number(), p_rate: z.number().positive(), p_source: note, p_date: z.string(), p_seq: z.number().nullish() })],
  routeJob: ["expense_route_job", z.object({ p_claim: id, p_project: id, p_reason: note })],
  cover: ["expense_set_cover", z.object({ p_claim: id, p_user: id.nullable(), p_reason: note, p_until: z.string().nullish() })],
  original: ["expense_record_original", z.object({ p_claim: id, p_note: note.nullish() })],
  reopen: ["expense_reopen", z.object({ p_claim: id, p_reason: note })],
  resolveEvidence: ["expense_resolve_evidence", z.object({ p_evidence: id, p_outcome: note })],
  reversePayment: ["expense_reverse_payment", z.object({ p_payment: id, p_reason: note })],
} as const;
export type ExpenseActionName = keyof typeof ACTIONS;

export async function expenseAction(name: ExpenseActionName, args: Record<string, unknown>, claimId: string): Promise<{ error: string | null }> {
  const entry = ACTIONS[name];
  const parsed = entry?.[1].safeParse(args);
  if (!parsed?.success) return { error: "Check the details and try again." };
  const supabase = await createClient();
  const { error } = await callOnce(() => expenseRpc(supabase, entry[0], parsed.data as Record<string, unknown>));
  refresh(claimId);
  return { error: error ? refusal(error) : null };
}

export async function classifyDraft(claimId: string, kind: "project" | "internal", projectId: string | null, jobReference: string | null): Promise<{ error: string | null }> {
  const made = await run<unknown>("expense_classify", { p_claim: claimId, p_kind: kind, p_project: projectId, p_job_reference: jobReference });
  if (made.error) return { error: refusal(made.error) };
  const supabase = await createClient();
  const list = await expenseRpc(supabase, "expense_list");
  const drafts = (Array.isArray(list.data) ? (list.data as { claim_id: string; stage: string; version: number; mine: boolean; batch_id: string | null }[]) : []).filter((r) => r.stage === "draft" && r.mine && !r.batch_id);
  const ids = new Set(((made.data as unknown[] | null) ?? []).flat().map(String));
  let problem: string | null = null;
  for (const r of drafts.filter((x) => x.claim_id === claimId || ids.has(x.claim_id))) {
    const sent = await run("expense_submit", { p_claim: r.claim_id, p_version: r.version });
    if (sent.error) problem = refusal(sent.error);
  }
  refresh(claimId);
  return { error: problem };
}
