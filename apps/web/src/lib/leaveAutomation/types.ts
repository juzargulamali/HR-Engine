import type { JobKey } from "@/lib/cron/automationJob";
import type { HeldGroup } from "@/lib/leaveAutomation/review";
import type { JobRunState } from "@/lib/leaveAutomation/db";

/** What the browser is given. Aggregate counts and plain states only: no names, ids, links, secrets or raw database answers. */
export interface RowView {
  job: JobKey;
  /** null = the status could not be loaded (Pause is still offered; Enable is not). */
  status: { enabled: boolean; /** true when the last change was a pause: the button then says Resume. */ paused: boolean; state: JobRunState; stateVersion: number; since: { by: string | null; at: string } | null; /** posted/held are null when the stored result is missing or unreadable (the page says "Result not available", never 0). */ lastRun: { status: string; at: string; posted: number | null; held: number | null } | null } | null;
}
export interface ChecksView {
  eligible: number;
  confirmed: number;
  left: number;
  /** The database's own plain reasons why this job cannot be switched on yet. */
  reasons: Record<JobKey, string[]>;
  ready: Record<JobKey, boolean>;
}
export type PanelView =
  | { kind: "not_operator" }
  | { kind: "load_failed" }
  | { kind: "ok"; rows: Record<JobKey, RowView>; checks: ChecksView | null };

export interface ReviewView {
  job: JobKey;
  review: { asOf: string; wouldPost: { people: number; days: number }; held: HeldGroup[]; heldTotal: number; needsAttention: number; excludedUndatedDays: number; outsideScope: { people: number; lots: number; days: number; heldForReview: number }; effectHash: string };
  readinessFingerprint: string;
  stateVersion: number;
  checks: ChecksView;
  excluded: Array<{ reason: string; count: number }>;
  ready: boolean;
  reasons: string[];
  needsSetup: string[];
}
export type ReviewResponse = { status: "ok"; view: ReviewView } | { status: "review_again"; view: ReviewView | null; message: string } | { status: "denied" } | { status: "failed"; message: string };
export type EnableResponse =
  | { status: "enabled" | "already_on"; replayed: boolean }
  | { status: "review_again"; view: ReviewView | null; message: string }
  | { status: "not_ready"; reasons: string[] }
  /** The request may or may not have been applied (an error, a lost reply, a replay): the state was READ again and `now` is what was found. */
  | { status: "uncertain"; now: "on" | "off" | "unknown"; message: string }
  | { status: "denied" }
  | { status: "failed"; message: string };
export type PauseResponse =
  | { status: "paused" | "already_off"; replayed: boolean }
  | { status: "uncertain"; now: "on" | "off" | "unknown"; message: string }
  | { status: "denied" }
  | { status: "failed"; message: string };
