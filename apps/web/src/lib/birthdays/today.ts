import { hasRoleAnyScope, type RoleGrant } from "@enginious-hr/domain";

/**
 * "Birthdays today": who may be told that a colleague has a birthday TODAY. This is a notice permission, separate from every profile permission: it carries only a display
 * name and (for executives) a region label. Never a date of birth, birth year, age, contact detail, identifier or profile link.
 *
 * WHO IS ON THE LIST is decided in the database, by `birthdays_today()` (migration 20270119000100): the viewer, their active grants, their company and country and the clock
 * all come from the database session, never from this code, the browser or a filter. In short: an active CEO or CTO (by role, any scope, no employee link needed) gets
 * every region; everybody else gets colleagues of their OWN company AND country; nobody with no verified membership gets anything; celebrants are judged on their own local
 * date, 29 February included; deleted, terminated, past-termination and missing-birth-date people never appear. What is left here is presentation: the region label.
 */
export interface BirthdayRow {
  kind: "self" | "colleague";
  display_name: string;
  given_name: string | null;
  country_code: string;
}
export interface BirthdayNotice {
  name: string;
  /** Present only for an executive viewer, to tell regional entries apart. */
  regionLabel: string | null;
}
export interface BirthdayToday {
  /** The viewer's own birthday today (the personal greeting says it once); the verified given name when there is one. */
  self: { givenName: string | null } | null;
  notices: BirthdayNotice[];
}

const REGION_LABELS: Record<string, string> = { AE: "UAE", SA: "Saudi Arabia", PL: "Poland" };

/** An active CEO or CTO grant, whatever its company or country scope. Revoked grants are never in session.grants. Used only to decide whether region labels are shown. */
export function isExecutiveViewer(grants: readonly RoleGrant[]): boolean {
  return hasRoleAnyScope(grants, "ceo") || hasRoleAnyScope(grants, "cto");
}

export function presentBirthdays(rows: readonly BirthdayRow[], executive: boolean): BirthdayToday {
  const me = rows.find((r) => r.kind === "self");
  const notices = rows
    .filter((r) => r.kind === "colleague")
    .map((r) => ({ name: r.display_name, regionLabel: executive ? REGION_LABELS[r.country_code] ?? r.country_code : null }))
    .sort((a, b) => a.name.localeCompare(b.name));
  return { self: me ? { givenName: me.given_name?.trim() || null } : null, notices };
}
