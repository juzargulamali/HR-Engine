"use server";

import { revalidatePath } from "next/cache";
import { z } from "zod";
import { createClient } from "@/lib/supabase/server";
import { evidenceOf, readBackHrUpload, signHrUpload } from "@/lib/hr-upload-server";
import { sanitizeForStoragePath, UPLOAD_PAGE_OUT_OF_DATE, validateUploadMeta, type PrepareUploadResult } from "@/lib/upload-rules";
import { expenseRpc } from "@/lib/expenses/data";
import { callOnce, COULD_NOT_CONFIRM, databaseAnswered } from "./uncertain-outcome";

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
const refusal = (error: { message?: string; code?: string } | null) => (error && databaseAnswered(error) ? (error.message ?? "That was not saved.") : COULD_NOT_CONFIRM);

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
  receipt: receiptSchema.nullish(), receiptPath: z.string().max(500).nullish(), sharedReceipt: z.boolean().optional(),
});
export type ExpenseInput = z.input<typeof expenseSchema>;
export type ExpenseResult = { error: string | null; claimId: string | null; version: number | null; stage: string | null; duplicate?: boolean; receiptPath?: string | null; startAgain?: boolean };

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
    const employee = await self(supabase);
    if (!employee) return { ...none, error: "No employee record is linked to your account, so a receipt cannot be attached." };
    path = `${employee.company_id}/${employee.id}/receipts/${d.receipt.submissionId}-${sanitizeForStoragePath(d.receipt.name)}`;
    const evidence = evidenceOf((k) => (k === "attemptId" ? d.receipt?.attemptId : k === "fileSha256" ? d.receipt?.sha256 : null));
    const checked = await readBackHrUpload("receipts", path, d.receipt, evidence);
    if (checked.error) return { ...none, error: checked.error, startAgain: "startAgain" in checked };
    sha = d.receipt.sha256 || null;
  }
  const saved = await run<{ claim_id: string; version: number; stage: string }>("expense_save", {
    p: {
      claim_id: d.claimId ?? null, version: d.version ?? null, client_key: d.clientKey, employee_id: d.employeeId ?? null, kind: d.kind, project_id: d.projectId ?? null,
      job_reference: d.jobReference ?? null, expense_date: d.expenseDate, amount: d.amount, currency: d.currency, category: d.category ?? null, purpose: d.purpose ?? null,
      paid_by: d.paidBy ?? "employee", missing_receipt_reason: d.missingReceiptReason ?? null, original_required: d.originalRequired ?? false,
      receipt_path: path, receipt_sha256: sha, batch_id: d.batchId ?? null, shared_receipt: d.sharedReceipt ? "true" : null,
    },
  });
  if (!saved.data) return { ...none, error: refusal(saved.error), receiptPath: path };
  const at = { claimId: saved.data.claim_id, version: saved.data.version, receiptPath: path };
  if (!["draft", "returned"].includes(saved.data.stage)) { refresh(at.claimId); return { ...at, stage: saved.data.stage, error: null }; }
  const sent = await run<{ stage: string }>("expense_submit", { p_claim: at.claimId, p_version: at.version, p_duplicate_reason: d.duplicateReason ?? null });
  refresh(at.claimId);
  if (!sent.data) return { ...at, stage: "draft", error: refusal(sent.error), duplicate: sent.error?.code === "23505" };
  return { ...at, stage: sent.data.stage, error: null };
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
  review: ["expense_review", z.object({ p_claim: id, p_version: z.number(), p_decision: z.enum(["approve", "return", "reject"]), p_reason: note.nullish() })],
  finance: ["expense_finance_decide", z.object({ p_claim: id, p_version: z.number(), p_decision: z.enum(["approve", "return", "reject"]), p: z.record(z.string(), z.union([z.string().max(500), z.boolean()])) })],
  founder: ["expense_founder_decide", z.object({ p_claim: id, p_version: z.number(), p_approve: z.boolean(), p_reason: note.nullish() })],
  split: ["expense_split", z.object({ p_claim: id, p_version: z.number(), p_parts: z.array(z.object({ project_id: id.nullable(), amount: z.number().positive() })).min(1).max(20) })],
  convert: ["expense_convert", z.object({ p_claim: id, p_version: z.number(), p_rate: z.number().positive(), p_source: note, p_date: z.string(), p_seq: z.number().nullish() })],
  routeJob: ["expense_route_job", z.object({ p_claim: id, p_project: id, p_reason: note })],
  cover: ["expense_set_cover", z.object({ p_claim: id, p_user: id.nullable(), p_reason: note })],
  original: ["expense_record_original", z.object({ p_claim: id, p_note: note.nullish() })],
  reopen: ["expense_reopen", z.object({ p_claim: id, p_reason: note })],
  pay: ["expense_record_payment", z.object({ p_claim: id, p_paid_on: z.string(), p_amount: z.number().positive(), p_currency: z.string().length(3), p_reference: note, p_note: note.nullish() })],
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
