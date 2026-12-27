"use client";

import { useCallback, useRef, useState } from "react";
import { finalizeProjectUpload, prepareProjectUpload } from "@/lib/actions/projectsFiles";
import { checkUpload } from "@/lib/projects/media";
import { sendPrepared } from "@/lib/m365/send-prepared";
import { getWriteState, useWritesHeld } from "@/lib/pwa/write-tracker";

export type UploadPhase = "idle" | "checking" | "uploading" | "verifying";
export const UPLOAD_PHASE_TEXT: Record<UploadPhase, string> = { idle: "", checking: "Checking the file…", uploading: "Uploading privately…", verifying: "Checking the file's contents…" };
export type UploadResult = { error: string } | { error: null; fileId: string };

/**
 * The existing private upload as one reusable step (the same three calls as documents/file-forms.tsx): the file is checked here, the server prepares a one-time signed upload to the private
 * QUARANTINE bucket, the browser sends the bytes straight there, and the server then re-reads and validates them before the file exists for anyone. Returns the new file's id, or a plain message.
 * No URL is kept anywhere: the signed upload token lives only inside this call.
 */
export function usePrivateUpload(projectId: string) {
  const [phase, setPhase] = useState<UploadPhase>("idle");
  const running = useRef(false);
  const held = useWritesHeld(); // a save of unknown outcome has not been compared with the server yet: no new upload until it has
  const upload = useCallback(async (file: File | null | undefined, opts: { label?: string; purpose?: string; restricted?: boolean } = {}): Promise<UploadResult> => {
    if (running.current) return { error: "An upload is already running." };
    if (getWriteState().held) return { error: "A save was interrupted and its result is not known yet. Uploading stays off until this page has been re-read from the server; look at the project's files first." };
    const problem = checkUpload(file);
    if (problem || !file) return { error: problem ?? "Choose a file to upload." };
    running.current = true;
    let stage: UploadPhase = "checking";
    try {
      setPhase("checking");
      const prepared = await prepareProjectUpload({ projectId, name: file.name, size: file.size, type: file.type, purpose: opts.purpose ?? "document", label: opts.label?.trim() || file.name, restricted: !!opts.restricted });
      if (prepared.error !== null) return { error: prepared.error };
      stage = "uploading"; setPhase("uploading");
      const upErr = await sendPrepared(prepared, "proj-quarantine", file);
      if (upErr) return { error: `${upErr} Your other entries are kept.` };
      stage = "verifying"; setPhase("verifying");
      const fin = await ("provider" in prepared ? finalizeProjectUpload(prepared.intentId, { projectId, name: file.name, size: file.size, type: file.type, purpose: opts.purpose ?? "document", restricted: !!opts.restricted, label: opts.label?.trim() || file.name }) : finalizeProjectUpload(prepared.intentId));
      if (fin.error) return { error: fin.error };
      const id = (fin as { id?: string }).id;
      return id ? { error: null, fileId: id } : { error: "The file was added but could not be attached. Choose it from the project's files." };
    } catch {
      // Before the final check nothing exists for anyone (the bytes sit in the private quarantine), so trying again is safe. If the connection failed during the final check the file MAY have been added: say so.
      if (stage === "verifying") return { error: "The connection dropped while the file was being checked. It may already have been added to the project's files: look there before uploading it again." };
      return { error: "Something went wrong while uploading, and nothing was added. Check your connection and try again." };
    } finally {
      running.current = false;
      setPhase("idle");
    }
  }, [projectId]);
  return { phase, busy: phase !== "idle" || held, phaseText: UPLOAD_PHASE_TEXT[phase], upload };
}
