"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import { cn } from "@/lib/utils";
import { activeTabHref, type ProjectTabData } from "@/lib/projects/workspace-nav";

export type ProjectTab = ProjectTabData;

/**
 * The visible sections of one project (Tracker, Work, Timeline, Equipment, Files, and Budget for the people who may open it). The old overview address belongs to Work; the sections that were folded into the Plan page
 * (shown as Timeline) keep their old addresses working. Pages reached from "Manage project" light up no tab. On a phone they are one row of words that share the width
 * (and scroll sideways if the window is narrower than the words), so none needs a second line.
 */
export function ProjectTabs({ tabs, base }: { tabs: ProjectTab[]; base: string }) {
  const pathname = usePathname();
  const active = activeTabHref(pathname, base);
  return (
    <nav aria-label="Project sections" className="os-tabs flex gap-0 overflow-x-auto border-b border-border max-sm:[scrollbar-width:none] sm:gap-1">
      {tabs.map((t) => {
        const on = active === t.href;
        return (
          <Link
            key={t.href}
            href={t.href}
            aria-current={on ? "page" : undefined}
            className={cn(
              // The active mark is the one animated bar drawn by `.os-tab::after`; the border only keeps the strip's height.
              "os-tab -mb-px inline-flex min-h-11 flex-none items-center justify-center gap-2 whitespace-nowrap border-b-2 border-transparent px-3 text-sm font-semibold transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring max-sm:flex-1 max-sm:px-1 max-sm:text-[13px] sm:min-h-10 sm:flex-none sm:px-4 sm:text-[0.9375rem] sm:font-medium",
              on ? "text-foreground" : "text-muted-foreground hover:text-foreground",
            )}
          >
            <span>{t.label}</span>
            {t.badge ? <span className="rounded-full bg-[hsl(var(--os-info)/0.16)] px-1.5 text-[12px] font-semibold text-foreground">{t.badge}<span className="sr-only"> unread</span></span> : null}
          </Link>
        );
      })}
    </nav>
  );
}
