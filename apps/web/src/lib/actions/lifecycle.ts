"use server";

import { revalidatePath } from "next/cache";
import { z } from "zod";
import { createClient } from "@/lib/supabase/server";
import { plainError, notInstalled } from "@/lib/hr/lifecycle";
import { wallTimeToInstant } from "@/lib/hr/exit";

/**
 * One action for every step of an employment case, an early return and a late pay review (migration 20270126002000). The database checks who may
 * take the step, that the page is not out of date and that an identical retry changes nothing; this only shapes the arguments and keeps what was typed.
 */
export interface LifecycleState { error: string | null; ok?: string | null; values?: Record<string, string> }

const uuid = z.string().uuid("Reload the page and try again.");
const date = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, "Enter the date.");
// a form without the field sends nothing at all: the same as leaving it blank
const optionalDate = z.union([date, z.literal("")]).optional().transform((v) => v || null);
const text = z.string().trim().max(1000, "Keep this under 1000 characters.");
const optional = text.optional().transform((v) => v || null);
const BALANCE_NOT_REVIEWED = "The current Annual Leave balance was not loaded, so nothing was saved. Refresh the page and try again.";
/** Optional figure: left blank (or not sent) is null, never 0. */
const days = z.string().optional().transform((v) => (v ?? "").trim()).refine((v) => v === "" || Number.isFinite(Number(v)), "Enter days in whole or half days.").transform((v) => (v === "" ? null : Number(v)));
/** The balance shown to HR when they decided. Without it the database would skip its changed-balance check, so it is required. */
const reviewedBalance = z.string(BALANCE_NOT_REVIEWED).refine((v) => v.trim() !== "" && Number.isFinite(Number(v)), BALANCE_NOT_REVIEWED).transform(Number);
const caseRef = { caseId: uuid, rev: z.coerce.number().int() };

/** Handover lines are typed one per row: what, who, by when. */
function handover(form: Record<string, string>) {
  return Array.from({ length: 30 }, (_, i) => ({ item: (form[`item${i}`] ?? "").trim(), owner: (form[`owner${i}`] ?? "").trim(), due: form[`due${i}`] || null }))
    .filter((h) => h.item !== "");
}

type Done = string | ((data: unknown) => string);
type Step = { schema: z.ZodType; call: (d: never, raw: Record<string, string>) => [string, Record<string, unknown>]; done: Done };
const step = <S extends z.ZodType>(schema: S, call: (d: z.infer<S>, raw: Record<string, string>) => [string, Record<string, unknown>], done: Done): Step => ({ schema, call: call as Step["call"], done });

const paid = z.enum(["yes", "no"], "Choose paid or unpaid.");
const schedule = z.enum(["full_time", "part_time", "flexible"], "Choose the schedule.");
const STEPS: Record<string, Step> = {
  resign: step(z.object({ lastDay: date, reason: optional, letterRef: optional }),
    (d) => ["lc_submit_resignation", { p_proposed_last_day: d.lastDay, p_reason: d.reason, p_letter_ref: d.letterRef }], "Your resignation was sent to HR and your manager. The CEO and CTO are told it was recorded."),
  external: step(z.object({ employeeId: uuid, receivedOn: date, channel: text, evidence: text, lastDay: date, reason: optional }),
    (d) => ["lc_record_external_resignation", { p_employee_id: d.employeeId, p_received_on: d.receivedOn, p_channel: d.channel, p_evidence_ref: d.evidence, p_proposed_last_day: d.lastDay, p_reason: d.reason }], "Recorded."),
  terminate: step(z.object({ employeeId: uuid, lastDay: date, reason: text }),
    (d) => ["lc_initiate_termination", { p_employee_id: d.employeeId, p_proposed_last_day: d.lastDay, p_reason: d.reason }], "The confidential case was opened. The employee and manager are not told."),
  respond: step(z.object({ ...caseRef, response: z.enum(["accept", "decline", "propose"], "Choose an answer."), note: optional, lastDay: optionalDate }),
    (d) => ["lc_respond", { p_case_id: d.caseId, p_expected_rev: d.rev, p_response: d.response, p_note: d.note, p_proposed_last_day: d.lastDay }], "Your answer was recorded."),
  terms: step(z.object({ ...caseRef, noticeStart: date, lastDayWorked: date, lastDay: date, cutoff: z.string(), timeZone: z.string().min(1), noticeDays: z.coerce.number("Enter the notice days.").int().min(0), rationale: text, instructions: optional, defaultCutoff: z.string().optional() }),
    (d, raw) => ["lc_save_terms", { p_case_id: d.caseId, p_expected_rev: d.rev, p_notice_start: d.noticeStart, p_last_day_worked: d.lastDayWorked, p_last_day_employed: d.lastDay,
      // the date and time typed are the company's own clock
      p_access_cutoff_at: d.cutoff ? wallTimeToInstant(d.cutoff.slice(0, 10), d.cutoff.slice(11, 16), d.timeZone) : null, p_applied_notice_days: d.noticeDays, p_rationale: d.rationale, p_instructions: d.instructions, p_handover: handover(raw), ...(d.defaultCutoff === "1" ? { p_access_cutoff_at: null, p_default_cutoff: true } : {}) }], "The arrangements were saved as a new version."),
  submit: step(z.object(caseRef), (d) => ["lc_submit_for_approval", { p_case_id: d.caseId, p_expected_rev: d.rev }], "Sent for an independent decision."),
  decide: step(z.object({ ...caseRef, approve: z.enum(["yes", "no"], "Choose confirm or decline."), note: optional }),
    (d) => ["lc_decide_termination", { p_case_id: d.caseId, p_expected_rev: d.rev, p_approve: d.approve === "yes", p_note: d.note }], "Your decision was recorded."),
  communicate: step(z.object({ ...caseRef, method: z.enum(["in_app", "external"], "Choose how."), message: text, evidence: optional }),
    (d) => ["lc_record_communication", { p_case_id: d.caseId, p_expected_rev: d.rev, p_method: d.method, p_message: d.message, p_evidence_ref: d.evidence }], "The communication was recorded."),
  answer: step(z.object({ ...caseRef, answer: z.enum(["accepted", "accepted_externally", "clarification", "acknowledged", "refused", "no_response", "delivered_externally"], "Choose an answer."), note: optional }),
    (d) => ["lc_employee_answer", { p_case_id: d.caseId, p_expected_rev: d.rev, p_answer: d.answer, p_note: d.note }], "Recorded."),
  withdraw: step(z.object({ ...caseRef, note: text }), (d) => ["lc_request_withdrawal", { p_case_id: d.caseId, p_expected_rev: d.rev, p_reason: d.note }], "Your request was sent to HR. Nothing changes until HR answers."),
  decideWithdrawal: step(z.object({ ...caseRef, accept: z.enum(["yes", "no"], "Choose accept or decline."), note: text }),
    (d) => ["lc_decide_withdrawal", { p_case_id: d.caseId, p_expected_rev: d.rev, p_accept: d.accept === "yes", p_note: d.note }], "The withdrawal was answered."),
  close: step(z.object({ ...caseRef, note: text }), (d) => ["lc_close", { p_case_id: d.caseId, p_expected_rev: d.rev, p_reason: d.note }], "The case was closed."),
  schedule: step(z.object(caseRef), (d) => ["lc_schedule", { p_case_id: d.caseId, p_expected_rev: d.rev }], "The end of employment is on the record."),
  handover: step(z.object({ ...caseRef, index: z.coerce.number().int().min(0), done: z.enum(["yes", "no"]) }),
    (d) => ["lc_mark_handover", { p_case_id: d.caseId, p_expected_rev: d.rev, p_index: d.index, p_done: d.done === "yes" }], "Handover updated."),
  reportReturn: step(z.object({ requestId: uuid, firstDay: date, half: z.string().optional(), note: text }),
    (d) => ["lc_report_return", { p_request_id: d.requestId, p_first_day_back: d.firstDay, p_half: d.half === "1", p_note: d.note }],
    (data) => (data as { routed_to_hr?: boolean } | null)?.routed_to_hr
      ? "Sent to HR to work out the hours. No day or date was changed. HR will tell you how the hours were recorded."
      : "Reported. The manager confirms it, then HR verifies it. No leave is returned before that."),
  verifyReturn: step(z.object({ changeId: uuid, approve: z.enum(["yes", "no"], "Choose verify or decline."), unused: z.coerce.number(), note: optional }),
    (d) => ["lc_verify_return", { p_change_id: d.changeId, p_approve: d.approve === "yes", p_expected_unused: d.unused, p_note: d.note }], "Recorded."),
  // All four inputs are always sent: the database function has no defaults. Blank days is null ("work it out"), 0 is a figure, and the balance HR reviewed is never guessed.
  separate: step(z.object({ periodId: uuid, note: text, annualDays: days, expectedBalance: reviewedBalance }),
    (d) => ["lc_state_old_balance", { p_period_id: d.periodId, p_note: d.note, p_annual_days: d.annualDays, p_expected_balance: d.expectedBalance }], "The earlier balance is kept on the earlier period. The new period starts at zero."),
  // Internships (row 109). Every step is checked again by the database, which also writes the words shown on a refusal.
  internRegister: step(z.object({ employeeId: uuid, start: date, end: date, paid, schedule, scheduleNote: optional, exceptional: z.string().optional(), mandatory: z.string().optional(), basis: optional }),
    (d) => ["ic_register", { p_employee_id: d.employeeId, p_start: d.start, p_end: d.end, p_paid: d.paid === "yes", p_schedule: d.schedule, p_schedule_note: d.scheduleNote, p_exceptional: d.exceptional === "1", p_mandatory_annual: d.mandatory === "1", p_mandatory_basis: d.basis }], "The internship terms were recorded."),
  internAmend: step(z.object({ employeeId: uuid, version: z.coerce.number().int(), end: date, paid, schedule, reason: text, scheduleNote: optional, exceptional: z.string().optional(), mandatory: z.string().optional(), basis: optional, restore: z.string().optional() }),
    (d) => ["ic_amend", { p_employee_id: d.employeeId, p_expected_version: d.version, p_end: d.end, p_paid: d.paid === "yes", p_schedule: d.schedule, p_reason: d.reason, p_schedule_note: d.scheduleNote, p_exceptional: d.exceptional === "1", p_mandatory_annual: d.mandatory === "1", p_mandatory_basis: d.basis, p_restore_access: d.restore === "1" }], "A new version of the terms was saved. Earlier versions are kept."),
  internFinance: step(z.object({ termsId: uuid, note: text }), (d) => ["ic_finance_review", { p_terms_id: d.termsId, p_note: d.note }], "The stipend review was recorded."),
  internRecommend: step(z.object({ employeeId: uuid, kind: z.enum(["extend", "convert"], "Choose extension or conversion."), note: text }),
    (d) => ["ic_recommend", { p_employee_id: d.employeeId, p_kind: d.kind, p_note: d.note }], "Your recommendation was sent to HR. Nothing has changed."),
  internPrepare: step(z.object({ employeeId: uuid, rev: z.coerce.number().int(), effective: date, employmentType: z.enum(["full_time", "part_time"], "Choose the employment type."), contractType: z.enum(["permanent", "fixed_term", "probation"], "Choose the contract type."),
    contractEnd: optionalDate, jobTitle: optional, salary: z.coerce.number("Enter the salary.").positive("Enter the salary."), allowance: z.coerce.number().min(0).optional(), currency: z.string().trim().length(3, "Enter the 3-letter currency."), probation: z.string().min(1, "Choose the probation period."), probationEnd: optionalDate, noticeDays: z.union([z.literal(""), z.coerce.number().int().min(0)]).optional() }),
    (d) => ["ic_prepare_conversion", { p_employee_id: d.employeeId, p_expected_rev: d.rev, p_effective: d.effective, p_employment_type: d.employmentType, p_contract_type: d.contractType, p_contract_end: d.contractEnd, p_job_title: d.jobTitle, p_salary: d.salary, p_allowance: d.allowance ?? 0, p_currency: d.currency.toUpperCase(), p_probation_choice: d.probation, p_probation_end: d.probationEnd, p_notice_days: typeof d.noticeDays === "number" ? d.noticeDays : null }], "Sent to an independent CEO or CTO. Nothing changes until they approve."),
  internDecide: step(z.object({ ...caseRef, decision: z.enum(["approve", "return", "refuse"], "Choose a decision."), note: optional }),
    (d) => ["ic_decide_conversion", { p_case_id: d.caseId, p_expected_rev: d.rev, p_decision: d.decision, p_note: d.note }],
    (data) => (data as { status?: string } | null)?.status === "applied" ? "Approved and applied. The person is now employed under the new terms." : (data as { status?: string } | null)?.status === "approved" ? "Approved. It takes effect on the date shown." : "Your decision was recorded."),
  internRetry: step(z.object({ caseId: uuid }), (d) => ["ic_retry_conversion", { p_case_id: d.caseId }],
    (data) => (data as { status?: string } | null)?.status === "applied" ? "The conversion is now in force." : "It could not be put in force. Nothing was changed. Return it to preparation, or ask support with the date and the person's name."),
  internReturn: step(z.object({ ...caseRef, note: text }), (d) => ["ic_return_conversion", { p_case_id: d.caseId, p_expected_rev: d.rev, p_note: d.note }], "Returned to HR preparation. Nothing about the person was changed."),
  internException: step(z.object({ employeeId: uuid, days: z.coerce.number("Enter the days."), reason: text }), (d) => ["ic_recovery_exception", { p_employee_id: d.employeeId, p_days: d.days, p_reason: d.reason }], "Recorded for Finance to verify. Nothing is paid automatically."),
  internVerify: step(z.object({ exceptionId: uuid, note: text }), (d) => ["ic_recovery_exception_verify", { p_id: d.exceptionId, p_note: d.note }], "Verified. Nothing is paid automatically."),
  nonRenewal: step(z.object({ employeeId: uuid, contractId: uuid, reason: text }),
    (d) => ["lc_open_non_renewal", { p_employee_id: d.employeeId, p_contract_id: d.contractId, p_reason: d.reason }], "Non-renewal recorded as a case. Nothing has ended: confirm the arrangements and record the communication in the case."),
  cover: step(z.object({ ...caseRef, coverEmployeeId: z.union([uuid, z.literal("")]).optional(), until: optionalDate, note: optional }),
    (d) => ["lc_set_cover", { p_case_id: d.caseId, p_expected_rev: d.rev, p_cover_employee_id: d.coverEmployeeId || null, p_until: d.until, p_reason: d.note }], "Cover updated."),
  returnHours: step(z.object({ noteId: uuid, outcome: text }), (d) => ["lc_record_return_hours", { p_id: d.noteId, p_outcome: d.outcome }], "Recorded."),
  payReview: step(z.object({ reviewId: uuid, outcome: z.enum(["no_impact", "difference", "unresolved", "to_reconcile"], "Choose the outcome."), note: text }),
    (d) => ["lc_record_pay_review", { p_id: d.reviewId, p_outcome: d.outcome, p_note: d.note }], "Recorded. No payment was made or changed."),
};

export async function lifecycleStep(_prev: LifecycleState, formData: FormData): Promise<LifecycleState> {
  const values = Object.fromEntries([...formData].filter(([k, v]) => typeof v === "string" && !k.startsWith("$"))) as Record<string, string>;
  const def = STEPS[values.step ?? ""];
  if (!def) return { error: "Reload the page and try again.", values };
  const parsed = def.schema.safeParse(values);
  if (!parsed.success) return { error: parsed.error.issues[0]?.message ?? "Check what you entered.", values };
  const [fn, args] = def.call(parsed.data as never, values);
  const supabase = await createClient();
  const { data, error } = await supabase.rpc(fn as never, args as never);
  // No revalidation on a refusal: re-reading would replace the form and lose what was typed and why it was refused.
  if (error) {
    // The separation belongs to database update 110, so a database without it is not blamed on update 108.
    if (values.step === "separate" && notInstalled(error)) return { error: "This needs database update 110, which is not installed here yet. Nothing was saved. Ask the system administrator.", values };
    const message = plainError(error, "Nothing was saved. Try again.");
    return { error: values.step === "separate" && error.code === "55000" ? `${message} Refresh the page to see the current balance.` : message, values };
  }
  for (const path of ["/employment", "/leave", "/approvals", "/payroll"]) revalidatePath(path);
  revalidatePath("/employees/[id]", "page");
  return { error: null, ok: typeof def.done === "function" ? def.done(data) : def.done };
}
