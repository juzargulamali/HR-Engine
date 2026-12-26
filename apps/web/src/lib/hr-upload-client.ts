import { fileSha256 } from "@/lib/file-evidence";
import { createClient } from "@/lib/supabase/client";
import { uploadFileToSession } from "@/lib/m365/upload-client";
import { recoveryMessage, UPLOAD_SEND_FAILED, validateUploadMeta, type PrepareUploadResult } from "./upload-rules";

/**
 * The browser half of a private upload: sends the bytes straight to the private bucket with the one-time link the server's "prepare" step handed back (a Vercel function
 * accepts at most 4.5 MB of request body, and a Next.js action 1 MB unless raised, so a real scan cannot go through the app). Returns the sentence to show, or null on success.
 * When the server says the file is already stored (a retry), nothing is sent.
 */
export async function sendHrFile(prepared: Extract<PrepareUploadResult, { error: null }>, file: File): Promise<string | null> {
  if ("provider" in prepared) {
    if (prepared.session === null) return null;                                   // already in Microsoft (a retry): nothing to send
    try { await uploadFileToSession(file, prepared.session); return null; } catch { return UPLOAD_SEND_FAILED; }
  }
  if (prepared.token === null) return null;
  try {
    const { error } = await createClient().storage.from(prepared.bucket).uploadToSignedUrl(prepared.path, prepared.token, file, { contentType: file.type });
    return error ? UPLOAD_SEND_FAILED : null;
  } catch {
    return UPLOAD_SEND_FAILED;
  }
}

/**
 * The whole browser side for a form with an optional file: checks the file against the displayed limits (so a wrong file is refused beside the field before anything is sent),
 * asks the server to authorise and prepare the upload, then sends the bytes. Returns the sentence to show, or null when there is no file or it is now safely in private
 * storage (the form then saves its record, which checks the stored file again). `prepare` is the form's own "prepare" server action.
 */
export async function uploadChosenFile(
  file: File | null,
  prepare: (declared: { name: string; size: number; type: string; sha256?: string }) => Promise<PrepareUploadResult>,
  /** Called when the server says this submission cannot take the chosen file: the form starts a NEW submission (its other inputs stay), so pressing the form's button again begins a clean upload. */
  onStartAgain?: () => void,
  /** Called once the server has prepared THIS selection: the id the final form must carry back, and the digest of the chosen file. */
  onPrepared?: (p: { attemptId: string | null; sha256: string }) => void,
  /** The accessible name of the button that starts the save (the same constant the button renders): a refusal that needs a new upload says to press exactly it. */
  label: string = "Save",
): Promise<string | null> {
  if (!file) return null;
  const problem = validateUploadMeta({ name: file.name, size: file.size, type: file.type });
  if (problem) return problem;
  try {
    // The chosen file's SHA-256 is part of the upload: the server ties the attempt to exactly this content, so finishing it with any other file records nothing.
    const sha256 = await fileSha256(file);
    if (!sha256) return "This browser could not check the file you chose, so it was not uploaded. Use a current browser and choose the file again.";
    const prepared = await prepare({ name: file.name, size: file.size, type: file.type, sha256 });
    if (prepared.error !== null) {
      if ("startAgain" in prepared && prepared.startAgain) { onStartAgain?.(); return recoveryMessage(prepared.error, label); }
      return prepared.error;
    }
    onPrepared?.({ attemptId: "attemptId" in prepared ? prepared.attemptId : null, sha256 });
    return await sendHrFile(prepared, file);
  } catch {
    return "Something went wrong while uploading. Try again.";
  }
}
