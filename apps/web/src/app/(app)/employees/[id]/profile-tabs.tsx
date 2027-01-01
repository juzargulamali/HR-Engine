import { LinkPending } from "@/components/workspace/link-pending";
import Link from "next/link";
import { ChevronDown } from "lucide-react";

export interface ProfileTab {
  value: string;
  label: string;
}

/**
 * Plain server-rendered links, not a client component — the active section
 * lives entirely in the URL (`?tab=`), so switching tabs is just normal
 * navigation: works with JS disabled, survives a refresh, and is directly
 * linkable/shareable without any client-side state to rehydrate. Horizontal
 * scroll (rather than wrapping) keeps this usable at narrow widths without a
 * separate mobile-only representation.
 */
export function ProfileTabs({ tabs, active, basePath }: { tabs: ProfileTab[]; active: string; basePath: string }) {
  const current = tabs.find((t) => t.value === active)?.label ?? "Overview";
  return (
    <>
    {/* Phone: one control that names the section shown and lists them all, instead of a row that scrolls out of sight. Plain links, so it needs no script. */}
    <details key={active} className="os-surface rounded-lg border sm:hidden" data-testid="profile-section-picker">
      <summary className="flex min-h-11 cursor-pointer items-center justify-between gap-2 px-4 text-sm font-medium"><span><span className="text-muted-foreground">Section: </span>{current}</span><ChevronDown className="h-4 w-4" aria-hidden /></summary>
      <ul className="border-t border-border p-1">
        {tabs.map((t) => <li key={t.value}><Link href={`${basePath}?tab=${t.value}`} aria-current={t.value === active ? "page" : undefined} className="relative flex min-h-11 items-center rounded-md px-3 text-sm aria-[current=page]:bg-secondary aria-[current=page]:font-semibold">{t.label}<LinkPending /></Link></li>)}
      </ul>
    </details>
    <div role="tablist" aria-label="Employee profile sections" className="os-switches os-tabs flex max-w-full overflow-x-auto max-sm:hidden!">
      {tabs.map((t) => {
        const isActive = t.value === active;
        return (
          <Link key={t.value} href={`${basePath}?tab=${t.value}`} role="tab" aria-selected={isActive} data-active={isActive ? "true" : undefined} className="os-switch relative flex-none">
            {t.label}<LinkPending />
          </Link>
        );
      })}
    </div>
    </>
  );
}
