// D9: what state is a removed working file's Microsoft item in RIGHT NOW? The restore refuses unless it is `present`, and each refusal names a different cause so the person is told what to do.
// Pure classification over a port that can only READ. A read that fails for any reason except a clear "not found" or "forbidden" is `unreadable`, never "missing".
import { CloudError, type CloudFilePort, type CloudItem } from "./types";

export type ProviderState = "present" | "missing" | "moved" | "denied" | "unreadable" | "changed" | "deleted";
export const RESTORE_MESSAGES: Record<string, string> = {
  missing: "The file can no longer be found in Microsoft 365, so it was not restored. Ask the person who manages the library.",
  deleted: "The file was deleted in Microsoft 365, so it was not restored. Ask the person who manages the library to recover it there first.",
  moved: "The file is no longer in this project's working folder, so it was not restored.",
  denied: "Enginious OS is not allowed to read this file in Microsoft 365, so it was not restored.",
  unreadable: "The file could not be checked just now. Nothing was restored. Try again.",
  changed: "The file has been replaced by a different one since it was removed, so it was not restored.",
  duplicate: "This file is already in the project under another entry, so it was not restored.",
  restored: "The file is back in the project.",
  already_live: "The file is already in the project.",
};

export async function providerStateOf(port: Pick<CloudFilePort, "getItem">, driveId: string, rec: { itemId: string; etag?: string | null; exactRevision?: boolean }, inFolder: (it: CloudItem) => Promise<boolean>): Promise<ProviderState> {
  let item: CloudItem | null;
  try { item = await port.getItem(rec.itemId); }
  catch (e) { return e instanceof CloudError && e.kind === "forbidden" ? "denied" : e instanceof CloudError && e.kind === "not_found" ? "missing" : "unreadable"; }
  if (!item) return "missing";
  if (item.isFolder || item.isShortcut || item.driveId !== driveId) return "changed";
  try { if (!(await inFolder(item))) return "moved"; } catch { return "unreadable"; }
  if (rec.exactRevision && rec.etag && item.etag && item.etag !== rec.etag) return "changed";
  return "present";
}
