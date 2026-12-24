"use server";

import { z } from "zod";
import { canManageLetters, canViewEmployeeDocuments, canViewIdentityDocuments } from "@enginious-hr/domain";
import { getCurrentSession } from "@/lib/auth/session";
import { createClient } from "@/lib/supabase/server";

/** How long a document link works after it is issued. Long enough to open the file, short enough that a copied link is soon useless. */
const DOCUMENT_LINK_SECONDS = 60;

const input = z.object({ store: z.enum(["employee", "identity", "letter"]), documentId: z.string().uuid() });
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
    const { data: link, error: linkError } = await supabase.storage.from("letters").createSignedUrl(letter.file_path, DOCUMENT_LINK_SECONDS);
    if (linkError || !link?.signedUrl) return { url: null, error: "The file link could not be made. Try again." };
    return { url: link.signedUrl, error: null };
  }
  const table = parsed.data.store === "identity" ? "identity_documents" : "employee_documents";
  const bucket = parsed.data.store === "identity" ? "identity-documents" : "employee-documents";
  const { data: doc, error } = await supabase.from(table).select("employee_id, file_path").eq("id", parsed.data.documentId).maybeSingle();
  if (error) return { url: null, error: "The document could not be loaded. Try again." };
  if (!doc) return { url: null, error: "This document is not available to you, or it no longer exists." };
  const { data: employee, error: employeeError } = await supabase.from("employees").select("company_id").eq("id", doc.employee_id).maybeSingle();
  if (employeeError) return { url: null, error: "The document could not be loaded. Try again." };
  const isSelf = session.employeeId === doc.employee_id;
  const allowed = employee
    ? parsed.data.store === "identity"
      ? canViewIdentityDocuments(session.grants, employee.company_id, isSelf)
      : canViewEmployeeDocuments(session.grants, employee.company_id, isSelf)
    : false;
  if (!allowed) return { url: null, error: "This document is not available to you, or it no longer exists." };
  if (!doc.file_path) return { url: null, error: "No file is attached to this document." };

  const { data: signed, error: signError } = await supabase.storage.from(bucket).createSignedUrl(doc.file_path, DOCUMENT_LINK_SECONDS);
  if (signError || !signed?.signedUrl) return { url: null, error: "The file link could not be made. Try again." };
  return { url: signed.signedUrl, error: null };
}
