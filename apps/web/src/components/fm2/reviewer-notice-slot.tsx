import { loadFm2ReviewNotices } from "@/lib/fm2/data";
import { Fm2ReviewerRevisionNotice } from "./reviewer-notice";

/**
 * Server slot for one awaiting version. All versions of a page share ONE database read (loadFm2ReviewNotices is cached per request and asks for the whole project), never one call per version.
 * Only a PROTECTED submission has an entry; an ordinary output, a switched-off company and a person outside the pilot get nothing and the page shows exactly what it showed before.
 */
export async function Fm2ReviewerNoticeSlot({ projectId, versionId }: { projectId: string; versionId: string }) {
  const r = await loadFm2ReviewNotices(projectId);
  if (r.kind === "off") return null;
  if (r.kind === "failed") return <Fm2ReviewerRevisionNotice result={{ kind: "failed" }} />;
  const notice = r.byVersion[versionId];
  return notice ? <Fm2ReviewerRevisionNotice result={{ kind: "ok", notice }} /> : null;
}
