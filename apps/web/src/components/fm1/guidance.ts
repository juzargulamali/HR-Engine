import { GUIDANCE } from "@/lib/m365/fm1/types";
import type { Fm1Result } from "@/lib/m365/fm1/types";

// One distinct sentence per cause. The server's own message wins (it may name the specific step); the fixed sentence is the fallback so a result that carries only a code never reads as a generic problem.
const BY_CODE: Partial<Record<NonNullable<Fm1Result["code"]>, string>> = {
  unreadable: GUIDANCE.unreadable, missing: GUIDANCE.missing, forbidden: GUIDANCE.forbidden, renamed: GUIDANCE.renamed, displaced: GUIDANCE.displaced, ambiguous: GUIDANCE.ambiguous,
  moving: GUIDANCE.moving, needs_review: GUIDANCE.needs_review, boundary: GUIDANCE.boundary, config: GUIDANCE.config, off: GUIDANCE.off,
  retry: "The move did not finish. Nothing was lost; try it again in a moment.", busy: "Another change to this job folder is in progress. Try again in a moment.",
  not_allowed: "You do not have the right to do this.", pending_work: "Some uploads or copies for this job are not finished yet. Wait for them, then try again.",
  no_destination: "There is no place to move this job folder to from here.",
};
export const guidanceText = (r: { message?: string; code?: Fm1Result["code"] }): string => (r.message && r.message.trim()) || (r.code ? BY_CODE[r.code] : undefined) || "That did not work. Nothing was changed.";
export const STALE = /changed by someone else|removed from the list by someone else/i;
