/**
 * Which ONE company Attendance, Payroll and Letters work in. Pure, shared by the three server pages. No permission is decided here: the caller passes only the
 * companies the person's roles allow for THAT page, and anything else (address, cookie, employee record) is checked against that list.
 *
 *   1. the company named in the address, when allowed;
 *   2. the only allowed company;
 *   3. the last company the person chose on one of these pages in this signed-in session;
 *   4. the company that employs them;
 *   5. otherwise nothing: the page asks. It never picks by name or by the order the companies came back in.
 *
 * An address that names a company the person cannot use here is never silently replaced: `refused` is set so the page says so, and with several companies it asks.
 */
export const WORK_COMPANY_COOKIE = "hr_company";

export type WorkCompanyFrom = "asked" | "only" | "remembered" | "home" | "choose";
export interface WorkCompany<T> { company: T | null; from: WorkCompanyFrom; refused: boolean }

export function chooseWorkCompany<T extends { id: string }>(
  companies: readonly T[],
  options: { asked?: string | null; remembered?: string | null; home?: string | null } = {},
): WorkCompany<T> {
  const find = (id: string | null | undefined) => (id ? (companies.find((c) => c.id === id) ?? null) : null);
  const asked = find(options.asked);
  if (asked) return { company: asked, from: "asked", refused: false };
  const refused = !!options.asked;
  if (companies.length === 1) return { company: companies[0]!, from: "only", refused };
  if (!refused) {
    const remembered = find(options.remembered);
    if (remembered) return { company: remembered, from: "remembered", refused };
    const home = find(options.home);
    if (home) return { company: home, from: "home", refused };
  }
  return { company: null, from: "choose", refused };
}

/** The cookie holds "<user>:<sign-in>:<company>". Another person, or a later sign-in of the same person, reads nothing from it. */
export function rememberedCompany(value: string | undefined, binding: string | null): string | null {
  if (!value || !binding || !value.startsWith(`${binding}:`)) return null;
  return value.slice(binding.length + 1) || null;
}
