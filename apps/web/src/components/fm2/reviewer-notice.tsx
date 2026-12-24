import { reviewerNoticeText } from "@/lib/fm2/model";
import type { Fm2NoticeResult } from "@/lib/fm2/types";

/**
 * Read-only notice for a reviewer of a PROTECTED submission: the working file was seen at a newer revision than the copy submitted. It never replaces the submitted copy and never touches the decision.
 * It is shown from an answer the page already holds (one batched read for the whole page, see Fm2ReviewerNoticeSlot): it makes no request of its own. Nothing is shown when the feature is off or the copy is
 * the latest seen; a check that could not be made says so. No buttons.
 */
export function Fm2ReviewerRevisionNotice({ result }: { result: Fm2NoticeResult }) {
  if (result.kind === "off") return null;
  if (result.kind === "failed") return <p className="text-os-ui text-[hsl(var(--os-amber))]" role="status" data-testid="fm2-notice-failed">The check for a newer working file could not load. You are reviewing the submitted copy.</p>;
  const text = reviewerNoticeText(result.notice, (iso) => new Date(iso).toLocaleString([], { dateStyle: "medium", timeStyle: "short" }));
  if (!text) return null;
  return (
    <p className="text-os-ui text-[hsl(var(--os-amber))]" role="status" data-testid="fm2-notice">
      {result.notice.state === "newer_observed" ? <strong>Working has a newer observed revision. </strong> : null}{text}
    </p>
  );
}
