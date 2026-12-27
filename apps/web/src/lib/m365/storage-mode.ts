import type { SupabaseClient } from "@supabase/supabase-js";

// THE MODE SWITCH (row 102, file_storage_mode). INACTIVE by default. When the owner turns it on, every NEW persisted file goes to Microsoft 365 only:
// no Supabase Storage write is accepted by the database (trigger + restrictive policies on storage.objects) and every application writer refuses BEFORE it asks Supabase for anything (this file).
// The answer is tri-state on purpose: a failed or malformed read is "unreadable", NEVER "legacy" (that would be a silent write to Supabase) and never "microsoft_only" (it would block everyone
// for a temporary fault). Callers refuse the affected file operation on "unreadable" and tell the person to try again. No fallback, no dual write. NOT a server action file.
export type StorageMode = "legacy" | "microsoft_only" | "unreadable";

export async function readStorageMode(client: Pick<SupabaseClient, "rpc"> | null): Promise<StorageMode> {
  if (!client) return "unreadable";
  try {
    const r = await client.rpc("file_storage_microsoft_only");
    if (r.error) return "unreadable";
    if (r.data === true) return "microsoft_only";
    if (r.data === false) return "legacy";
    return "unreadable";
  } catch { return "unreadable"; }
}

export const MS_ONLY_WRITE_MESSAGE = "New files are kept in Microsoft 365, not in the old storage. Nothing was uploaded here.";
export const MODE_UNKNOWN_MESSAGE = "Where this file should be kept could not be checked just now, so nothing was uploaded. Try again in a moment.";

export class StorageWriteRefused extends Error {
  constructor(public readonly mode: "microsoft_only" | "unreadable") { super(mode === "microsoft_only" ? MS_ONLY_WRITE_MESSAGE : MODE_UNKNOWN_MESSAGE); }
}

/**
 * Every Supabase Storage WRITE (upload, signed upload address, copy, replace, remove) calls this first. It returns only when the mode is positively "legacy". With Microsoft-only on, or
 * when the mode cannot be read, it throws StorageWriteRefused and the caller returns the message to the person without touching Storage. The database trigger is the second, independent wall.
 */
export async function assertLegacyStorageWritable(client: Pick<SupabaseClient, "rpc"> | null): Promise<void> {
  const m = await readStorageMode(client);
  if (m !== "legacy") throw new StorageWriteRefused(m);
}

/** The same check as a plain answer for actions that return a message instead of throwing. */
export async function legacyWriteRefusal(client: Pick<SupabaseClient, "rpc"> | null): Promise<string | null> {
  const m = await readStorageMode(client);
  return m === "legacy" ? null : m === "microsoft_only" ? MS_ONLY_WRITE_MESSAGE : MODE_UNKNOWN_MESSAGE;
}
