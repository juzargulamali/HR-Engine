import { CRM_ALLOWED_FILE_SUMMARY, CRM_MAX_FILE_BYTES, validateCrmFileMeta } from "@enginious-hr/domain";
import type { FileRole } from "@/lib/projects/delivery-plan/os";

/**
 * Pure rules for the private media on the Tracker (2B): what a file is for the preview, how big it reads, and the client-side upload check. No React, no database, no network.
 * The SERVER repeats every check (prepareProjectUpload and finalizeProjectUpload in lib/actions/projectsFiles.ts); this only says so early and in words. No new limits.
 */
export const MEDIA_MAX_BYTES = CRM_MAX_FILE_BYTES;
export const MEDIA_ALLOWED_SUMMARY = CRM_ALLOWED_FILE_SUMMARY;
export const MEDIA_ACCEPT = ".pdf,.jpg,.jpeg,.png,.webp,.docx,.xlsx,.pptx,.txt,.csv";

export type PreviewKind = "image" | "pdf" | "other" | "link";

const IMAGE_MIMES = new Set(["image/jpeg", "image/png", "image/webp"]);

/** What the preview dialog shows for a file. Decided from the stored type alone, so no request is needed to know it. */
export function previewKind(mime: string | null | undefined, kind: "file" | "link" = "file"): PreviewKind {
  if (kind === "link") return "link";
  const m = (mime ?? "").toLowerCase().split(";")[0]!.trim();
  if (IMAGE_MIMES.has(m)) return "image";
  if (m === "application/pdf") return "pdf";
  return "other";
}

/** "812 KB", "3.4 MB". Empty for an unknown size (a link has none). */
export function sizeText(bytes: number | null | undefined): string {
  if (bytes == null || !Number.isFinite(bytes) || bytes < 0) return "";
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${Math.round(bytes / 1024)} KB`;
  const mb = bytes / (1024 * 1024);
  return `${mb >= 10 ? Math.round(mb) : Math.round(mb * 10) / 10} MB`;
}

const TYPE_LABELS: Record<string, string> = {
  "application/pdf": "PDF", "image/jpeg": "JPEG image", "image/png": "PNG image", "image/webp": "WebP image",
  "application/vnd.openxmlformats-officedocument.wordprocessingml.document": "Word document",
  "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet": "Excel workbook",
  "application/vnd.openxmlformats-officedocument.presentationml.presentation": "PowerPoint deck",
  "text/plain": "Text file", "text/csv": "CSV file",
};
export function typeText(mime: string | null | undefined, kind: "file" | "link" = "file"): string {
  if (kind === "link") return "Link";
  return TYPE_LABELS[(mime ?? "").toLowerCase().split(";")[0]!.trim()] ?? "File";
}

/** The message to show before anything is sent, or null when the file may be tried. Same rule as the server (validateCrmFileMeta, 20 MB). */
export function checkUpload(file: { name: string; size: number; type: string } | null | undefined): string | null {
  if (!file || file.size === 0) return "Choose a file to upload.";
  return validateCrmFileMeta({ name: file.name, size: file.size, type: file.type });
}

/** The roles a row may offer, in a fixed order, with no unknown or repeated role. An empty list falls back to reference only. */
const ALL_ROLES: readonly FileRole[] = ["reference", "workshop_photo", "install_evidence"];
export function offeredRoles(roles: readonly FileRole[] | null | undefined): FileRole[] {
  const set = new Set(roles ?? []);
  const out = ALL_ROLES.filter((r) => set.has(r));
  return out.length > 0 ? out : ["reference"];
}

/** A link object is ids and labels only: this is true when a value (as persisted or serialised) carries something that looks like a signed or tokenised URL. Used by tests and as a guard. */
export function looksLikeSignedUrl(value: unknown): boolean {
  return /[?&](token|X-Amz-Signature|X-Amz-Credential|sig|signature)=|\/object\/sign\//i.test(JSON.stringify(value) ?? "");
}
