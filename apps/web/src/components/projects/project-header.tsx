import Link from "next/link";
import { MessageSquareText, Users } from "lucide-react";
import { OsAvatar } from "@/components/os/pills";
import { cn } from "@/lib/utils";

/**
 * The quiet project header (Projects pilot of the lighter interface): title, status, Project Manager and the dates that matter on the left, a compact action area on the right.
 * Team is the avatars (a link to People & access); Feedback & changes is one click away instead of inside a menu. Plain tokens, so both themes read the same way; no artwork.
 */
export function ProjectHeader({ back, reference, title, company, meta, teamNames, teamHref, feedbackHref, tabs, children }: {
  /** The way back to the list (and, from a calendar entry, to that calendar), drawn on the same line as the reference so it costs no row of its own. */
  back?: React.ReactNode; reference: string; title: string; company: string; meta: React.ReactNode; teamNames?: string[]; teamHref?: string; feedbackHref?: string;
  /** The project's sections, drawn at the foot of the band so the header and the tabs read as one piece. */
  tabs?: React.ReactNode; children?: React.ReactNode;
}) {
  const shown = (teamNames ?? []).slice(0, 3);
  const extra = (teamNames ?? []).length - shown.length;
  const linkClass = "inline-flex min-h-9 items-center gap-1.5 rounded-md px-2 max-sm:min-w-10 max-sm:justify-center text-sm font-medium text-muted-foreground hover:bg-secondary/70 hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring";
  return (
    // The Enginious band: the shared header artwork behind the title (a CSS background on this element only, never an image request per project), a dark scrim in both themes so
    // the words are always legible, and the project's sections at its foot. `os-chrome` gives the band the dark token set in either theme.
    <header className="os-band os-chrome" data-testid="project-header">
      <div className="os-band-inner">
        <div className="flex flex-wrap items-center gap-x-4 gap-y-0.5 text-[13px] text-muted-foreground">
          {back}
          <p className="min-w-0 break-words"><span className="font-mono">{reference}</span> · {company}</p>
        </div>
        <div className="mt-1 flex flex-wrap items-start justify-between gap-x-6 gap-y-2">
          <div className="min-w-0 lg:max-w-[62%]">
            <h1 className="os-band-title break-words font-heading text-xl font-semibold leading-tight tracking-tight">{title}</h1>
            <div className="mt-1.5 flex flex-wrap items-center gap-x-3 gap-y-1 text-[13px] text-muted-foreground">{meta}</div>
          </div>
          <div className="os-band-actions -mr-2 flex flex-wrap items-center gap-0.5">
            {teamHref ? (
              <Link href={teamHref} className={cn(linkClass, "gap-2")} data-testid="project-team-link" aria-label={`Team${teamNames && teamNames.length > 0 ? `: ${teamNames.join(", ")}` : ""}. Open People & access`}>
                {shown.length > 0 ? (
                  <span className="flex -space-x-1.5" aria-hidden>
                    {shown.map((n) => <OsAvatar key={n} name={n} size="lg" />)}
                    {extra > 0 ? <span className="os-avatar" data-size="lg">+{extra}</span> : null}
                  </span>
                ) : <Users className="h-4 w-4" aria-hidden />}
                <span className="max-sm:sr-only">Team</span>
              </Link>
            ) : null}
            {feedbackHref ? <Link href={feedbackHref} className={linkClass} data-testid="project-feedback-link"><MessageSquareText className="h-4 w-4" aria-hidden /> <span className="max-sm:sr-only">Feedback</span><span className="sr-only"> and changes</span></Link> : null}
            {children}
          </div>
        </div>
      </div>
      {tabs ? <div className="os-band-tabs">{tabs}</div> : null}
    </header>
  );
}
