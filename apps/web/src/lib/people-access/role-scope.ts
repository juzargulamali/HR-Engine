/** The role form's explicit "every company" choice. A blank company is never read as "every company" (HR Batch 1). */
export const ALL_COMPANIES_CHOICE = "__all_companies__";

/** How a grant's scope reads on the People & Access screens. A country with no company gives no company access. */
export function roleScopeText(grant: { companyId: string | null; countryCode?: string | null }, companyName?: string | null): string {
  if (grant.companyId) return companyName ?? "One company";
  if (grant.countryCode) return `${grant.countryCode} only: no company access until companies are named`;
  return "All companies";
}
