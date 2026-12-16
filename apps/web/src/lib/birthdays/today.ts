import { getBusinessDateString, hasRoleAnyScope, isBirthdayToday, resolveCountryTimeZone, type RoleGrant } from "@enginious-hr/domain";

/**
 * "Birthdays today": who may be told that a colleague has a birthday TODAY. This is a notice permission, separate from every profile permission:
 * it carries only a display name and (for executives) a region label. Never a date of birth, birth year, age, contact detail or profile link.
 *
 * Audience, derived from the signed-in viewer only (never from a filter, the browser's location or travel):
 *  - an active CEO or CTO (the actual role grant, never a job title; any company or country scope) sees today's notices for every region;
 *  - everybody else sees colleagues of their OWN assigned company AND country together;
 *  - a viewer with no linked employee record (no verified membership) sees nobody: it never falls back to all regions.
 * The viewer's own birthday is excluded here because the personal greeting already says it, once.
 */
export interface BirthdayCandidate {
  id: string;
  first_name: string;
  last_name: string;
  date_of_birth: string | null;
  company_id: string;
  country_code: string;
  employment_status: string;
  deleted_at: string | null;
  termination_date: string | null;
}
export interface BirthdayViewer {
  employeeId: string | null;
  companyId: string | null;
  countryCode: string | null;
  grants: readonly RoleGrant[];
}
export interface BirthdayNotice {
  id: string;
  name: string;
  /** Present only for an executive viewer, to tell regional entries apart. */
  regionLabel: string | null;
}

const REGION_LABELS: Record<string, string> = { AE: "UAE", SA: "Saudi Arabia", PL: "Poland" };

/** An active CEO or CTO grant, whatever its company or country scope. Revoked grants are never in session.grants. */
export function isExecutiveViewer(grants: readonly RoleGrant[]): boolean {
  return hasRoleAnyScope(grants, "ceo") || hasRoleAnyScope(grants, "cto");
}

export function selectBirthdayNotices(viewer: BirthdayViewer, candidates: readonly BirthdayCandidate[], now: Date): BirthdayNotice[] {
  const executive = isExecutiveViewer(viewer.grants);
  const hasMembership = !!viewer.employeeId && !!viewer.companyId && !!viewer.countryCode;
  if (!executive && !hasMembership) return [];
  const out: BirthdayNotice[] = [];
  for (const c of candidates) {
    if (!c.date_of_birth || c.deleted_at || c.employment_status === "terminated") continue;
    if (c.id === viewer.employeeId) continue;
    // The celebrant's own business-local date (a Warsaw birthday starts at Warsaw midnight, not Dubai's).
    const localToday = getBusinessDateString(resolveCountryTimeZone(c.country_code), now);
    if (c.termination_date && c.termination_date <= localToday) continue;
    if (!isBirthdayToday(c.date_of_birth, localToday)) continue;
    if (!executive && (c.company_id !== viewer.companyId || c.country_code !== viewer.countryCode)) continue;
    out.push({ id: c.id, name: `${c.first_name} ${c.last_name}`.trim(), regionLabel: executive ? REGION_LABELS[c.country_code] ?? c.country_code : null });
  }
  return out.sort((a, b) => a.name.localeCompare(b.name));
}
