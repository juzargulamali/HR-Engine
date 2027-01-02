import type { SupabaseClient } from "@supabase/supabase-js";
import { createAdminClient } from "@/lib/supabase/admin";
import { createClient } from "@/lib/supabase/server";
import { getRuntime, type Runtime } from "./runtime";

// Shared helpers for the server code that talks to the cloud-file runtime. Not a server action file: nothing here is callable from a browser.
export const db = async () => (await createClient()) as unknown as SupabaseClient;
export const adminClient = () => { try { return createAdminClient() as unknown as SupabaseClient; } catch { return null; } };

export type Scope = { kind: "enquiry" | "project"; id: string; companyId: string; ref: string; segments: string[] };

/** Reads the scope AS the signed-in person: the database decides whether they can see it at all. */
export async function scopeOf(client: SupabaseClient, kind: "enquiry" | "project", id: string): Promise<Scope | null> {
  if (kind === "enquiry") {
    const { data } = await client.from("crm_opportunities").select("company_id, reference, created_at").eq("id", id).maybeSingle();
    if (!data) return null;
    const year = String(data.created_at ?? "").slice(0, 4) || "0000";
    return { kind, id, companyId: data.company_id, ref: data.reference, segments: ["Sales", year, data.reference] };
  }
  const { data } = await client.from("proj_projects").select("company_id, reference, created_at").eq("id", id).maybeSingle();
  let row = data as { company_id: string; reference: string; created_at: string } | null;
  // A colleague who was given the project's FILES only cannot read the project; the database answers just the company, reference and year for their own active assignment (proj_file_scope).
  if (!row) {
    const r = await client.rpc("proj_file_scope", { p_project: id });
    const f = (r.data ?? null) as { company_id?: string; reference?: string; created_at?: string } | null;
    if (r.error || !f?.company_id || !f.reference) return null;
    row = { company_id: f.company_id, reference: f.reference, created_at: f.created_at ?? "" };
  }
  const year = String(row.created_at ?? "").slice(0, 4) || "0000";
  return { kind, id, companyId: row.company_id, ref: row.reference, segments: ["Projects", year, row.reference] };
}

export async function runtimeFor(client: SupabaseClient, scope: Scope): Promise<Runtime> {
  const { data: auth } = await client.auth.getUser();
  return getRuntime({ db: client, admin: adminClient(), companyId: scope.companyId, scope: { kind: scope.kind, id: scope.id }, actorId: auth.user?.id ?? "" });
}
