"use server";

import { createElement } from "react";
import { revalidatePath } from "next/cache";
import { z } from "zod";
import { renderToBuffer } from "@react-pdf/renderer";
import { canManageLetters } from "@enginious-hr/domain";
import { createClient } from "@/lib/supabase/server";
import { getCurrentSession } from "@/lib/auth/session";
import { deleteRecordWithFile, removeHrFile } from "@/lib/hr-upload-server";
import { msPutLetter, storageMode } from "@/lib/m365/hr-private";
import { MODE_UNKNOWN_MESSAGE } from "@/lib/m365/storage-mode";
import { resolveInitialApprover } from "./approvals";
import { LetterDocument } from "@/lib/pdf/letter-document";
import { plainMessage } from "@/lib/messages/plain";

type SupabaseClient = Awaited<ReturnType<typeof createClient>>;

function renderTemplate(body: string, fields: Record<string, string>): string {
  return body.replace(/\{\{\s*([\w.]+)\s*\}\}/g, (match, key: string) => fields[key] ?? match);
}

const issueLetterSchema = z.object({
  employeeId: z.string().uuid(),
  templateId: z.string().uuid(),
});

const createTemplateSchema = z.object({
  companyId: z.string().uuid(),
  templateType: z.string().min(1),
  name: z.string().min(1),
  bodyTemplate: z.string().min(1),
  requiresApproval: z.enum(["true", "false"]).optional(),
});

export async function createLetterTemplate(_prevState: { error: string | null }, formData: FormData): Promise<{ error: string | null }> {
  const parsed = createTemplateSchema.safeParse(Object.fromEntries(formData));
  if (!parsed.success) return { error: parsed.error.issues[0]?.message ?? "Invalid input." };
  const d = parsed.data;

  const supabase = await createClient();
  const { error } = await supabase.from("letter_templates").insert({
    company_id: d.companyId,
    template_type: d.templateType,
    name: d.name,
    body_template: d.bodyTemplate,
    requires_approval: d.requiresApproval !== "false",
  });
  if (error) return { error: plainMessage(error.message) };

  revalidatePath("/letters");
  return { error: null };
}

async function currentUserId(supabase: SupabaseClient) {
  const {
    data: { user },
  } = await supabase.auth.getUser();
  return user?.id ?? null;
}

export async function issueLetter(_prevState: { error: string | null }, formData: FormData): Promise<{ error: string | null }> {
  const parsed = issueLetterSchema.safeParse(Object.fromEntries(formData));
  if (!parsed.success) return { error: parsed.error.issues[0]?.message ?? "Invalid input." };
  const { employeeId, templateId } = parsed.data;

  const supabase = await createClient();
  const userId = await currentUserId(supabase);
  if (!userId) return { error: "Not signed in." };

  const [{ data: template }, { data: employee }] = await Promise.all([
    supabase.from("letter_templates").select("id, company_id, template_type, name, body_template, requires_approval").eq("id", templateId).single(),
    supabase.from("employees").select("id, company_id, first_name, last_name, job_title, hire_date, employee_number").eq("id", employeeId).single(),
  ]);
  if (!template) return { error: "Template not found." };
  if (!employee) return { error: "Employee not found." };
  // One company per letter: a person who holds HR Admin in several companies cannot put one company's template on another company's employee.
  if (template.company_id !== employee.company_id) return { error: "This template belongs to a different company from the employee. Choose the employee's company on the Letters page and use one of its templates. Nothing was issued." };

  // Resolved BEFORE anything is generated or stored — every other entity
  // type (leave, reimbursement, timesheet, payroll) already fails fast this
  // way; this one used to resolve the approver only after the letter row
  // was already committed, so a resolution failure (e.g. no one holds the
  // required role) left an orphaned letter stuck in "pending_approval"
  // forever, with no approvals row and no way to retry short of deleting it.
  const resolved = template.requires_approval
    ? await resolveInitialApprover(supabase, "generated_letter", employee.company_id, employeeId, userId)
    : null;
  if (resolved && "error" in resolved) return resolved;

  const { data: company } = await supabase.from("companies").select("legal_name").eq("id", employee.company_id).single();

  // An internship certificate states only verified facts, and only after the internship is completed or converted (row 109). A missing fact stops the letter.
  const internship: Record<string, string> = {};
  if (template.template_type === "internship_certificate") {
    const { data: facts, error: factsError } = await supabase.rpc("ic_certificate_facts" as never, { p_employee_id: employeeId } as never);
    if (factsError || !facts) return { error: factsError && ["23514", "42501"].includes(factsError.code) ? `${factsError.message} Nothing was issued.` : "Could not load the internship facts. Nothing was issued." };
    const f = facts as unknown as { start_date: string; end_date: string; designation: string };
    Object.assign(internship, { "internship.start_date": f.start_date, "internship.end_date": f.end_date, "internship.designation": f.designation });
  }

  const rendered = renderTemplate(template.body_template, {
    ...internship,
    "employee.full_name": `${employee.first_name} ${employee.last_name}`,
    "employee.first_name": employee.first_name,
    "employee.last_name": employee.last_name,
    "employee.job_title": employee.job_title ?? "",
    "employee.hire_date": employee.hire_date,
    "employee.employee_number": employee.employee_number,
    "company.legal_name": company?.legal_name ?? "",
    "date.today": new Date().toISOString().slice(0, 10),
  });

  // react-pdf types renderToBuffer's parameter as ReactElement<DocumentProps>
  // specifically, which doesn't fit a wrapper component's own prop type even
  // though it renders a <Document> under the hood — a real gap in react-pdf's
  // types, not a genuine type mismatch here.
  const pdfBuffer = await renderToBuffer(createElement(LetterDocument, { bodyText: rendered }) as Parameters<typeof renderToBuffer>[0]);

  // Where the PDF goes is decided by the database switch (row 102), never by a failed read. Microsoft-only: the server writes the PDF to the HR library after its own decision and the
  // stored key carries the letter's id (the record id of the verified file reference); no Supabase Storage call is made. Legacy (default): the original upload below, unchanged.
  const mode = await storageMode();
  if (mode === "unreadable") return { error: MODE_UNKNOWN_MESSAGE };
  const msLetterId = mode === "microsoft_only" ? crypto.randomUUID() : null;
  const filePath = msLetterId
    ? `${employee.company_id}/${employee.id}/letters/${msLetterId}-${template.template_type}.pdf`
    : `${employee.company_id}/${employee.id}/letters/${Date.now()}-${template.template_type}.pdf`;
  if (msLetterId) {
    const session = await getCurrentSession();
    if (!session || !canManageLetters(session.grants, employee.company_id)) return { error: "Only an HR Admin of this employee's company can issue letters." };
    const put = await msPutLetter(employee.company_id, employeeId, msLetterId, new Uint8Array(pdfBuffer));
    if (put.error) return { error: `Could not store the letter: ${put.error}` };
  } else {
    const { error: uploadError } = await supabase.storage
      .from("letters")
      .upload(filePath, pdfBuffer, { contentType: "application/pdf" });
    if (uploadError) return { error: "The letter wasn’t stored. Nothing was issued. Try again." };
  }

  const initialStatus = template.requires_approval ? "pending_approval" : "issued";
  const { data: letter, error: insertError } = await supabase
    .from("generated_letters")
    .insert({ ...(msLetterId ? { id: msLetterId } : {}), employee_id: employeeId, template_id: templateId, generated_by: userId, file_path: filePath, status: initialStatus })
    .select("id")
    .single();
  if (insertError || !letter) return { error: plainMessage(insertError?.message, "Could not create the letter.") };

  if (resolved) {
    const { error: approvalError } = await supabase.rpc("create_initial_approval", {
      p_entity_type: "generated_letter",
      p_entity_id: letter.id,
    });
    if (approvalError) {
      // Without this, a failure here leaves an orphaned letter stuck
      // "pending_approval" forever with no approvals row and no way to
      // retry short of deleting it by hand — exactly the bug the comment
      // above (resolving the approver before generating anything) was
      // meant to prevent, just one step later. Both the letter and its
      // just-rendered PDF were only ever created in this same call, so
      // there's nothing to preserve: clean up and let the caller retry.
      await removeHrFile("letters", filePath, () => supabase.storage.from("letters"));
      await supabase.from("generated_letters").delete().eq("id", letter.id);
      return { error: "The letter couldn’t be sent for approval, so it wasn’t issued. Try again." };
    }
  }

  revalidatePath("/letters");
  revalidatePath("/approvals");
  return { error: null };
}

/**
 * Soft-delete, same as employees/employee_documents — letter_templates
 * already carries deleted_at (its select policy already filters on it) and
 * generated_letters.template_id references it with no cascade, so a hard
 * delete would fail once any letter had ever been issued from it anyway.
 */
export async function deleteLetterTemplate(templateId: string): Promise<{ error: string | null }> {
  const supabase = await createClient();
  const { error } = await supabase.from("letter_templates").update({ deleted_at: new Date().toISOString() }).eq("id", templateId);
  revalidatePath("/letters");
  return { error: error ? plainMessage(error.message) : null };
}

/**
 * Storage removal is best-effort — if it fails, the row still goes (and
 * with it, the only visible/downloadable path to the file: the storage
 * object itself becomes unreachable through the UI either way, since
 * every signed URL is generated from this row's file_path).
 */
export async function deleteLetter(letterId: string): Promise<{ error: string | null }> {
  const supabase = await createClient();
  const { data: letter } = await supabase.from("generated_letters").select("file_path").eq("id", letterId).maybeSingle();
  const done = await deleteRecordWithFile("letters", letter?.file_path, () => supabase.storage.from("letters"), async () => {
    const { data, error } = await supabase.from("generated_letters").delete().eq("id", letterId).select("id");
    return { error: error ? plainMessage(error.message) : null, deleted: (data?.length ?? 0) > 0 };
  });
  revalidatePath("/letters");
  return done;
}
