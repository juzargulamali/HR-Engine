"use server";

import { revalidatePath } from "next/cache";
import { z } from "zod";
import { createClient } from "@/lib/supabase/server";
import { plainMessage } from "@/lib/messages/plain";

/**
 * Leave booked across or after a last day (migration 20270126001700). The database checks the role, the company, that Finance is a different
 * person, and that nothing changed since the page was read. Sending the same step again returns what is already saved.
 */
export interface ExitLeaveActionState {
  error: string | null;
  ok?: string | null;
  values?: Record<string, string>;
}

const uuid = z.string().uuid();
const typed = (formData: FormData): Record<string, string> => Object.fromEntries([...formData].filter(([, v]) => typeof v === "string")) as Record<string, string>;

/** The functions' own sentences are written for staff (these codes); anything else gets the plain fallback. */
function plain(error: { message?: string; code?: string }, fallback: string): string {
  const own = ["P0001", "55000", "23514"].includes(error.code ?? "") || (error.code === "42501" && !/^permission denied/i.test((error?.message ?? "")));
  return own ? plainMessage(error.message, fallback) : fallback;
}

const recordSchema = z.object({
  employeeId: uuid,
  requestId: uuid,
  daysTaken: z.preprocess((v) => (typeof v === "string" && v.trim() !== "" ? Number(v) : undefined), z.number("Enter the days actually taken (0 if none).").min(0).max(366)),
  reason: z.string().trim().min(5, "Say what the number of days is based on (at least 5 characters).").max(1000, "Keep this under 1000 characters."),
  lastDay: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
  charged: z.coerce.number(),
  // only offered where the booking used Recovery Leave; blank lets the database take the days not taken from the last source used
  restoreRecovery: z.preprocess((v) => (typeof v === "string" && v.trim() !== "" ? Number(v) : undefined), z.number().min(0).max(366).optional()),
  // the record and review state the form was showing; the database refuses the save if either has moved on
  expectedRecord: z.union([uuid, z.literal("")]),
  expectedState: z.enum(["to_record", "changed", "waiting_finance", "verified"]),
});

export async function recordExitLeaveTaken(_prev: ExitLeaveActionState, formData: FormData): Promise<ExitLeaveActionState> {
  const values = typed(formData);
  const parsed = recordSchema.safeParse(values);
  if (!parsed.success) return { error: parsed.error.issues[0]?.message ?? "Check what you entered.", values };
  const supabase = await createClient();
  const { error } = await supabase.rpc("exit_leave_record", {
    p_employee_id: parsed.data.employeeId, p_request_id: parsed.data.requestId, p_days_taken: parsed.data.daysTaken, p_reason: parsed.data.reason,
    p_expected_last_day: parsed.data.lastDay, p_expected_charged: parsed.data.charged,
    p_expected_record: parsed.data.expectedRecord || null, p_expected_state: parsed.data.expectedState,
    ...(parsed.data.restoreRecovery === undefined ? {} : { p_restore_recovery: parsed.data.restoreRecovery }),
  });
  if (error) {
    // Not after a stale refusal: re-reading would hand this form the newer record and let a second click replace it unread.
    if (error.code === "55000" && error.hint !== "stale_record") revalidatePath(`/employees/${parsed.data.employeeId}`);
    return { error: plain(error, "The days could not be saved. Nothing was changed. Try again."), values };
  }
  revalidatePath(`/employees/${parsed.data.employeeId}`);
  return { error: null, ok: "Saved. The balance and the figures stay as they were until Finance checks this." };
}

const checkSchema = z.object({ employeeId: uuid, recordId: uuid, note: z.string().trim().max(1000, "Keep this under 1000 characters.") });

export async function checkExitLeaveTaken(_prev: ExitLeaveActionState, formData: FormData): Promise<ExitLeaveActionState> {
  const values = typed(formData);
  const parsed = checkSchema.safeParse(values);
  if (!parsed.success) return { error: parsed.error.issues[0]?.message ?? "Check what you entered.", values };
  const supabase = await createClient();
  const { error } = await supabase.rpc("exit_leave_finance_check", { p_record_id: parsed.data.recordId, p_note: parsed.data.note || null });
  if (error) {
    // No revalidation here: re-reading would replace the form and lose the sentence that says why nothing was released.
    return { error: plain(error, "The check could not be recorded. Nothing was changed. Try again."), values };
  }
  revalidatePath(`/employees/${parsed.data.employeeId}`);
  return { error: null, ok: "Checked. The adjustment is now on the leave record. Nothing has been paid or marked as paid." };
}
