import "server-only";
import { cookies } from "next/headers";
import type { CurrentSession } from "@/lib/auth/session";
import type { createClient } from "@/lib/supabase/server";
import { chooseWorkCompany, rememberedCompany, WORK_COMPANY_COOKIE, type WorkCompany } from "./work-company";

type Supabase = Awaited<ReturnType<typeof createClient>>;

/** "<user>:<sign-in>" for the current signed-in session, or null when the sign-in cannot be told apart (then nothing is remembered). */
async function signInBinding(supabase: Supabase, userId: string): Promise<string | null> {
  try {
    const { data } = await supabase.auth.getSession();
    const payload = data.session?.access_token.split(".")[1];
    if (!payload) return null;
    const claims = JSON.parse(Buffer.from(payload, "base64url").toString("utf8")) as { sub?: unknown; session_id?: unknown };
    return claims.sub === userId && typeof claims.session_id === "string" ? `${userId}:${claims.session_id}` : null;
  } catch {
    return null;
  }
}

/** The company that employs the person. A failed or ambiguous read means no default (the page then asks), never a guess. */
async function homeCompany(supabase: Supabase, employeeId: string | null): Promise<string | null> {
  if (!employeeId) return null;
  const { data, error } = await supabase.from("employees").select("company_id").eq("id", employeeId).maybeSingle();
  if (error || !data) return null;
  return (Array.isArray(data) ? (data.length === 1 ? (data[0] as { company_id?: string }).company_id : null) : data.company_id) ?? null;
}

/**
 * The company for one of the three pages, and `remember`: the binding the chooser writes with an explicit choice. Opening a link never writes anything.
 */
export async function resolveWorkCompany<T extends { id: string }>(
  supabase: Supabase,
  session: Pick<CurrentSession, "userId" | "employeeId">,
  companies: readonly T[],
  asked: string | null | undefined,
): Promise<WorkCompany<T> & { remember: string | null }> {
  if (companies.length < 2) return { ...chooseWorkCompany(companies, { asked }), remember: null };
  const remember = await signInBinding(supabase, session.userId);
  let stored: string | undefined;
  try { stored = (await cookies()).get(WORK_COMPANY_COOKIE)?.value; } catch { stored = undefined; }
  const remembered = rememberedCompany(stored, remember);
  const first = chooseWorkCompany(companies, { asked, remembered });
  if (first.company || first.refused) return { ...first, remember };
  return { ...chooseWorkCompany(companies, { asked, home: await homeCompany(supabase, session.employeeId) }), remember };
}
