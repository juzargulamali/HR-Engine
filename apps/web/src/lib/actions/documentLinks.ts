"use server";

import { z } from "zod";
import { canManageLetters, canViewEmployeeDocuments, canViewIdentityDocuments, canViewInsurance, isFinance, isHrAdmin } from "@enginious-hr/domain";
import { getCurrentSession } from "@/lib/auth/session";
import { createClient } from "@/lib/supabase/server";
import { companyOfPath, msLookup, msOpen, type HrBucket } from "@/lib/m365/hr-private";
import { expenseRpc } from "@/lib/expenses/data";

/** How long a document link works after it is issued. Long enough to open the file, short enough that a copied link is soon useless. */
const DOCUMENT_LINK_SECONDS = 60;

const input = z.object({ store: z.enum(["employee", "identity", "letter", "insurance", "receipt", "expense", "expense-proof"]), documentId: z.string().uuid() });
const NOT_AVAILABLE = "This document is not available to you, or it no longer exists.";

export type DocumentLinkResult = { url: string; error: null } | { url: null; error: string };

/**
 * One short-lived link to ONE HR document or letter, issued when the person presses View / Download (never when the page renders). The checks are
 * the ones the Documents tab applies: the row is read as the signed-in person (row level security decides whether it is visible), the same
 * page rule is applied to the document's own employee (the person themselves or the HR Admin of their company), and the private bucket's
 * own policy decides again when the link is made. Nothing about the document is written to the log.
 */
export async function openDocumentLink(store: string, documentId: string): Promise<DocumentLinkResult> {
  const parsed = input.safeParse({ store, documentId });
  if (!parsed.success) return { url: null, error: "This document could not be opened. Reload the page and try again." };
  const session = await getCurrentSession();
  if (!session) return { url: null, error: "You are signed out. Sign in and try again." };
  if (session.loadFailed) return { url: null, error: "Your access could not be checked, so the file was not opened. Try again." };

  const supabase = await createClient();
  if (parsed.data.store === "letter") {
    // A letter: HR Admin of the employee's company in any status (to review before sign-off); the employee only once it is issued.
    // The same rule as the Letters page (download-rule.ts) and the letters bucket policy.
    const { data: letter, error: letterError } = await supabase.from("generated_letters").select("employee_id, status, file_path").eq("id", parsed.data.documentId).maybeSingle();
    if (letterError) return { url: null, error: "The letter could not be loaded. Try again." };
    if (!letter) return { url: null, error: NOT_AVAILABLE };
    const { data: subject, error: subjectError } = await supabase.from("employees").select("company_id").eq("id", letter.employee_id).maybeSingle();
    if (subjectError) return { url: null, error: "The letter could not be loaded. Try again." };
    const manages = subject ? canManageLetters(session.grants, subject.company_id) : false;
    const own = session.employeeId === letter.employee_id;
    if (!(manages || (own && letter.status === "issued"))) return { url: null, error: own ? "This letter is available once it is approved." : NOT_AVAILABLE };
    if (!letter.file_path) return { url: null, error: "No file is attached to this letter." };
    const inMs = await microsoftCopy("letters", letter.file_path, subject!.company_id);   // authorised just above; Microsoft first, and an unreadable answer is never "read Supabase instead"
    if (inMs) return inMs;
    const { data: link, error: linkError } = await supabase.storage.from("letters").createSignedUrl(letter.file_path, DOCUMENT_LINK_SECONDS);
    if (linkError || !link?.signedUrl) return { url: null, error: "The file link could not be made. Try again." };
    return { url: link.signedUrl, error: null };
  }
  if (parsed.data.store === "expense" || parsed.data.store === "expense-proof") {
    // An expense's receipt for whoever may see it (claimant, the person who entered it, Finance, a reviewer of an unsplit cost): the database decides, by claim.
    // A proof of payment or later evidence is named by its own record; only those who see the whole expense get it.
    const { data: path, error: pathError } = parsed.data.store === "expense-proof"
      ? await expenseRpc(supabase, "expense_proof_path", { p_id: parsed.data.documentId })
      : await expenseRpc(supabase, "expense_receipt_path", { p_claim: parsed.data.documentId });
    if (pathError) return { url: null, error: "The file could not be loaded. Try again." };
    if (typeof path !== "string" || !path) return { url: null, error: NOT_AVAILABLE };
    const inMs = await microsoftCopy("receipts", path, companyOfPath(path));
    if (inMs) return inMs;
    const { data: link, error: linkError } = await supabase.storage.from("receipts").createSignedUrl(path, DOCUMENT_LINK_SECONDS);
    if (linkError || !link?.signedUrl) return { url: null, error: "The file link could not be made. Try again." };
    return { url: link.signedUrl, error: null };
  }
  const kind = parsed.data.store;
  const table = kind === "identity" ? "identity_documents" : kind === "insurance" ? "employee_insurance_policies" : kind === "receipt" ? "reimbursement_claim_lines" : "employee_documents";
  const bucket: HrBucket = kind === "identity" ? "identity-documents" : kind === "insurance" ? "insurance-documents" : kind === "receipt" ? "receipts" : "employee-documents";
  let employeeId: string | null; let filePath: string | null;
  if (kind === "receipt") {
    // a receipt belongs to a claim line; its claim names the employee (read as the signed-in person: row security decides visibility)
    const { data: line, error: lineError } = await supabase.from("reimbursement_claim_lines").select("claim_id, receipt_file_path").eq("id", parsed.data.documentId).maybeSingle();
    if (lineError) return { url: null, error: "The receipt could not be loaded. Try again." };
    if (!line) return { url: null, error: "This document is not available to you, or it no longer exists." };
    const { data: claim, error: claimError } = await supabase.from("reimbursement_claims").select("employee_id").eq("id", line.claim_id).maybeSingle();
    if (claimError) return { url: null, error: "The receipt could not be loaded. Try again." };
    if (!claim) return { url: null, error: NOT_AVAILABLE };
    employeeId = claim.employee_id; filePath = line.receipt_file_path;
  } else {
    const { data: doc, error } = await supabase.from(table as "identity_documents").select("employee_id, file_path").eq("id", parsed.data.documentId).maybeSingle();
    if (error) return { url: null, error: "The document could not be loaded. Try again." };
    if (!doc) return { url: null, error: "This document is not available to you, or it no longer exists." };
    employeeId = doc.employee_id; filePath = doc.file_path;
  }
  const { data: employee, error: employeeError } = await supabase.from("employees").select("company_id").eq("id", employeeId as string).maybeSingle();
  if (employeeError) return { url: null, error: "The document could not be loaded. Try again." };
  const isSelf = session.employeeId === employeeId;
  const allowed = employee
    ? kind === "identity" ? canViewIdentityDocuments(session.grants, employee.company_id, isSelf)
    : kind === "insurance" ? canViewInsurance(session.grants, employee.company_id, isSelf)
    : kind === "receipt" ? isSelf || isHrAdmin(session.grants, { companyId: employee.company_id }) || isFinance(session.grants, { companyId: employee.company_id })   // the receipts bucket policy: the claimant, HR Admin or Finance of the company
    : canViewEmployeeDocuments(session.grants, employee.company_id, isSelf)
    : false;
  if (!allowed) return { url: null, error: "This document is not available to you, or it no longer exists." };
  if (!filePath) return { url: null, error: "No file is attached to this document." };

  const inMs = await microsoftCopy(bucket, filePath, employee!.company_id);
  if (inMs) return inMs;
  const { data: signed, error: signError } = await supabase.storage.from(bucket).createSignedUrl(filePath, DOCUMENT_LINK_SECONDS);
  if (signError || !signed?.signedUrl) return { url: null, error: "The file link could not be made. Try again." };
  return { url: signed.signedUrl, error: null };
}

/** The Microsoft copy of a stored key, when there is one (decided for THIS person just now). null = no Microsoft reference: the old private bucket is read, as before. An unreadable answer refuses: it never reads another copy. */
async function microsoftCopy(bucket: HrBucket, filePath: string, companyId: string): Promise<DocumentLinkResult | null> {
  const found = await msLookup(bucket, filePath);
  if (found === "unreadable") return { url: null, error: "The file link could not be made. Try again." };
  if (found === "none") return null;
  return msOpen(bucket, filePath, companyId);
}
