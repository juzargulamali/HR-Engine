"use client";

import { useId, useState } from "react";
import Link from "next/link";
import { ChevronDown, MessageSquareText, Users } from "lucide-react";
import { OsAvatar } from "@/components/os/pills";
import { cn } from "@/lib/utils";

/** A small, stable number from the project reference (a presentation input the header already shows). It only moves the abstract artwork, so two projects look related but not identical. */
export function bandSeed(reference: string): { x: number; y: number; step: number } {
  let h = 2166136261;
  for (const ch of reference) h = Math.imul(h ^ ch.codePointAt(0)!, 16777619) >>> 0;
  return { x: 66 + (h % 27), y: -10 + ((h >>> 8) % 55), step: 2.2 + ((h >>> 16) % 9) / 10 };
}

/** One or two letters for the project mark: the first letters of the first two words of the title (any script), never a client or event name that is not already in the title. */
export function bandMonogram(title: string): string {
  const words = title.trim().split(/\s+/).filter((w) => /[\p{L}\p{N}]/u.test(w));
  const first = (w: string) => Array.from(w.replace(/^[^\p{L}\p{N}]+/u, ""))[0] ?? "";
  const letters = (words.length > 1 ? [first(words[0]!), first(words[1]!)] : [first(words[0] ?? "")]).join("");
  return letters.toLocaleUpperCase();
}

/**
 * The project header (the Enginious band). Wide screens show the reference and company, the title with its status, Project Manager and dates, and the actions (Team avatars, Feedback & changes, Chat, Manage)
 * as before. On a phone the band is one line (back, the title on one line, and a "Project details" control); the reference, company, status, people and the other actions open from that control, and
 * the full title is repeated there so a long or Arabic name can always be read in full. It follows the theme (light and dark each have their own band); the artwork is a local CSS background, never a request per project.
 */
export function ProjectHeader({ back, reference, title, company, meta, teamNames, teamHref, feedbackHref, tabs, children }: {
  /** The way back to the list (and, from a calendar entry, to that calendar), drawn on the same line as the reference so it costs no row of its own. */
  back?: React.ReactNode; reference: string; title: string; company: string; meta: React.ReactNode; teamNames?: string[]; teamHref?: string; feedbackHref?: string;
  /** The project's sections, drawn at the foot of the band so the header and the tabs read as one piece. */
  tabs?: React.ReactNode; children?: React.ReactNode;
}) {
  const [open, setOpen] = useState(false);
  const detailsId = useId();
  const shown = (teamNames ?? []).slice(0, 3);
  const extra = (teamNames ?? []).length - shown.length;
  const seed = bandSeed(reference);
  const mark = bandMonogram(title);
  const artStyle = { "--os-band-ax": `${seed.x}%`, "--os-band-ay": `${seed.y}%`, "--os-band-step": `${seed.step}rem` } as React.CSSProperties;
  const linkClass = "inline-flex min-h-11 in-[.os-signature]:pointer-coarse:min-h-[44px] items-center gap-1.5 rounded-md px-2 text-sm font-medium text-muted-foreground hover:bg-secondary/70 hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring sm:min-h-9";
  return (
    <header className="os-band" data-testid="project-header" data-details={open ? "true" : "false"} style={artStyle}>
      {/* Abstract artwork only (a plan grid and rings placed from the reference). It carries no project image, client or event and makes no request. */}
      <span className="os-band-art" aria-hidden />
      <div className="os-band-inner" id={detailsId}>
        <div className="os-band-crumb flex flex-wrap items-center gap-x-4 gap-y-0.5 text-os-ui text-muted-foreground">
          <span className="os-band-back flex flex-wrap items-center gap-x-4">{back}</span>
          <p className="os-band-ref min-w-0 break-words"><span className="font-mono">{reference}</span> · {company}</p>
        </div>
        <div className="os-band-main mt-1 flex flex-wrap items-start justify-between gap-x-6 gap-y-2">
          <div className="os-band-titlewrap min-w-0 lg:max-w-[62%]">
            {mark ? <span className="os-band-mark" aria-hidden data-testid="project-mark">{mark}</span> : null}
            <div className="os-band-text min-w-0">
            <h1 className="os-band-title break-words font-heading text-xl font-semibold leading-tight tracking-tight" title={title}>{title}</h1>
            <div className="os-band-meta mt-1.5 flex flex-wrap items-center gap-x-3 gap-y-1 text-os-ui text-muted-foreground">
              {open ? <span className="os-band-fulltitle basis-full text-sm text-foreground sm:hidden" aria-hidden>{title}</span> : null}
              {meta}
            </div>
            </div>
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
                <span>Team</span>
              </Link>
            ) : null}
            {feedbackHref ? <Link href={feedbackHref} className={linkClass} data-testid="project-feedback-link"><MessageSquareText className="h-4 w-4" aria-hidden /> <span>Feedback</span><span className="sr-only"> and changes</span></Link> : null}
            {children}
          </div>
        </div>
        <button type="button" className="os-band-toggle sm:hidden" aria-expanded={open} aria-controls={detailsId} onClick={() => setOpen((v) => !v)} data-testid="project-details-toggle">
          <span className="text-os-ui font-medium">Details<span className="sr-only">{open ? ": hide project details" : ": show project details"}</span></span>
          <ChevronDown className="h-5 w-5" aria-hidden />
        </button>
      </div>
      {tabs ? <div className="os-band-tabs">{tabs}</div> : null}
    </header>
  );
}
