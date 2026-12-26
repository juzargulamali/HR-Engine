/** The role form's explicit "every company" choice. A blank company is never read as "every company" (HR Batch 1). */
export const ALL_COMPANIES_CHOICE = "__all_companies__";

/** How a grant's scope reads on the People & Access screens. A country with no company gives no company access. */
export function roleScopeText(grant: { companyId: string | null; countryCode?: string | null }, companyName?: string | null): string {
  if (grant.companyId) return companyName ?? "One company";
  if (grant.countryCode) return `${grant.countryCode} only: no company access until companies are named`;
  return "All companies";
}

/**
 * The badge text for a role grant. "Global CEO" and "Global CTO" are said only for the unscoped post the database confirms as the fixed
 * founder post (`verifiedFounder`). Without that confirmation the plain title is shown. A scoped CEO or CTO says its company or country.
 * Nothing is inferred from a name, a job title or an admin role.
 */
export function roleBadgeLabel(grant: { role: string; companyId: string | null; countryCode?: string | null; verifiedFounder?: boolean }, roleLabel: string, companyName?: string | null): string {
  if (grant.role !== "ceo" && grant.role !== "cto") return roleLabel;
  if (grant.companyId) return `${roleLabel} of ${companyName ?? "one company"}`;
  if (grant.countryCode) return `${roleLabel} for ${grant.countryCode} (country only)`;
  return grant.verifiedFounder ? `Global ${roleLabel}` : roleLabel;
}

/** Said beside a plain CEO or CTO title only when the check itself failed. A confirmed "not the founder post" answer needs no note. */
export const GLOBAL_UNCONFIRMED_NOTE = "Couldn't confirm global access";
