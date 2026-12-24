import { isNotInstalled } from "@/lib/projects/errors";
import { logServerError } from "@/lib/log";

export interface EmploymentAccess {
  /** The database says this account is no longer active (its access cutoff was reached, or it was suspended or deactivated). The app shell is not drawn. */
  ended: boolean;
  /** This very request applied the cutoff (so the sign-in block still has to be placed). */
  cutoffApplied: boolean;
  /**
   * The account row itself is still active although access has ended: the cutoff is due but not yet applied or cannot be applied (a continuity blocker), or the person was
   * rehired and the new period has not started or its access review is not recorded. The database already refuses the session (20270126000500, section 2b); the sign-in block
   * is NOT placed for these, because the account has not been deactivated and the hold ends without a reactivation.
   */
  held: boolean;
}

interface CheckClient {
  rpc: (name: "session_employment_check") => PromiseLike<{ data: unknown; error: { code?: string; message: string } | null }>;
}

/**
 * Asks the database, on the signed-in person's own session, whether their access cutoff has been reached (migration 20270126000500, session_employment_check). The function applies
 * the cutoff itself, once, so a person who stays signed in loses access on their next page load without waiting for the daily run.
 *
 * Only an explicit answer of "not active" ends the session. A failed or unreadable check (or a database without the migration) lets the page continue: every table and function still
 * enforces its own access rules, so nothing is opened up by continuing, and a fault in this check must not lock every person out of the app. The failure is logged.
 */
export async function checkEmploymentAccess(supabase: CheckClient): Promise<EmploymentAccess> {
  try {
    const { data, error } = await supabase.rpc("session_employment_check");
    if (error) {
      if (!isNotInstalled(error)) logServerError({ route: "layout", operation: "check my employment access cutoff" }, error);
      return { ended: false, cutoffApplied: false, held: false };
    }
    if (typeof data === "object" && data !== null && !Array.isArray(data)) {
      const d = data as { active?: unknown; cutoff_applied?: unknown; account_active?: unknown };
      if (d.active === false) return { ended: true, cutoffApplied: d.cutoff_applied === true, held: d.account_active === true };
    }
    return { ended: false, cutoffApplied: false, held: false };
  } catch (error) {
    logServerError({ route: "layout", operation: "check my employment access cutoff" }, error);
    return { ended: false, cutoffApplied: false, held: false };
  }
}
