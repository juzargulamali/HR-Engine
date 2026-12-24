import type { SupabaseClient } from "@supabase/supabase-js";

// When the explicit "Check files now" could not read the working folder (or read only part of it), the received Microsoft files of that record that it did NOT see were not looked at. The database must hear that
// (denied or could not be read) so the completion decision never treats an unseen file as fine, and says "could not be checked" rather than "missing". QA3: ONE call (fm2_file_check_record_scope) covers every received
// file of the record in a single statement, whatever page it would have been on, and leaves alone the files this check did observe (`since`), a known missing file and a known changed file. Records a refused or
// failed read only; never an "ok". The actor is the signed-in person; the database re-checks that they may read the record and that FM2 is switched on for it.
export type RecordedCheck = { ok: boolean; covered: number };
export async function recordFileCheckFailure(client: SupabaseClient, admin: SupabaseClient | null, kind: "enquiry" | "project", scopeId: string, result: "denied" | "failed_read", since?: Date): Promise<RecordedCheck> {
  try {
    if (!admin) return { ok: false, covered: 0 };
    const { data: who } = await client.auth.getUser(); const actor = who.user?.id; if (!actor) return { ok: false, covered: 0 };
    const r = await admin.rpc("fm2_file_check_record_scope", { p_actor: actor, p_scope_kind: kind, p_scope: scopeId, p_result: result, p_since: since ? since.toISOString() : null });
    if (r.error) return { ok: /not switched on for this company|switched off for this person or this record/i.test(r.error.message ?? ""), covered: 0 };   // FM2 off for the record: there is no completion decision to protect
    return { ok: true, covered: Number(r.data ?? 0) || 0 };
  } catch { return { ok: false, covered: 0 }; }
}
