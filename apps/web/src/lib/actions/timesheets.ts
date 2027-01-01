"use server";

import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { z } from "zod";
import { createClient } from "@/lib/supabase/server";
import type { ActionState } from "./companies";
import { callOnce, COULD_NOT_CONFIRM, databaseAnswered, freshStatus } from "./uncertain-outcome";
import { resolveInitialApprover } from "./approvals";
import { plainMessage } from "@/lib/messages/plain";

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

const createTimesheetSchema = z
  .object({
    periodStart: z.string().min(1),
    periodEnd: z.string().min(1),
  })
  .refine((d) => d.periodEnd >= d.periodStart, { message: "Period end must be on or after period start", path: ["periodEnd"] });

export async function createDraftTimesheet(_prevState: ActionState, formData: FormData): Promise<ActionState> {
  const parsed = createTimesheetSchema.safeParse(Object.fromEntries(formData));
  if (!parsed.success) return { error: parsed.error.issues[0]?.message ?? "Invalid input." };

  const supabase = await createClient();
  const employee = await currentEmployee(supabase);
  if (!employee) return { error: "No employee record is linked to your account." };

  const { data, error } = await supabase
    .from("timesheets")
    .insert({ employee_id: employee.id, period_start: parsed.data.periodStart, period_end: parsed.data.periodEnd })
    .select("id")
    .single();
  if (error || !data) {
    return {
      error: error?.message.includes("duplicate key")
        ? "You already have a timesheet for that exact period."
        : (plainMessage(error?.message, "Could not create the timesheet.")),
    };
  }

  revalidatePath("/timesheets");
  redirect(`/timesheets/${data.id}`);
}

const addEntrySchema = z.object({
  timesheetId: z.string().uuid(),
  workDate: z.string().min(1),
  projectId: z.string().uuid().optional().or(z.literal("")),
  taskDescription: z.string().optional(),
  hours: z.coerce.number().positive("Hours must be greater than zero").max(24),
  isBillable: z.enum(["true", "false"]).optional(),
});

export async function addTimesheetEntry(_prevState: ActionState, formData: FormData): Promise<ActionState> {
  const parsed = addEntrySchema.safeParse(Object.fromEntries(formData));
  if (!parsed.success) return { error: parsed.error.issues[0]?.message ?? "Invalid input." };
  const d = parsed.data;

  const supabase = await createClient();
  const { error } = await supabase.from("timesheet_entries").insert({
    timesheet_id: d.timesheetId,
    work_date: d.workDate,
    project_id: d.projectId || null,
    task_description: d.taskDescription || null,
    hours: d.hours,
    is_billable: d.isBillable !== "false",
  });
  if (error) return { error: plainMessage(error.message) };

  revalidatePath(`/timesheets/${d.timesheetId}`);
  return { error: null };
}

export async function deleteTimesheetEntry(entryId: string, timesheetId: string): Promise<{ error: string | null }> {
  const supabase = await createClient();
  const { error } = await supabase.from("timesheet_entries").delete().eq("id", entryId);
  revalidatePath(`/timesheets/${timesheetId}`);
  return { error: error ? plainMessage(error.message) : null };
}

const TIMESHEET_REFUSALS = /^(Add at least one entry before submitting\.|Timesheet not found|This timesheet |This account is not active|No approver could be resolved|No approval workflow|This workflow has no first step|The resolved approver)/;
const timesheetRefusal = (message: string | undefined, fallback: string) => (message && TIMESHEET_REFUSALS.test(message) ? plainMessage(message, fallback) : fallback);

/**
 * One database call (submit_timesheet): the status move, the "at least one entry" rule and the routing succeed or fail together. A refusal or
 * a routing failure leaves the timesheet a draft with its entries; nothing is cancelled on failure. A repeated submit changes nothing.
 */
export async function submitTimesheet(timesheetId: string): Promise<{ error: string | null }> {
  const supabase = await createClient();
  const employee = await currentEmployee(supabase);
  if (!employee) return { error: "No employee record is linked to your account." };

  const { count } = await supabase
    .from("timesheet_entries")
    .select("id", { count: "exact", head: true })
    .eq("timesheet_id", timesheetId);
  if (!count) return { error: "Add at least one entry before submitting." };

  const resolved = await resolveInitialApprover(supabase, "timesheet", employee.company_id, employee.id, employee.userId);
  if ("error" in resolved) return resolved;

  const { data, error } = await callOnce(() => supabase.rpc("submit_timesheet", { p_timesheet_id: timesheetId }));
  revalidatePath("/timesheets");
  revalidatePath(`/timesheets/${timesheetId}`);
  revalidatePath("/approvals");
  if (data === "submitted" || data === "already_submitted") return { error: null };
  if (error && (TIMESHEET_REFUSALS.test((error?.message ?? "")) || databaseAnswered(error))) return { error: timesheetRefusal(error.message, "The timesheet was not submitted. It is still a draft: check it and try again.") };
  // No answer (lost connection or lost reply): it may have been submitted. Read it once; never say "still a draft" on a guess.
  const now = await freshStatus(supabase, "timesheets", timesheetId);
  if (now === "submitted" || now === "pending_approval") return { error: null };
  return { error: COULD_NOT_CONFIRM };
}

/** One database call (cancel_timesheet): the timesheet is cancelled and every open approval step is closed in the same transaction. */
export async function cancelTimesheet(timesheetId: string): Promise<{ error: string | null }> {
  const supabase = await createClient();
  const { data, error } = await callOnce(() => supabase.rpc("cancel_timesheet", { p_timesheet_id: timesheetId }));
  revalidatePath("/timesheets");
  revalidatePath(`/timesheets/${timesheetId}`);
  revalidatePath("/approvals");
  if (data === "cancelled" || data === "already_cancelled") return { error: null };
  if (error && (TIMESHEET_REFUSALS.test((error?.message ?? "")) || databaseAnswered(error))) return { error: timesheetRefusal(error.message, "The timesheet was not cancelled. Reload the page and check its status.") };
  if ((await freshStatus(supabase, "timesheets", timesheetId)) === "cancelled") return { error: null };
  return { error: COULD_NOT_CONFIRM };
}
