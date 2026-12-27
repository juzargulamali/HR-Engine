"use client";

import { useCallback, useState } from "react";
import { CRM_ALLOWED_FILE_SUMMARY, validateCrmFileMeta } from "@enginious-hr/domain";
import { finalizeCrmUpload, prepareCrmUpload, type PrepareUploadResult } from "@/lib/actions/crmFiles";
import { UploadError, uploadFileToSession } from "@/lib/m365/upload-client";
import { createClient } from "@/lib/supabase/client";

/**
 * The ONE private upload path for an enquiry's files, shared by "Add a file or link" and "Add proposal version" so both apply exactly the same checks and
 * storage: the name, type and size are checked in the browser and again by the server (validateCrmFileMeta), the bytes go straight to the private quarantine
 * bucket (a Vercel function accepts at most 4.5 MB, so they cannot pass through the app), and the server then checks what actually arrived before the file is
 * registered on the enquiry. See lib/actions/crmFiles.ts. Nothing here decides a rule.
 */
export const CRM_FILE_ACCEPT = ".pdf,.jpg,.jpeg,.png,.webp,.docx,.xlsx,.pptx,.txt,.csv";
/** What may be uploaded, said once behind the ⓘ beside a file field. */
export const FILE_RULES_HELP = `Allowed: ${CRM_ALLOWED_FILE_SUMMARY}. Executables and macro-enabled files are refused. The file is stored privately and is only available after it has been checked.`;

export type UploadPhase = "idle" | "checking" | "uploading" | "verifying";
export const UPLOAD_PHASE_TEXT: Record<UploadPhase, string> = { idle: "", checking: "Checking the file…", uploading: "Uploading privately…", verifying: "Checking the file's contents…" };

/** `fileId` is the registered file (null only if the server did not return it: the file is then on the enquiry all the same). */
export type UploadResult = { error: string } | { error: null; fileId: string | null };

/**
 * Sends the bytes of a prepared upload where the server said: straight to the Microsoft upload session (Microsoft-only mode) or to the private quarantine bucket (the older path). null = sent.
 * The same two steps serve "Add a file", "Add proposal version" and the estimate item photo.
 */
export async function sendPreparedCrmFile(prepared: Extract<PrepareUploadResult, { error: null }>, file: File): Promise<string | null> {
  if ("provider" in prepared) {
    if (!prepared.session) return null;                      // already there (a retry): nothing to send
    try { await uploadFileToSession(file, prepared.session); return null; } catch (e) { return e instanceof UploadError ? e.message : "The upload did not complete. Check your connection and try again."; }
  }
  const { error } = await createClient().storage.from("crm-quarantine").uploadToSignedUrl(prepared.path, prepared.token, file, { contentType: file.type });
  return error ? "The upload did not complete. Check your connection and try again." : null;
}
/** The finalise call for either path (the Microsoft path hands back the file's declared details, which the server re-checks against the real file). */
export function finishPreparedCrmFile(prepared: Extract<PrepareUploadResult, { error: null }>, input: { opportunityId: string; file: File; purpose: string; label: string }) {
  if (!("provider" in prepared)) return finalizeCrmUpload(prepared.intentId);
  return finalizeCrmUpload(prepared.intentId, { opportunityId: input.opportunityId, name: input.file.name, size: input.file.size, type: input.file.type, purpose: input.purpose, label: input.label || undefined });
}

export async function uploadCrmFile(input: { opportunityId: string; file: File | null; purpose: string; label: string }, onPhase: (p: UploadPhase) => void = () => {}): Promise<UploadResult> {
  const { file } = input;
  if (!(file instanceof File) || file.size === 0) return { error: "Choose a file to upload." };
  const problem = validateCrmFileMeta({ name: file.name, size: file.size, type: file.type });
  if (problem) return { error: problem };
  try {
    onPhase("checking");
    const prepared = await prepareCrmUpload({ opportunityId: input.opportunityId, name: file.name, size: file.size, type: file.type, purpose: input.purpose, label: input.label });
    if (prepared.error !== null) return { error: prepared.error };
    onPhase("uploading");
    const sendError = await sendPreparedCrmFile(prepared, file);
    if (sendError) return { error: sendError };
    onPhase("verifying");
    const result = await finishPreparedCrmFile(prepared, { opportunityId: input.opportunityId, file, purpose: input.purpose, label: input.label });
    if (result.error) return { error: result.error };
    return { error: null, fileId: result.fileId ?? null };
  } catch {
    return { error: "Something went wrong while uploading. Try again." };
  } finally {
    onPhase("idle");
  }
}

/** The upload with its progress words, for a form. The caller keeps the error it shows (a rejected file's reason stays on screen until the next attempt). */
export function useCrmUpload(opportunityId: string) {
  const [phase, setPhase] = useState<UploadPhase>("idle");
  const upload = useCallback((file: File | null, purpose: string, label = "") => uploadCrmFile({ opportunityId, file, purpose, label }, setPhase), [opportunityId]);
  return { phase, busy: phase !== "idle", phaseText: UPLOAD_PHASE_TEXT[phase], upload };
}
