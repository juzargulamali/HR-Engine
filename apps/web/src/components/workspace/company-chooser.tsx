import Link from "next/link";
import { cn } from "@/lib/utils";
import { RememberCompanyLink } from "./remember-company-link";

export interface ChooserCompany { id: string; legal_name: string }

/**
 * Which ONE company a page works in, for a person who holds the needed role in several. The page shows one company at a time and never
 * mixes two: `requested` is the `?company=` value; an id the person has no role for is ignored and the first company (by name) is used.
 */
export function pickCompany<T extends ChooserCompany>(companies: readonly T[], requested: string | undefined): T | null {
  const sorted = [...companies].sort((a, b) => a.legal_name.localeCompare(b.legal_name));
  return sorted.find((c) => c.id === requested) ?? sorted[0] ?? null;
}

/**
 * The chooser itself: nothing when there is only one company (the page names it in its heading instead). Attendance, Payroll and Letters also pass `remember`
 * (the choice is kept for the signed-in session, see lib/company/work-company.ts), their own address parameter and the other parameters to keep.
 * `selectedId` null means nothing is chosen yet.
 */
export function CompanyChooser({ companies, selectedId, basePath, label = "Company", param = "company", keep, remember }: {
  companies: readonly ChooserCompany[]; selectedId: string | null; basePath: string; label?: string; param?: string; keep?: Record<string, string>; remember?: string | null;
}) {
  if (companies.length < 2) return null;
  const sorted = [...companies].sort((a, b) => a.legal_name.localeCompare(b.legal_name));
  return (
    <nav aria-label={label} className="flex flex-wrap items-center gap-2" data-testid="company-chooser">
      <span className="text-sm text-muted-foreground">{label}:</span>
      {sorted.map((c) => {
        const props = {
          href: `${basePath}?${new URLSearchParams({ ...keep, [param]: c.id }).toString()}`,
          "aria-current": c.id === selectedId ? ("page" as const) : undefined,
          className: cn("rounded-md border border-border px-3 py-1.5 text-sm", c.id === selectedId ? "bg-secondary font-medium" : "text-muted-foreground hover:bg-secondary/60"),
        };
        return remember
          ? <RememberCompanyLink key={c.id} {...props} binding={remember} companyId={c.id}>{c.legal_name}</RememberCompanyLink>
          : <Link key={c.id} {...props}>{c.legal_name}</Link>;
      })}
    </nav>
  );
}

/** Why no company is shown, or why it is not the one in the link. Not an empty list and not an error. */
export function CompanyNotice({ refused, shown, what }: { refused: boolean; shown: string | null; what: string }) {
  if (!refused && shown) return null;
  return (
    <p role="status" className="os-card max-w-2xl p-4 text-sm" data-testid="company-notice">
      {refused ? <span className="font-medium">The company in this link is not one you can use here, so it was not opened. </span> : null}
      {shown ? <>You are looking at {shown}, the only company you can use on this page.</> : <>Choose a company above to see {what}. Nothing is assumed.</>}
    </p>
  );
}
