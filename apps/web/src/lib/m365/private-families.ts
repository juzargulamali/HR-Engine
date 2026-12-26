import { CRM_MAX_FILE_BYTES, fileExtension, inspectCrmFileBytes, validateCrmFileMeta } from "@enginious-hr/domain";
import { inspectUploadBytes, MAX_UPLOAD_BYTES, validateUploadMeta } from "@/lib/upload-rules";
import type { Declared, FamilyRules } from "./private-store";

// The validation each family applies to the declared file BEFORE anything is sent and to the real bytes AFTER they arrive. They are the rules the existing paths use, not new ones.
/** People & HR: PDF, JPEG, PNG or WebP up to 10 MB (lib/upload-rules.ts). */
export const HR_RULES: FamilyRules = { maxBytes: MAX_UPLOAD_BYTES, meta: (d: Declared) => validateUploadMeta(d), content: (b, d) => inspectUploadBytes(b, d.type) };

/** Sales and Projects originals: the domain's name, type and content rules (`validateCrmFileMeta`, `inspectCrmFileBytes`). */
export const CRM_RULES: FamilyRules = {
  maxBytes: CRM_MAX_FILE_BYTES,
  meta: (d) => validateCrmFileMeta({ name: d.name, size: d.size, type: d.type }),
  content: (b, d) => inspectCrmFileBytes(b, fileExtension(d.name)),
};
/** Company logos and pinned quotation pictures: images only, the same content check, small. */
export const IMAGE_RULES: FamilyRules = {
  maxBytes: 4 * 1024 * 1024,
  meta: (d) => (!["image/png", "image/jpeg", "image/webp"].includes(d.type) ? "The picture must be a PNG, JPEG or WebP image." : d.size <= 0 ? "The file is empty." : null),
  content: (b, d) => inspectCrmFileBytes(b, d.type === "image/png" ? "png" : d.type === "image/webp" ? "webp" : "jpg"),
};
/** Generated letters: the PDF the server rendered itself. */
export const PDF_GENERATED_RULES: FamilyRules = {
  maxBytes: MAX_UPLOAD_BYTES,
  meta: (d) => (d.type !== "application/pdf" || d.size <= 0 ? "The letter is not a PDF." : null),
  content: (b) => (b.length > 4 && String.fromCharCode(b[0]!, b[1]!, b[2]!, b[3]!) === "%PDF" ? null : "The letter is not a PDF."),
};
