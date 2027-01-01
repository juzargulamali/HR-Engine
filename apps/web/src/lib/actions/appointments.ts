"use server";

import { revalidatePath } from "next/cache";
import { z } from "zod";
import { getCurrentSession } from "@/lib/auth/session";
import { createClient } from "@/lib/supabase/server";
import type { ActionState } from "./companies";
import { plainMessage } from "@/lib/messages/plain";

// Country CEO / CTO appointments by a verified global founder (Round 2). The signed-in client is used throughout: the database decides who may (row 98).
const schema = z.object({ userId: z.string().uuid(), role: z.enum(["ceo", "cto"]), companyId: z.string().uuid() });

export async function appointExecutive(_prev: ActionState, formData: FormData): Promise<ActionState> {
  const parsed = schema.safeParse({ userId: formData.get("userId"), role: formData.get("role"), companyId: formData.get("companyId") });
  if (!parsed.success) return { error: "Choose the person, the post and one company. Nothing was appointed." };
  const session = await getCurrentSession();
  if (!session) return { error: "Sign in again to continue." };
  if (parsed.data.userId === session.userId) return { error: "You cannot give yourself a role. Nothing was appointed." };
  const supabase = await createClient();
  const { error } = await supabase.from("user_roles").insert({ user_id: parsed.data.userId, role: parsed.data.role, company_id: parsed.data.companyId });
  if (error) {
    if (error.code === "23505") return { error: "This person already holds that post for that company. Nothing was added." };
    if (/row-level security/i.test(error.message)) return { error: "Only the CEO or CTO can appoint a country CEO or CTO, one company at a time. Nothing was appointed." };
    return { error: plainMessage(error.message) };
  }
  revalidatePath("/people-access/appointments");
  return { error: null };
}

export async function endAppointment(roleGrantId: string): Promise<{ error: string | null }> {
  const supabase = await createClient();
  const { error } = await supabase.rpc("revoke_role_grant", { p_role_grant_id: roleGrantId });
  revalidatePath("/people-access/appointments");
  return { error: error ? (/no longer exists/.test(error.message) ? "This appointment was already ended. Nothing was changed." : error.message) : null };
}
