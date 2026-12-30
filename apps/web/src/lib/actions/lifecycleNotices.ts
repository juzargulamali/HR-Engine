"use server";

import { revalidatePath } from "next/cache";
import { z } from "zod";
import { createClient } from "@/lib/supabase/server";
import { RECORD_NOTICE_TYPES } from "@/lib/roundA/notice-types";

/** Marks the signed-in person's OWN resignation notices as read; no other row can be touched. */
export async function markResignationNoticesRead(formData: FormData): Promise<void> {
  const ids = z.array(z.string().uuid()).max(50).safeParse(formData.getAll("noticeId"));
  if (!ids.success || ids.data.length === 0) return;
  const supabase = await createClient();
  const { data: auth } = await supabase.auth.getUser();
  if (!auth.user) return;
  const { error } = await supabase.from("notifications").update({ read_at: new Date().toISOString() }).eq("user_id", auth.user.id).eq("type", "resignation_notice").is("read_at", null).in("id", ids.data);
  if (error) console.error("[approvals] resignation notices could not be marked read", error.message);
  revalidatePath("/approvals");
}

/** Marks the signed-in person's OWN record notices and reminders as read. Reading is not an answer. */
export async function markRecordNoticesRead(formData: FormData): Promise<void> {
  const ids = z.array(z.string().uuid()).max(50).safeParse(formData.getAll("noticeId"));
  if (!ids.success || ids.data.length === 0) return;
  const supabase = await createClient();
  const { data: auth } = await supabase.auth.getUser();
  if (!auth.user) return;
  const { error } = await supabase.from("notifications").update({ read_at: new Date().toISOString() }).eq("user_id", auth.user.id).in("type", [...RECORD_NOTICE_TYPES]).is("read_at", null).in("id", ids.data);
  if (error) console.error("[approvals] record notices could not be marked read", error.message);
  revalidatePath("/approvals");
}
