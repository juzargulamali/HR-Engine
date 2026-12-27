"use server";

import { z } from "zod";
import { revalidatePath } from "next/cache";
import type { SupabaseClient } from "@supabase/supabase-js";
import { storedLookup, storedOpen } from "@/lib/m365/commercial-private";
import { createAdminClient } from "@/lib/supabase/admin";
import { createClient } from "@/lib/supabase/server";
import { friendlyCrmError } from "@/lib/crm/errors";
import { openClearedCloudInput } from "@/lib/m365/crm-cloud-open";
import type { ActionState } from "./companies";

// Choosing, withdrawing, receiving and opening the inputs of a Sales to Projects handover. Every check is in the database (migration 20270124000400); these actions only
// carry the request and issue the short link AFTER the database has said the caller may open that exact input. Hiding a button is never the control.
const BUCKET = "crm-files";
const uuid = z.string().uuid();
const db = async () => (await createClient()) as unknown as SupabaseClient;

export async function selectHandoverInput(opportunityId: string, handoverId: string, fileId: string, audienceConfirmed: boolean, language: "en" | "ar" | "both" = "both", replaces: string | null = null): Promise<ActionState> {
  const ids = z.object({ o: uuid, h: uuid, f: uuid }).safeParse({ o: opportunityId, h: handoverId, f: fileId });
  if (!ids.success) return { error: "Missing file." };
  if (audienceConfirmed !== true) return { error: "Confirm that everyone assigned to the project may see this file." };
  const client = await db();
  const cleared = await client.rpc("crm_file_clear_for_project", { p_file_id: ids.data.f, p_audience_confirmed: true });
  if (cleared.error) return { error: friendlyCrmError(cleared.error.message) };
  const { error } = await client.rpc("crm_handover_select_input", { p_handover_id: ids.data.h, p_file_id: ids.data.f, p_audience_confirmed: true, p_language: language, p_replaces: replaces && uuid.safeParse(replaces).success ? replaces : null });
  if (error) return { error: friendlyCrmError(error.message) };
  revalidatePath(`/sales/opportunities/${ids.data.o}/handover`);
  return { error: null };
}

export async function withdrawHandoverInput(opportunityId: string, inputId: string): Promise<ActionState> {
  const ids = z.object({ o: uuid, i: uuid }).safeParse({ o: opportunityId, i: inputId });
  if (!ids.success) return { error: "Missing file." };
  const { error } = await (await db()).rpc("crm_handover_withdraw_input", { p_input_id: ids.data.i });
  if (error) return { error: friendlyCrmError(error.message) };
  revalidatePath(`/sales/opportunities/${ids.data.o}/handover`);
  return { error: null };
}

export async function receiveHandoverInput(inputId: string, note?: string): Promise<ActionState> {
  if (!uuid.safeParse(inputId).success) return { error: "Missing file." };
  const { error } = await (await db()).rpc("proj_handover_receive_input", { p_input_id: inputId, p_note: note?.trim().slice(0, 1000) || null });
  if (error) return { error: friendlyCrmError(error.message) };
  revalidatePath("/projects/handovers");
  return { error: null };
}

/** The project manager's deliberate review of a later Sales file (a change after acceptance). */
export async function reviewHandoverInput(inputId: string, note?: string): Promise<ActionState> {
  if (!uuid.safeParse(inputId).success) return { error: "Missing file." };
  const { error } = await (await db()).rpc("proj_handover_review_input", { p_input_id: inputId, p_note: note?.trim().slice(0, 1000) || null });
  if (error) return { error: friendlyCrmError(error.message) };
  revalidatePath("/projects", "layout");
  return { error: null };
}

/** A 60-second link to one chosen input. The database decides first; the link is for that one object only. Already issued links and downloaded copies cannot be recalled. */
export async function getHandoverInputUrl(inputId: string, asProject = false): Promise<{ url: string | null; error: string | null }> {
  if (!uuid.safeParse(inputId).success) return { url: null, error: "Missing file." };
  const { data, error } = await (await db()).rpc("proj_handover_input_access", { p_input_id: inputId, p_as_project: asProject });
  if (error || !data) return { url: null, error: friendlyCrmError(error?.message ?? "The file could not be opened.") };
  const access = data as { kind?: string; storage_path: string | null; name: string | null; drive_ref?: string; item_id?: string; revision?: string };
  // A Microsoft file: the database has authorised this exact cleared item and revision; the app now asks Microsoft for a short-lived address for that revision only (never stored or logged).
  if (access.kind === "cloud") return openClearedCloudInput(await db(), inputId, { name: access.name, drive_ref: String(access.drive_ref), item_id: String(access.item_id), revision: String(access.revision) });
  const { storage_path, name } = access as { storage_path: string; name: string | null };
  // A Sales original kept in Microsoft (Microsoft-only mode): the exact recorded revision, after the database authorised this person above. Unreadable refuses; no reference = an older file.
  const inMs = await storedLookup("crm-files", storage_path);
  if (inMs === "unreadable") return { url: null, error: "The file could not be opened just now. Try again." };
  if (inMs !== "none") return storedOpen(inMs, storage_path);
  const signed = await createAdminClient().storage.from(BUCKET).createSignedUrl(storage_path, 60, { download: name ?? true });
  if (signed.error || !signed.data) return { url: null, error: "The file could not be opened." };
  return { url: signed.data.signedUrl, error: null };
}
