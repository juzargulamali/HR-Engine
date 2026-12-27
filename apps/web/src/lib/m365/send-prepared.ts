"use client";
import { createClient } from "@/lib/supabase/client";
import { UploadError, uploadFileToSession } from "./upload-client";

/**
 * Sends the bytes of a prepared private upload where the SERVER said: straight to the Microsoft upload session (Microsoft-only mode; null session = already there, send nothing), or to the named
 * private quarantine bucket (the older path). Returns a plain sentence on failure, null when sent. The server re-checks everything at the finalise step.
 */
export async function sendPrepared(prepared: { provider: "microsoft"; session: { address: string; expiresAt?: string | null } | null } | { path: string; token: string }, bucket: "crm-quarantine" | "proj-quarantine", file: File): Promise<string | null> {
  if ("provider" in prepared) {
    if (!prepared.session) return null;
    try { await uploadFileToSession(file, prepared.session); return null; } catch (e) { return e instanceof UploadError ? e.message : "The upload did not complete. Check your connection and try again."; }
  }
  const { error } = await createClient().storage.from(bucket).uploadToSignedUrl(prepared.path, prepared.token, file, { contentType: file.type });
  return error ? "The upload did not complete. Check your connection and try again." : null;
}
