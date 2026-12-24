// FM2 file accountability: shared shapes (no server-only code, safe to import from client components).
export type Fm2Scope = "enquiry" | "project";
export type Fm2Status = "pending" | "awaiting_client" | "received" | "missing" | "not_applicable";
export type Fm2Health = "current" | "changed" | "missing" | "denied" | "unknown" | "failed_read" | "not_cloud";
export type Fm2ExceptionCode = "overdue" | "no_owner" | "owner_unavailable" | "no_due_date" | "due_unavailable" | "file_unavailable" | "file_changed" | "exception_pending_review" | "pending_upload";
export type Fm2Allowed = "attach" | "assign" | "set_due" | "decide_exception" | "recheck" | "mark_outcome";
export type Fm2Language = "en" | "ar";
export type Fm2ExceptionKind = "not_applicable" | "missing_accepted" | "deadline_extended";
export type Fm2Outcome = "open" | "not_applicable" | "missing_confirmed";

export const FM2_EXCEPTION_CODES: readonly Fm2ExceptionCode[] = ["overdue", "no_owner", "owner_unavailable", "no_due_date", "due_unavailable", "file_unavailable", "file_changed", "exception_pending_review", "pending_upload"];
export const FM2_ALLOWED: readonly Fm2Allowed[] = ["attach", "assign", "set_due", "decide_exception", "recheck", "mark_outcome"];
export const FM2_STATUSES: readonly Fm2Status[] = ["pending", "awaiting_client", "received", "missing", "not_applicable"];
export const FM2_HEALTHS: readonly Fm2Health[] = ["current", "changed", "missing", "denied", "unknown", "failed_read", "not_cloud"];

/** The delivery-plan item (activation) a project requirement belongs to, as the page load names it: the plan's reference (e.g. D004), its zone (may be empty) and its title. */
export type Fm2Activation = { key: string; zone: string; title: string };
export type Fm2Item = {
  id: string; scope: Fm2Scope; scopeId: string; category: string; label: string; language: Fm2Language | null; activationItemId: string | null; stage: string;
  ownerId: string | null; ownerName: string | null; due: string | null; nextAction: string | null;
  status: Fm2Status; health: Fm2Health; healthObservedAt: string | null;
  exceptions: Fm2ExceptionCode[]; allowed: Fm2Allowed[]; revision: number; reason?: string;
  /** Which activation this requirement is for (null: a general project or enquiry requirement, or the reader may not see the plan). */
  activation?: Fm2Activation | null;
  /** True only for a request to the CLIENT (the Sales checklist): the email or WhatsApp reminder applies to these alone. */
  external?: boolean;
  /** True when the current template no longer lists this item (kept, never deleted). */
  retired?: boolean;
  /** The company-local day of this item as the DATABASE worked it out (never recomputed in the browser or on this server). */
  today?: string | null;
  /** What an approved or pending exception means for this item, in the database's words (shown before a person decides one). */
  excEffect?: string | null;
  /** The permitted folder route for this item (ids only: no path, no Graph call). null = no job folder the reader may use. */
  folder?: { containerId: string; workspaceId: string | null; state: string } | null;
};
export type Fm2List =
  | { kind: "ok"; items: Fm2Item[]; total: number; counts: Record<Fm2ExceptionCode, number>; canManage: boolean; page: { limit: number; offset: number }; hasMore?: boolean; nextOffset?: number | null; today?: string | null }
  | { kind: "failed" }
  | { kind: "off" };

export type Fm2NoticeState = "same" | "newer_observed" | "unavailable" | "unknown";
export type Fm2ReviewerNotice = { state: Fm2NoticeState; submittedRevision: number | null; observedRevision: number | null; observedAt: string | null };
export type Fm2ReviewerNotices = { kind: "ok"; byVersion: Record<string, Fm2ReviewerNotice> } | { kind: "off" } | { kind: "failed" };
export type Fm2NoticeResult = { kind: "ok"; notice: Fm2ReviewerNotice } | { kind: "off" } | { kind: "failed" };

export type Fm2ActionResult = { error: string | null };

/** Raw row as fm2_items_list / fm2_my_items return it (snake_case). */
export type Fm2RawItem = {
  id: string; scope?: string; scope_kind?: string; scope_id: string; category: string; label: string; language?: string | null; activation_item_id?: string | null; activation?: { key?: string | null; zone?: string | null; title?: string | null } | null; external?: boolean | null; stage?: string | null;
  owner_id?: string | null; owner_name?: string | null; due?: string | null; next_action?: string | null;
  status?: string | null; health?: string | null; health_observed_at?: string | null;
  exceptions?: string[] | null; allowed?: string[] | null; revision?: number | string | null; reason?: string | null; retired?: boolean | null;
  today?: string | null; exc_effect?: string | null; folder?: { container_id?: string; workspace_id?: string | null; state?: string } | null;
};

/** `fm2_delivery_view`: delivery, documentation and readiness to move are three separate facts. Only the delivery fact is read here (the other two have their own sources on the completion page). */
export type Fm2Delivery = { kind: "ok"; deliverables: number; accepted: number; open: number } | { kind: "failed" } | { kind: "off" };
