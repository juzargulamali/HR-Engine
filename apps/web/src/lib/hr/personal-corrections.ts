/**
 * An HR or Finance person's request to correct their OWN record (HR Batch 1, migration 20270126000700). They cannot post such a correction
 * themselves: the request goes to their current reporting manager, and after approval a different authorised person makes the correction
 * with the usual tool and links it. The database functions are the boundary; this file only names the shapes and the words the screens share.
 * Round 2 (owner answer Q19): the "attendance" kind is open to every current employee, from My Attendance Clock; the other three stay with HR Admin and Finance holders.
 */
export const PERSONAL_CORRECTION_CATEGORIES = ["attendance", "leave_balance", "employment_detail", "pay_input"] as const;
export type PersonalCorrectionCategory = (typeof PERSONAL_CORRECTION_CATEGORIES)[number];

export const PERSONAL_CORRECTION_CATEGORY_LABELS: Record<PersonalCorrectionCategory, string> = {
  attendance: "Attendance",
  leave_balance: "Leave or Recovery balance",
  employment_detail: "Employment details",
  pay_input: "Pay, allowance or bank details",
};

export const PERSONAL_CORRECTION_STATUS_LABELS: Record<string, string> = {
  waiting: "Waiting",
  approved: "Approved, not yet corrected",
  declined: "Declined",
  applied: "Corrected",
  withdrawn: "Withdrawn",
};

/** One request as list_personal_corrections() returns it. `my_part` is the signed-in person's part in it. */
export interface PersonalCorrection {
  id: string;
  company_name: string | null;
  employee_id: string;
  requester_name: string | null;
  category: PersonalCorrectionCategory;
  subject: string;
  current_value: string;
  proposed_value: string;
  difference: string | null;
  effective_date: string;
  reason: string;
  status: "waiting" | "approved" | "declined" | "applied" | "withdrawn";
  created_at: string;
  route_state: "with_reviewer" | "needs_reviewer" | null;
  handler_name: string | null;
  responsible: string | null;
  next_step: string;
  decision_note: string | null;
  applied_reference: string | null;
  /** The recorded change that closed the request (HR Batch 1 round 2): its kind and id. Null until it is linked. */
  applied_change_kind?: string | null;
  applied_change_id?: string | null;
  company_id: string;
  my_part: "requester" | "decide" | "arrange" | "apply" | "view";
}

const isCase = (v: unknown): v is PersonalCorrection =>
  typeof v === "object" && v !== null && typeof (v as { id?: unknown }).id === "string" && typeof (v as { status?: unknown }).status === "string" && typeof (v as { next_step?: unknown }).next_step === "string";

/** Reads the list. `null` means the read failed (say so; never show it as "no requests"). */
export function parsePersonalCorrections(data: unknown): PersonalCorrection[] | null {
  if (!Array.isArray(data) || !data.every(isCase)) return null;
  return data;
}

/** A recorded change that can be linked to an approved request, as list_personal_correction_links() returns it. */
export interface PersonalCorrectionLink { change_kind: string; change_id: string; label: string; happened_at: string | null }

const isLink = (v: unknown): v is PersonalCorrectionLink =>
  typeof v === "object" && v !== null && typeof (v as { change_kind?: unknown }).change_kind === "string" && typeof (v as { change_id?: unknown }).change_id === "string" && typeof (v as { label?: unknown }).label === "string";

/** Reads the list of linkable changes. `null` means the read failed (say so; never show it as "nothing to link"). */
export function parsePersonalCorrectionLinks(data: unknown): PersonalCorrectionLink[] | null {
  if (!Array.isArray(data) || !data.every(isLink)) return null;
  return data;
}

/** Where the correction is made, by what the request is about: the usual tool, used by someone other than the requester. */
export const PERSONAL_CORRECTION_TOOL: Record<PersonalCorrectionCategory, string> = {
  attendance: "Correct the attendance record on the employee's Attendance tab.",
  leave_balance: "Prepare the balance change on the employee's Leave tab; it counts once its independent review approves it.",
  employment_detail: "Change the job title on the Employment tab, or edit the employee record.",
  pay_input: "Prepare the pay change or correction on the employee's record; it counts once a second authorised person approved it and it is in force.",
};

/** What the status line says: waiting splits into "with a named person" and "needs a reviewer". */
export function personalCorrectionStatusText(c: Pick<PersonalCorrection, "status" | "route_state" | "handler_name">): string {
  if (c.status !== "waiting") return PERSONAL_CORRECTION_STATUS_LABELS[c.status] ?? c.status;
  return c.route_state === "with_reviewer" ? `Waiting for ${c.handler_name ?? "the reviewer"}` : "Waiting: needs a reviewer";
}
