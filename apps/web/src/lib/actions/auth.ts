"use server";

import { redirect } from "next/navigation";
import { cookies } from "next/headers";
import { WORK_COMPANY_COOKIE } from "@/lib/company/work-company";
import { z } from "zod";
import { createClient } from "@/lib/supabase/server";
import { isDisplayUser, TV_PATH } from "@/lib/operations-tv/gate";

const signInSchema = z.object({
  email: z.string().email(),
  password: z.string().min(1),
  next: z.string().optional(),
});

export interface SignInState {
  error: string | null;
}

export async function signIn(_prevState: SignInState, formData: FormData): Promise<SignInState> {
  const parsed = signInSchema.safeParse(Object.fromEntries(formData));
  if (!parsed.success) {
    return { error: "Enter a valid email and password." };
  }

  const supabase = await createClient();
  const { data, error } = await supabase.auth.signInWithPassword({
    email: parsed.data.email,
    password: parsed.data.password,
  });

  if (error) {
    return { error: "That email/password combination wasn't recognized." };
  }

  // An office-board display signs in on its own account and goes straight to the board, whatever page it asked for.
  if (isDisplayUser(data?.user)) redirect(TV_PATH);
  redirect(parsed.data.next && parsed.data.next.startsWith("/") ? parsed.data.next : "/");
}

/** The company chosen on Attendance, Payroll and Letters ends with the sign-in. (It is also bound to the sign-in, so this is the second guard.) */
async function forgetWorkCompany(): Promise<void> {
  try { (await cookies()).delete(WORK_COMPANY_COOKIE); } catch { /* no request cookies to clear */ }
}

/**
 * The ordinary sidebar/account-page "Sign out" — the UI next to it (see
 * session-controls.tsx: "Sign out" vs. "Sign out of all devices") promises
 * this ends only the current session. `scope: 'local'` is what actually
 * keeps that promise: Supabase's own default (no scope argument) is
 * 'global', which revokes every session for this user everywhere, not just
 * this browser. See signOutEverywhere() below for the real every-device
 * case.
 */
export async function signOut(): Promise<void> {
  const supabase = await createClient();
  await supabase.auth.signOut({ scope: "local" });
  await forgetWorkCompany();
  redirect("/login");
}

/**
 * "Sign out of all devices" — scope: 'global' invalidates every session for
 * this user server-side (not just this browser's), the first-class Supabase
 * SDK equivalent of revoking every refresh token at once. Logged before
 * signing out, not after — signOut() ends this session too, so there'd be
 * no auth.uid() left for log_security_event() to resolve if it ran second.
 */
export async function signOutEverywhere(): Promise<void> {
  const supabase = await createClient();
  await supabase.rpc("log_security_event", { p_action: "all_device_signout_requested" });
  await supabase.auth.signOut({ scope: "global" });
  await forgetWorkCompany();
  redirect("/login");
}
