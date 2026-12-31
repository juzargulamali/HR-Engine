"use server";

import { revalidatePath } from "next/cache";
import { z } from "zod";
import { createClient } from "@/lib/supabase/server";
import { gapWaiting, parseAttendanceGaps } from "@/lib/roundA/data";
import { plainMessage } from "@/lib/messages/plain";
import { dateText } from "@/lib/projects/format";

export type RoundAState = { error: string | null; done: string | null; stale?: boolean; conflict?: boolean };

const id = z.string().uuid();
const isObj = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);
const text = z.string().trim().max(1000).optional();
const revision = z.coerce.number().int().positive();
const refresh = () => { revalidatePath("/approvals"); revalidatePath("/leave"); revalidatePath("/payroll"); };
// A refusal does not re-render the list: the item the person answered would leave the page together with the reason. They read it, then reload.
const answer = (error: { message: string; hint?: string } | null, done: string): RoundAState => {
  if (error) return { error: plainMessage(error.message), done: null, stale: error.hint === "notice_revision_changed" || error.hint === "gap_waiting_reviewer", conflict: error.hint === "gap_already_reported" };
  refresh();
  return { error: null, done };
};
const invalid: RoundAState = { error: "Something in the form is missing or too long. Nothing was saved.", done: null };

/** The employee's answer to a correction (or HR recording a written answer for someone without a sign-in). */
export async function respondToCorrection(_prev: RoundAState, form: FormData): Promise<RoundAState> {
  const parsed = z.object({ noticeId: id, revision, response: z.enum(["confirm", "concern"]), note: text, suggestion: text, evidence: text }).safeParse(Object.fromEntries(form));
  if (!parsed.success) return invalid;
  const d = parsed.data;
  const { error } = await (await createClient()).rpc("hr_correction_respond", { p_notice_id: d.noticeId, p_revision: d.revision, p_response: d.response, p_note: d.note || null, p_suggestion: d.suggestion || null, p_evidence: d.evidence || null });
  return answer(error, d.response === "confirm" ? "Your confirmation is recorded." : "The concern is recorded and goes to review.");
}

export async function resolveCorrection(_prev: RoundAState, form: FormData): Promise<RoundAState> {
  const parsed = z.object({ noticeId: id, revision, action: z.enum(["refer", "clear", "uphold", "reopen"]), note: z.string().trim().min(3).max(1000) }).safeParse(Object.fromEntries(form));
  if (!parsed.success) return { error: "Record the facts and the reason. Nothing was saved.", done: null };
  const d = parsed.data;
  const { error } = await (await createClient()).rpc("hr_correction_resolve", { p_notice_id: d.noticeId, p_revision: d.revision, p_action: d.action, p_note: d.note });
  return answer(error, "Recorded. The employee and the preparer are told.");
}

export async function authorisePayTerms(_prev: RoundAState, form: FormData): Promise<RoundAState> {
  const parsed = z.object({ approvalId: id, note: text }).safeParse(Object.fromEntries(form));
  if (!parsed.success) return invalid;
  const { error } = await (await createClient()).rpc("pay_change_authorise", { p_approval_id: parsed.data.approvalId, p_note: parsed.data.note || null });
  return answer(error, "Authorised. Finance checks it before it takes effect.");
}

/** A month shared by two employments: how much of the salary line belongs to the earlier one. No amount on the run changes. */
export async function recordSalarySplit(_prev: RoundAState, form: FormData): Promise<RoundAState> {
  const money = z.string().trim().regex(/^\d{1,12}(\.\d{1,2})?$/);
  const parsed = z.object({ runId: id, employeeId: id, splitKey: z.string().min(1), earlierBasic: money, earlierAllowance: money.optional(), note: z.string().trim().min(3).max(500) }).safeParse(Object.fromEntries(form));
  if (!parsed.success) return { error: "Give the amount for the earlier employment (0 if none) and what shows it. Nothing was saved.", done: null };
  const d = parsed.data;
  const { error } = await (await createClient()).rpc("payroll_first_salary_split", { p_run_id: d.runId, p_employee_id: d.employeeId, p_split_key: d.splitKey, p_earlier_basic: Number(d.earlierBasic), p_earlier_allowance: Number(d.earlierAllowance ?? 0), p_note: d.note });
  return answer(error, "Recorded. Any part that needs a first salary check is listed below.");
}

/** The database keeps one report per day. The words come from the report itself (read back), never from the refusal's text. */
async function alreadyReported(db: Awaited<ReturnType<typeof createClient>>, workDate: string): Promise<string> {
  const listed = await db.rpc("hr_attendance_gap_list");
  // The list also holds reports the person reviews for others; their own are the ones with no one else's name to show, so match on the day and on `mine`.
  const row = parseAttendanceGaps(listed.data)?.find((g) => g.work_date === workDate && g.mine === true && g.status !== "declined");
  const day = dateText(workDate);
  if (!row) return `You already reported ${day}. Your new details weren’t saved. Open Approvals to see that report.`;
  const times = `${row.from_time.slice(0, 5)} to ${row.to_time.slice(0, 5)}`;
  if (row.status === "recorded") return `You already reported ${day}, ${times}, and HR has recorded it. Your new details weren’t saved. If it’s wrong, open Approvals, Changes to records, and use “Something is wrong?”, or ask HR.`;
  return `You already have an open report for ${day}, ${times}. Your new details weren’t saved. ${gapWaiting(row)}. To change it, ask them to note what’s different; HR can then decline it and you report the day again.`;
}

export async function reportAttendanceGap(_prev: RoundAState, form: FormData): Promise<RoundAState> {
  const time = z.string().regex(/^\d{2}:\d{2}$/);
  const parsed = z.object({ workDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/), from: time, to: time, workMode: z.enum(["office", "wfh", "site_work", "client_meeting", "business_travel"]), projectId: z.union([id, z.literal("")]).optional(), facts: z.string().trim().min(3).max(1000) }).safeParse(Object.fromEntries(form));
  if (!parsed.success) return { error: "Give the date, start and finish times and what you were working on. Nothing was saved.", done: null };
  const d = parsed.data;
  const db = await createClient();
  const { data, error } = await db.rpc("hr_attendance_gap_report", { p_work_date: d.workDate, p_from: d.from, p_to: d.to, p_work_mode: d.workMode, p_project_id: d.projectId || null, p_facts: d.facts });
  if (error?.hint === "gap_already_reported") return { error: await alreadyReported(db, d.workDate), done: null, conflict: true };
  if (error) return answer(error, "");
  revalidatePath("/attendance-clock");
  const saved = isObj(data) ? data : {};
  const listed = await db.rpc("hr_attendance_gap_list");
  const row = parseAttendanceGaps(listed.data)?.find((g) => g.id === saved.id);
  const next = row ? `${gapWaiting(row)}.` : "We could not check who is next; see Approvals.";
  if (saved.replayed === true) return answer(null, `This is the report you already sent, so there is still only one. ${row?.status === "recorded" ? "HR has recorded it." : next}`);
  return answer(null, `Reported. It is not attendance until HR records it. ${next}`);
}

export async function answerAttendanceGap(_prev: RoundAState, form: FormData): Promise<RoundAState> {
  const parsed = z.object({ gapId: id, action: z.enum(["confirm", "not_confirmed", "record", "decline"]), note: text }).safeParse(Object.fromEntries(form));
  if (!parsed.success) return invalid;
  const d = parsed.data;
  const db = await createClient();
  const { data, error } = d.action === "confirm" || d.action === "not_confirmed"
    ? await db.rpc("hr_attendance_gap_respond", { p_id: d.gapId, p_confirm: d.action === "confirm", p_note: d.note || null })
    : await db.rpc("hr_attendance_gap_resolve", { p_id: d.gapId, p_record: d.action === "record", p_note: d.note ?? "" });
  return answer(error, data === "already_recorded" ? "These times were already recorded, so the report is closed against that shift. No second shift was added." : "Recorded.");
}

/** HR applies an agreed attendance change, or withdraws the proposal. */
export async function actOnAttendanceChange(_prev: RoundAState, form: FormData): Promise<RoundAState> {
  const parsed = z.object({ changeId: id, noticeId: id, revision, action: z.enum(["apply", "withdraw"]) }).safeParse(Object.fromEntries(form));
  if (!parsed.success) return { error: "This page is out of date. Reload it. Nothing was saved.", done: null, stale: true };
  const d = parsed.data;
  const db = await createClient();
  const { error } = await db.rpc(d.action === "apply" ? "hr_attendance_change_apply" : "hr_attendance_change_withdraw", { p_change_id: d.changeId, p_notice_id: d.noticeId, p_revision: d.revision });
  if (!error) revalidatePath("/attendance");
  return answer(error, d.action === "apply" ? "Applied." : "Withdrawn. Nothing was changed.");
}

export async function addCorrectionFacts(_prev: RoundAState, form: FormData): Promise<RoundAState> {
  const parsed = z.object({ noticeId: id, revision, note: z.string().trim().min(3).max(1000) }).safeParse(Object.fromEntries(form));
  if (!parsed.success) return { error: "Write the facts you know. Nothing was saved.", done: null };
  const { error } = await (await createClient()).rpc("hr_correction_add_facts", { p_notice_id: parsed.data.noticeId, p_revision: parsed.data.revision, p_note: parsed.data.note });
  return answer(error, "Your facts are recorded. They decide nothing by themselves.");
}

/** Finance records that a new starter's first salary was compared with the approved terms. */
export async function checkFirstSalary(_prev: RoundAState, form: FormData): Promise<RoundAState> {
  const parsed = z
    .object({ runId: id, employeeId: id, termsKey: z.string().min(1), baseSalary: z.coerce.number().positive(), currency: z.string().trim().min(3).max(3), effectiveFrom: z.string().regex(/^\d{4}-\d{2}-\d{2}$/), evidenceRef: z.string().trim().min(3).max(300), prorationReason: z.string().trim().max(500).optional() })
    .safeParse(Object.fromEntries(form));
  if (!parsed.success) return { error: "Fill in the salary, currency, date and which terms you compared. Nothing was saved.", done: null };
  const d = parsed.data;
  const { error } = await (await createClient()).rpc("payroll_first_salary_check", {
    p_run_id: d.runId, p_employee_id: d.employeeId, p_terms_key: d.termsKey, p_base_salary: d.baseSalary, p_currency: d.currency,
    p_effective_from: d.effectiveFrom, p_evidence_ref: d.evidenceRef, p_proration_reason: d.prorationReason || null,
  });
  if (!error) revalidatePath(`/payroll/${d.runId}`);
  return answer(error, "Checked against the approved terms.");
}

export async function confirmPaidBefore(_prev: RoundAState, form: FormData): Promise<RoundAState> {
  const parsed = z.object({ runId: id, employeeId: id, termsKey: z.string().min(1), periodStart: z.string().regex(/^\d{4}-\d{2}-\d{2}$/), evidenceRef: z.string().trim().min(3).max(500) }).safeParse(Object.fromEntries(form));
  if (!parsed.success) return { error: "Say what shows they were paid before. Nothing was saved.", done: null };
  const d = parsed.data;
  const { error } = await (await createClient()).rpc("payroll_prior_pay_confirm", { p_run_id: d.runId, p_employee_id: d.employeeId, p_terms_key: d.termsKey, p_period_start: d.periodStart, p_evidence_ref: d.evidenceRef });
  if (!error) revalidatePath(`/payroll/${d.runId}`);
  return answer(error, "Recorded. No salary check is needed for this person.");
}
