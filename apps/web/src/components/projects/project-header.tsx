import Link from "next/link";
import { MessageSquareText, Users } from "lucide-react";
import { OsAvatar } from "@/components/os/pills";
import { cn } from "@/lib/utils";

/**
 * The quiet project header (Projects pilot of the lighter interface): title, status, Project Manager and the dates that matter on the left, a compact action area on the right.
 * Team is the avatars (a link to People & access); Feedback & changes is one click away instead of inside a menu. Plain tokens, so both themes read the same way; no artwork.
 */
export function ProjectHeader({ reference, title, company, meta, teamNames, teamHref, feedbackHref, children }: {
  reference: string; title: string; company: string; meta: React.ReactNode; teamNames?: string[]; teamHref?: string; feedbackHref?: string; children?: React.ReactNode;
}) {
  const shown = (teamNames ?? []).slice(0, 3);
  const extra = (teamNames ?? []).length - shown.length;
  const linkClass = "inline-flex min-h-10 items-center gap-1.5 rounded-md px-2.5 text-sm font-medium text-muted-foreground hover:bg-secondary/70 hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring";
  return (
    <header className="border-b border-border/70 pb-3" data-testid="project-header">
      <div className="flex flex-wrap items-start justify-between gap-x-6 gap-y-3">
        <div className="min-w-0 lg:max-w-[58%]">
          <p className="text-[13px] text-muted-foreground"><span className="font-mono">{reference}</span> · {company}</p>
          <h1 className="break-words font-heading text-xl font-semibold leading-tight tracking-tight sm:text-2xl">{title}</h1>
          <div className="mt-1.5 flex flex-wrap items-center gap-x-3 gap-y-1.5 text-[13px] text-muted-foreground">{meta}</div>
        </div>
        <div className="flex flex-wrap items-center gap-1.5">
          {teamHref ? (
            <Link href={teamHref} className={cn(linkClass, "gap-2")} data-testid="project-team-link" aria-label={`Team${teamNames && teamNames.length > 0 ? `: ${teamNames.join(", ")}` : ""}. Open People & access`}>
              {shown.length > 0 ? (
                <span className="flex -space-x-1.5" aria-hidden>
                  {shown.map((n) => <OsAvatar key={n} name={n} size="lg" />)}
                  {extra > 0 ? <span className="os-avatar" data-size="lg">+{extra}</span> : null}
                </span>
              ) : <Users className="h-4 w-4" aria-hidden />}
              <span>Team</span>
            </Link>
          ) : null}
          {feedbackHref ? <Link href={feedbackHref} className={linkClass} data-testid="project-feedback-link"><MessageSquareText className="h-4 w-4" aria-hidden /> Feedback &amp; changes</Link> : null}
          {children}
        </div>
      </div>
    </header>
  );
}
