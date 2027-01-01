import Link from "next/link";
import { ArrowRight, CheckCircle2, ClipboardCheck, TriangleAlert, type LucideIcon } from "lucide-react";
import { ATTENTION_LIST_ID, type Attention } from "@/lib/my-day/attention";

/**
 * The top of My Day: the date line, the greeting and ONE thing to do next, taken from the same `Attention` as the "Needs me" list (its first item), so the two
 * can never disagree. "Clear" is said only when every source loaded and nothing is waiting; a source that failed is named instead. The artwork is the approved
 * design's own picture (public/brand/os-hero-*.webp), a background only.
 */
export function DayHero({ date, greeting, name, attention, children }: { date: React.ReactNode; greeting: string; name: string | null; attention: Attention; children?: React.ReactNode }) {
  const first = attention.items[0];
  const failed = attention.errors.length > 0;
  return (
    <section className="os-day-hero" aria-labelledby="my-day-greeting">
      <div className="min-w-0">
        <div className="os-day-date">{date}</div>
        <h1 id="my-day-greeting" className="os-day-title">
          {greeting}
          {name ? <>, <span>{name}</span></> : null}
        </h1>
        {first ? (
          <Priority href={first.href} icon={first.icon} title={first.title} sub={[first.what, first.context].filter(Boolean).join(" · ")} tag={first.when} urgent={first.tier === 0} />
        ) : failed ? (
          <Priority href={`#${ATTENTION_LIST_ID}`} icon={TriangleAlert} title="Some of your day could not be loaded" sub={attention.headline.text} urgent />
        ) : (
          <div className="os-priority" data-clear="true">
            <span className="os-priority-icon"><CheckCircle2 className="h-5 w-5" aria-hidden /></span>
            <span className="min-w-0"><b>You’re clear</b><small>Nothing needs your attention right now.</small></span>
          </div>
        )}
      </div>
      {children ? <div className="os-day-tools">{children}</div> : null}
    </section>
  );
}

function Priority({ href, icon: Icon = ClipboardCheck, title, sub, tag, urgent }: { href: string; icon?: LucideIcon; title: string; sub: string; tag?: string | undefined; urgent?: boolean }) {
  return (
    <Link href={href} className="os-priority group" data-urgent={urgent ? "true" : undefined} data-testid="my-day-priority">
      <span className="os-priority-icon"><Icon className="h-5 w-5" aria-hidden /></span>
      <span className="min-w-0 flex-1">
        <span className="sr-only">Next: </span>
        <b>{title}</b>
        <small>{sub}</small>
        {tag ? <small className="os-priority-tag">{tag}</small> : null}
      </span>
      <ArrowRight className="h-5 w-5 flex-none transition-transform group-hover:translate-x-0.5" aria-hidden />
    </Link>
  );
}
