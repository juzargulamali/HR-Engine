import "server-only";
import { createAdminClient } from "@/lib/supabase/admin";

/**
 * Blocks an account from signing in again (and from refreshing a session) once the DATABASE has already recorded it as deactivated by an employment access cutoff
 * (migration 20270126000500: _hr_process_exit). The same sign-in block as lib/actions/account-status.ts uses for a System Administrator's deactivation.
 * NOT a server action and never exported from one: only server code that has just been told by the database that the cutoff was applied may call it.
 * Returns false when the block could not be placed; the caller says so (the account is already inactive in the database either way).
 */
export async function blockSignIn(userId: string): Promise<boolean> {
  try {
    const { error } = await createAdminClient().auth.admin.updateUserById(userId, { ban_duration: "876600h" });
    return !error;
  } catch {
    return false;
  }
}
