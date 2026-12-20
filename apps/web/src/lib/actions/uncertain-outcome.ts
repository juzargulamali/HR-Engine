import type { createClient } from "@/lib/supabase/server";

type Supabase = Awaited<ReturnType<typeof createClient>>;
type CallError = { message?: string; code?: string } | null;

/** What a person is told when a change was sent but its answer never arrived, and a fresh read could not settle it either. */
export const COULD_NOT_CONFIRM = "We couldn't confirm the change. Refresh to check the status.";

/** One database call, made once (never resent). A request that throws is returned as an error with no database code. */
export async function callOnce<T>(run: () => PromiseLike<{ data: T | null; error: CallError }>): Promise<{ data: T | null; error: CallError }> {
  try {
    const { data, error } = await run();
    return { data, error };
  } catch {
    return { data: null, error: { message: "" } };
  }
}

/**
 * True when the DATABASE answered with an error (it carries an SQLSTATE or PostgREST code): the transaction was rolled back, so nothing
 * changed. An error without a code is a lost connection or a lost reply: the change may or may not have been saved.
 */
export const databaseAnswered = (error: CallError): boolean => Boolean(error?.code);

/** After an uncertain answer: one fresh read of the record's status. `null` means it could not be read (never treated as "unchanged"). */
export async function freshStatus(supabase: Supabase, table: "reimbursement_claims" | "timesheets" | "payroll_export_runs", id: string): Promise<string | null> {
  try {
    const { data, error } = await supabase.from(table).select("status").eq("id", id).maybeSingle();
    if (error || !data) return null;
    return String((data as { status: unknown }).status);
  } catch {
    return null;
  }
}
