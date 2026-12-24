import Link from "next/link";
import { cn } from "@/lib/utils";

export interface ChooserCompany { id: string; legal_name: string }

/**
 * Which ONE company a page works in, for a person who holds the needed role in several. The page shows one company at a time and never
 * mixes two: `requested` is the `?company=` value; an id the person has no role for is ignored and the first company (by name) is used.
 */
export function pickCompany<T extends ChooserCompany>(companies: readonly T[], requested: string | undefined): T | null {
  const sorted = [...companies].sort((a, b) => a.legal_name.localeCompare(b.legal_name));
  return sorted.find((c) => c.id === requested) ?? sorted[0] ?? null;
}

/** The chooser itself: nothing when there is only one company (the page names it in its heading instead). */
export function CompanyChooser({ companies, selectedId, basePath, label = "Company" }: { companies: readonly ChooserCompany[]; selectedId: string; basePath: string; label?: string }) {
  if (companies.length < 2) return null;
  const sorted = [...companies].sort((a, b) => a.legal_name.localeCompare(b.legal_name));
  return (
    <nav aria-label={label} className="flex flex-wrap items-center gap-2" data-testid="company-chooser">
      <span className="text-sm text-muted-foreground">{label}:</span>
      {sorted.map((c) => (
        <Link
          key={c.id}
          href={`${basePath}?company=${c.id}`}
          aria-current={c.id === selectedId ? "page" : undefined}
          className={cn("rounded-md border border-border px-3 py-1.5 text-sm", c.id === selectedId ? "bg-secondary font-medium" : "text-muted-foreground hover:bg-secondary/60")}
        >
          {c.legal_name}
        </Link>
      ))}
    </nav>
  );
}
