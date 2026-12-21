import type { SupabaseClient } from "@supabase/supabase-js";

// Where may a NEW file for a record go? The database decides (file_cloud_enabled = company switch ON + listed person + listed record + cloud_files_enabled); no Microsoft contact is made.
// 'cloud'   = the record is Microsoft-managed: the old private (Supabase quarantine) upload must refuse, so no stale form or old client can write a Storage object for it.
// 'legacy'  = off / out of the pilot: the existing private path, unchanged.
// 'unknown' = the answer could not be read: refuse with a retry message. It is never treated as 'legacy' (that would be a silent write to Supabase) and never as 'cloud' (it would block everyone).
export type UploadRoute = "cloud" | "legacy" | "unknown";

export async function cloudUploadRoute(client: SupabaseClient, kind: "enquiry" | "project", scopeId: string): Promise<UploadRoute> {
  try {
    const r = await client.rpc("file_cloud_enabled", { p_kind: kind, p_scope: scopeId });
    if (r.error) return "unknown";
    // Only an explicit boolean answers the question. null, missing or malformed data is unknown, never legacy.
    if (r.data === true) return "cloud";
    if (r.data === false) return "legacy";
    return "unknown";
  } catch { return "unknown"; }
}

export const ROUTE_UNKNOWN_MESSAGE = "Where this file should be kept could not be checked just now, so nothing was uploaded. Try again in a moment.";
export const ENQUIRY_CLOUD_MESSAGE = "This enquiry's briefs and other files are kept in Microsoft. Use Upload to Microsoft on this screen (Add a file or link, or the document checklist). Nothing was uploaded here.";
export const PROJECT_CLOUD_MESSAGE = "This project's files are kept in Microsoft. Upload the file in the task's Microsoft folder (Your files for this task), then submit it for approval there. Nothing was uploaded here.";

/** Enquiry purposes that may be Microsoft-managed. Commercial originals (proposal, purchase order, authorising e-mail, quotation, pricing) are never Microsoft-managed and keep the private path. */
export const CRM_CLOUD_PURPOSES: readonly string[] = ["brief", "other"];
/** Project purposes that may be Microsoft-managed. Evidence photos/files and restricted files keep their existing private path (clearance rules). */
export const PROJECT_CLOUD_PURPOSES: readonly string[] = ["document", "other"];
