"use server";

import { revalidatePath } from "next/cache";
import { z } from "zod";
import { createClient } from "@/lib/supabase/server";
import { callOnce, COULD_NOT_CONFIRM, databaseAnswered } from "./uncertain-outcome";
import { EXCEPTION_ALREADY_DECIDED, EXCEPTION_BASIS_CHANGED } from "@/lib/payroll/release-exception";

/**
 * The exception to send an approved, unsent run that still has a leave pay difference (row 97). Finance requests it with a reason; a
 * founder (the CEO or CTO for all companies and all countries) approves or declines it once. Who may do each, the state and the basis are decided by
 * the database (payroll_release_exception_request / _decide); nothing here chooses eligibility. Each call is made once and never resent.
 * A refusal written for staff is passed on; any other failure says only that nothing was changed. Never a raw database text.
 */
export interface ExceptionResult {
  error: string | null;
  /** The page on screen is out of date (somebody decided first, or the basis changed): the page offers a refresh. */
  stale?: boolean;
  /** Nothing new was written because this was already recorded or already decided: shown as a plain note, not as a failure. */
  already?: boolean;
  /** The plain note to show with `already`. */
  notice?: string;
}

type CallError = { message?: string; code?: string; hint?: string } | null;
const SAFE = /Nothing was (changed|saved)|Reload the page|Refresh/;
const refuse = (error: CallError, fallback: string): string => {
  const m = error?.message ?? "";
  if (!m || /violates|row-level security|permission denied|relation |syntax error|function .* does not exist|Could not find the function|schema cache/i.test(m)) return fallback;
  if (SAFE.test(m)) return m;
  if (error?.code === "42501") return fallback;
  return `${m} Nothing was changed.`;
};
function refresh(runId: string) {
  revalidatePath("/payroll");
  revalidatePath(`/payroll/${runId}`);
  revalidatePath("/approvals");
}
const answerOf = (data: unknown) => (data && typeof data === "object" && !Array.isArray(data) ? (data as { replayed?: unknown }) : null);

const requestSchema = z.object({
  runId: z.string().uuid(),
  reason: z.string().trim().min(3, "Give the reason (at least 3 characters).").max(500, "Keep the reason under 500 characters."),
});

/** Finance asks for the exception. The reason is required. A repeat of the same request is not an error. */
export async function requestPayrollReleaseException(input: { runId: string; reason: string }): Promise<ExceptionResult> {
  const parsed = requestSchema.safeParse(input);
  if (!parsed.success) return { error: parsed.error.issues[0]?.message ?? "Check the form and try again." };
  const supabase = await createClient();
  const { data: auth } = await supabase.auth.getUser();
  if (!auth.user) return { error: "Not signed in." };
  const { data, error } = await callOnce(() => supabase.rpc("payroll_release_exception_request", { p_run_id: parsed.data.runId, p_reason: parsed.data.reason }));
  if (error) {
    if (databaseAnswered(error)) return { error: refuse(error as CallError, "The request was not saved. Nothing was changed. Reload the page and try again."), stale: (error as CallError)?.code === "P0001" };
    return { error: COULD_NOT_CONFIRM };
  }
  refresh(parsed.data.runId);
  return { error: null, already: answerOf(data)?.replayed === true };
}

const decideSchema = z.object({
  runId: z.string().uuid(),
  exceptionId: z.string().uuid(),
  decision: z.enum(["approved", "declined"]),
  note: z.string().trim().max(500, "Keep the note under 500 characters.").optional(),
  basisKey: z.string().min(1).max(500),
});

/** A founder decides once. Declining needs a reason. The basis key is the one the screen showed; a changed basis saves nothing. */
export async function decidePayrollReleaseException(input: { runId: string; exceptionId: string; decision: "approved" | "declined"; note?: string; basisKey: string }): Promise<ExceptionResult> {
  const parsed = decideSchema.safeParse(input);
  if (!parsed.success) return { error: parsed.error.issues[0]?.message ?? "This decision could not be read. Reload the page and try again. Nothing was changed." };
  const d = parsed.data;
  const note = d.note && d.note.length > 0 ? d.note : null;
  if (d.decision === "declined" && (!note || note.length < 3)) return { error: "Give the reason for declining. Finance reads it." };
  const supabase = await createClient();
  const { data: auth } = await supabase.auth.getUser();
  if (!auth.user) return { error: "Not signed in." };
  const { data, error } = await callOnce(() => supabase.rpc("payroll_release_exception_decide", { p_exception_id: d.exceptionId, p_decision: d.decision, p_note: note, p_basis_key: d.basisKey }));
  if (error) {
    if (databaseAnswered(error)) {
      const e = error as CallError;
      if (e?.hint === "exception_basis_changed") return { error: EXCEPTION_BASIS_CHANGED, stale: true };
      if (e?.hint === "exception_superseded") return { error: "This exception was replaced by a newer request. Refresh to read it. Nothing was changed.", stale: true };
      if (e?.hint === "exception_requester_changed") return { error: "The person who asked for this exception can no longer ask for it. Refresh: another Finance person of the company asks again. Nothing was changed.", stale: true };
      if (e?.hint === "decision_required") return { error: "Choose approve or decline. Nothing was changed." };
      if (e?.hint === "exception_already_decided") return { error: null, already: true, stale: true, notice: EXCEPTION_ALREADY_DECIDED };
      if (e?.code === "P0001") return { error: null, already: true, stale: true, notice: EXCEPTION_ALREADY_DECIDED };
      return { error: refuse(e, "The decision was not saved. Nothing was changed. Reload the page and try again."), stale: e?.code === "23514" };
    }
    return { error: COULD_NOT_CONFIRM, stale: true };
  }
  refresh(d.runId);
  if (answerOf(data)?.replayed === true) return { error: null, already: true, stale: true, notice: EXCEPTION_ALREADY_DECIDED };
  return { error: null };
}
