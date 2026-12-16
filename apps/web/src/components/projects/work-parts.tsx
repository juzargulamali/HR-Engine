import Link from "next/link";
import { InfoHint } from "@/components/ui/info-hint";
import { AlertTriangle, CalendarClock, Check, ClipboardCheck, FileCheck2, FileWarning, Flag, Hourglass, MapPin, Package } from "lucide-react";
import { cn } from "@/lib/utils";
import { dateText } from "@/lib/projects/format";
import { stripSteps, type StripMilestone } from "@/app/(app)/projects/[id]/work/helpers";
import type { AttentionItem, AttentionKind } from "@/lib/projects/work-attention";

/**
 * Presentational pieces of a project's Work page. Every figure arrives already counted from the project's real records by the page;
 * nothing here estimates, so an empty input renders nothing (or a plain "none") rather than a made-up value.
 */

const STATUS_WORDS: Record<string, string> = {
  planned: "Planned", in_progress: "In progress", ready_for_acceptance: "Ready for acceptance", accepted: "Accepted", deferred: "Deferred",
};

/**
 * The milestones of the project in order, with where it stands: done, the one coming next, late ones in amber. On a phone it is a plain
 * vertical list. `basis` is the sentence the progress figure rests on (accepted required milestones), shown as written.
 */
export function MilestoneStrip({ milestones, today, basis, percent, manageHref, max = 6 }: { milestones: readonly StripMilestone[]; today: string; basis: string | null; percent: number | null; manageHref: string; max?: number }) {
  const steps = stripSteps(milestones, today);
  if (steps.length === 0) return null;
  if (steps.length === 1) {
    // One milestone does not need a strip: a single quiet row says what it is, when, and where it stands.
    const { m, state } = steps[0]!;
    return (
      <section aria-label="Milestones" className="os-card flex flex-wrap items-center gap-x-4 gap-y-1.5 px-4 py-3">
        <span className="os-node flex-none" data-state={state === "later" ? undefined : state}>
          {state === "done" ? <Check className="h-3.5 w-3.5" aria-hidden /> : null}
          {state === "late" ? <AlertTriangle className="h-3 w-3 text-[hsl(var(--os-amber))]" aria-hidden /> : null}
        </span>
        <div className="min-w-0 flex-1 basis-48">
          <p className="truncate text-sm font-semibold" title={m.title}><span className="font-normal text-muted-foreground">Milestone · </span>{m.title}</p>
          <p className={cn("text-os-ui", state === "late" ? "font-medium text-[hsl(var(--os-amber))]" : "text-muted-foreground")}>
            {state === "late" ? "Overdue · " : ""}{m.dueDate ? dateText(m.dueDate) : "No date"} · {STATUS_WORDS[m.status] ?? m.status}{m.isRequired ? "" : " · optional"}{basis ? ` · ${basis}` : ""}
          </p>
        </div>
        <Link href={manageHref} className="text-sm font-medium text-accent underline-offset-4 hover:underline">Manage milestones</Link>
      </section>
    );
  }
  // Keep the next one in view when there are more than fit: show it and the ones around it, always the last accepted before it.
  const firstOpen = steps.findIndex((s) => s.state !== "done");
  const start = steps.length <= max ? 0 : Math.min(Math.max(0, (firstOpen === -1 ? steps.length : firstOpen) - 1), steps.length - max);
  const shown = steps.slice(start, start + max);
  const hidden = steps.length - shown.length;
  return (
    <section aria-label="Milestones" className="os-card px-4 py-3.5 sm:px-5">
      <div className="mb-3 flex flex-wrap items-baseline justify-between gap-x-4 gap-y-1">
        <h2 className="font-heading text-base font-semibold">Upcoming milestones</h2>
        <div className="flex flex-wrap items-baseline gap-x-3 text-sm text-muted-foreground">
          {basis ? <span>{basis}{percent !== null ? ` (${percent}%)` : ""}</span> : <span>No required milestone yet</span>}
          <Link href={manageHref} className="font-medium text-accent underline-offset-4 hover:underline">{hidden > 0 ? `View all ${steps.length}` : "Manage milestones"}</Link>
        </div>
      </div>
      <ol className="flex flex-col gap-3 sm:flex-row sm:gap-0">
        {shown.map(({ m, state }, i) => (
          <li key={m.id} className="os-step flex items-start gap-3 sm:flex-col sm:gap-2">
            <div className="flex items-center sm:w-full">
              <span className="os-node" data-state={state === "later" ? undefined : state}>
                {state === "done" ? <Check className="h-3.5 w-3.5" aria-hidden /> : null}
                {state === "late" ? <AlertTriangle className="h-3 w-3 text-[hsl(var(--os-amber))]" aria-hidden /> : null}
              </span>
              {i < shown.length - 1 ? <span className="os-rail hidden sm:block" data-done={state === "done" ? "true" : "false"} aria-hidden /> : null}
            </div>
            <div className="min-w-0 pr-3">
              <p className="truncate text-sm font-semibold" title={m.title}>{m.title}</p>
              <p className={cn("text-os-ui", state === "late" ? "font-medium text-[hsl(var(--os-amber))]" : "text-muted-foreground")}>
                {state === "late" ? "Overdue · " : ""}{m.dueDate ? dateText(m.dueDate) : "No date"}
              </p>
              <p className="text-os-ui text-muted-foreground">{STATUS_WORDS[m.status] ?? m.status}{m.isRequired ? "" : " · optional"}</p>
            </div>
          </li>
        ))}
      </ol>
    </section>
  );
}

const TONE_TEXT = { red: "text-[hsl(var(--os-red))]", amber: "text-[hsl(var(--os-amber))]", blue: "text-[hsl(var(--os-info))]", quiet: "text-muted-foreground" } as const;
const KIND_ICON: Record<AttentionKind, typeof AlertTriangle> = { blocker: AlertTriangle, review: ClipboardCheck, output: FileCheck2, output_changes: FileWarning, overdue: CalendarClock, due_today: CalendarClock, in_review: Hourglass, milestone: Flag, equipment: Package };

function AttentionRow({ a, recovery }: { a: AttentionItem; recovery?: React.ReactNode }) {
  const Icon = KIND_ICON[a.kind];
  return (
    <li className="flex items-start gap-2.5 py-2 text-sm" data-testid={a.taskId ? `work-output-${a.taskId}` : undefined}>
      <Icon className={cn("mt-0.5 h-4 w-4 flex-none", TONE_TEXT[a.tone])} aria-hidden />
      <div className="min-w-0 flex-1">
        <p className="break-words">
          <span className={cn("font-semibold", TONE_TEXT[a.tone])}>{a.label}</span>
          <span className="text-muted-foreground"> · </span>
          <Link href={a.href} scroll={false} className="font-medium underline-offset-4 hover:underline">{a.title}</Link>
        </p>
        <p className="break-words text-os-ui text-muted-foreground">Owner: {a.owner} · {a.due ? `Due ${dateText(a.due)}` : "No due date recorded"}</p>
        {a.expected ? <p className="break-words text-os-ui text-muted-foreground">Expected output: {a.expected}</p> : null}
        {a.detail ? <p className="break-words text-os-ui text-muted-foreground">{a.detail}</p> : null}
        {a.next ? <p className="break-words text-os-ui" data-testid="attention-next">Next: {a.next}</p> : null}
        {recovery ? <div className="mt-1.5">{recovery}</div> : null}
      </div>
    </li>
  );
}

/**
 * The first thing on a project's Work page: what needs the person looking at it, and what is waiting on someone else, each with its owner, its due date (or that none is
 * recorded) and a link to the task or record. Every line is a recorded fact; when nothing is waiting it says so in one line. `importRecovery` is the existing "import the
 * handover equipment" control, shown under the failed-import line only.
 */
export function WorkAttention({ needsYou, waiting, importRecovery, nextOnSite, max = 5 }: { needsYou: readonly AttentionItem[]; waiting: readonly AttentionItem[]; importRecovery?: React.ReactNode; nextOnSite?: React.ReactNode; max?: number }) {
  if (needsYou.length === 0 && waiting.length === 0) {
    return (
      <section aria-label="What needs doing" className="os-card space-y-3 px-4 py-3" data-testid="work-attention">
        <p className="text-sm"><span className="font-semibold">Nothing needs you right now.</span><InfoHint label="what needs you" className="ml-1">No blocker, review, overdue task or equipment decision is recorded for this project.</InfoHint></p>
        {nextOnSite ? <div data-testid="work-next-on-site">{nextOnSite}</div> : null}
      </section>
    );
  }
  const group = (title: string, items: readonly AttentionItem[], testid: string, empty: string) => (
    <div className="min-w-0" data-testid={testid}>
      <h3 className="text-os-ui font-semibold uppercase tracking-wide text-muted-foreground">{title} <span className="tabular-nums">({items.length})</span></h3>
      {items.length === 0 ? <p className="py-2 text-sm text-muted-foreground">{empty}</p> : (
        <ul className="divide-y divide-border/70">
          {items.slice(0, max).map((a) => <AttentionRow key={a.key} a={a} recovery={a.recovery === "import" ? importRecovery : undefined} />)}
        </ul>
      )}
      {items.length > max ? <p className="pt-1 text-os-ui text-muted-foreground">Showing {max} of {items.length}. The task list and Deliverables have the rest.</p> : null}
    </div>
  );
  return (
    <section aria-label="What needs doing" className="os-card os-warm px-4 py-3.5 sm:px-5" data-testid="work-attention">
      <h2 className="mb-2 font-heading text-base font-semibold">What needs doing</h2>
      <div className={cn("grid gap-x-8 gap-y-3", nextOnSite ? "lg:grid-cols-3" : "lg:grid-cols-2")}>
        {group("Needs you", needsYou, "attention-needs-you", "Nothing needs you right now.")}
        {group("Waiting on someone else", waiting, "attention-waiting", "Nothing is waiting on anyone else.")}
        {nextOnSite ? <div className="min-w-0" data-testid="work-next-on-site">{nextOnSite}</div> : null}
      </div>
    </section>
  );
}

export interface SummaryFact { label: string; value: string; detail?: string | null; href: string; linkText: string; tone?: "red" | "amber" | "quiet" }

/** The Project Manager's delivery summary: the next milestone, the next site booking and the equipment decision, each from existing records with a link to where it is managed. */
export function DeliverySummary({ facts }: { facts: readonly SummaryFact[] }) {
  return (
    <section aria-label="Delivery summary" className="os-card px-4 py-3 sm:px-5" data-testid="delivery-summary">
      <h2 className="mb-2 font-heading text-base font-semibold">Delivery summary</h2>
      <dl className="grid gap-x-6 gap-y-3 sm:grid-cols-3">
        {facts.map((f) => (
          <div key={f.label} className="min-w-0">
            <dt className="text-os-ui text-muted-foreground">{f.label}</dt>
            <dd className="break-words text-sm">
              <span className={cn("block font-medium", f.tone === "red" ? TONE_TEXT.red : f.tone === "amber" ? TONE_TEXT.amber : undefined)}>{f.value}</span>
              {f.detail ? <span className="block text-os-ui text-muted-foreground">{f.detail}</span> : null}
              <Link href={f.href} className="mt-0.5 block w-fit in-[.os-signature]:pointer-coarse:inline-flex in-[.os-signature]:pointer-coarse:items-center in-[.os-signature]:pointer-coarse:min-h-[40px] text-os-ui font-medium text-accent underline-offset-4 hover:underline">{f.linkText}</Link>
            </dd>
          </div>
        ))}
      </dl>
    </section>
  );
}

/** The prominent way into the Project Plan from the Work overview: where the Project Manager breaks each technology into requirements, assigns, schedules and releases. */
export function ProjectPlanEntry({ projectId, canManage }: { projectId: string; canManage: boolean }) {
  return (
    <section aria-label="Tracker" className="os-card flex flex-wrap items-center justify-between gap-3 px-4 py-3 sm:px-5" data-testid="project-plan-entry">
      <div className="min-w-0">
        <h2 className="font-heading text-base font-semibold">Tracker<InfoHint label="the Tracker" className="ml-1">{canManage ? "Break each technology into what it needs, assign and schedule it, release it, and see what holds up delivery." : "See what each technology needs, who does it and by when."} Tasks you update here show in the plan, and the other way round.</InfoHint></h2>
      </div>
      <div className="flex flex-wrap items-center gap-2">
        <Link href={`/projects/${projectId}/delivery`} className="inline-flex min-h-10 in-[.os-signature]:pointer-coarse:min-h-[40px] items-center rounded-md bg-primary px-4 text-sm font-semibold text-primary-foreground hover:bg-primary/90">Open the Tracker</Link>
        <Link href={`/projects/${projectId}/delivery?view=timeline`} className="text-sm font-medium text-accent underline-offset-4 hover:underline">Work schedule</Link>
      </div>
    </section>
  );
}

/** One line of the Recent activity block. `at` is the moment it was recorded (ISO), used only to put the two sources in one order; `href` is given only when the record has a page to open. */
export interface ActivityLine { key: string; subject: string; sentence?: string; when: string; who?: string; href?: string; at: string }

/** The two sources in one list, newest first. Nothing is dropped: each source arrives already bounded by its own read, so the block stays short. */
export function mergeActivity(...sources: readonly (readonly ActivityLine[])[]): ActivityLine[] {
  // Compared as moments, not as text: the two reads may write the same instant differently ("Z" or "+00:00", with or without fractions). A date that cannot be read sorts last.
  const t = (l: ActivityLine) => { const n = Date.parse(l.at); return Number.isNaN(n) ? -Infinity : n; };
  return sources.flat().sort((x, y) => t(y) - t(x));
}

/**
 * The ONE "Recent activity" block of the Work page: the project's change log (dates, status, people) and the output, review and site changes of the overview, merged by time, with one
 * link to History. It is the member-visible record, not the conversation: chat messages and task comments are never copied here. `failed` names each part whose read failed: that part
 * says it could not load while the other is still listed (an empty list would be a different statement).
 */
export function RecentActivity({ lines, failed, historyHref }: { lines: readonly ActivityLine[]; failed: readonly string[]; historyHref: string }) {
  return (
    <section aria-label="Recent activity" className="os-card p-4" data-testid="recent-activity">
      <div className="mb-2 flex items-baseline justify-between gap-2">
        <h2 className="font-heading text-base font-semibold">Recent activity<InfoHint label="recent activity" className="ml-1">The latest changes to dates, status and people, new output versions, review decisions and site schedule changes, newest first. Chat messages and task comments are not listed here. History has the full record.</InfoHint></h2>
        <Link href={historyHref} className="text-os-ui font-medium text-accent underline-offset-4 hover:underline">Full history</Link>
      </div>
      {failed.map((what) => <p key={what} className="mb-2 text-sm text-destructive" role="alert" data-testid="recent-activity-failed">Could not load {what}. Reload to try again; the full record is on History.</p>)}
      {lines.length === 0 ? (failed.length === 0 ? <p className="text-sm text-muted-foreground">No change to dates, status or people, and no output version, review decision or site change, is recorded yet.</p> : null) : (
        <ul className="space-y-2.5">
          {lines.map((l) => (
            <li key={l.key} className="text-sm">
              {l.href ? <Link href={l.href} className="block break-words font-medium underline-offset-4 hover:underline">{l.subject}</Link> : <p className="break-words font-medium">{l.subject}</p>}
              {l.sentence ? <p className="break-words text-os-ui text-muted-foreground">{l.sentence}</p> : null}
              <p className="text-os-ui text-muted-foreground">{l.who ? `${l.who} · ` : ""}{l.when}</p>
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}

/** Direct ways into the parts of the project the work depends on, each with the fact that makes it relevant. Only the ones given are shown. */
/** `note` is a fact that makes the link relevant (stays visible); `hint` is a static description (behind the ⓘ). */
export function WorkShortcuts({ items }: { items: readonly { href: string; label: string; note?: string; hint?: string }[] }) {
  if (items.length === 0) return null;
  return (
    <nav aria-label="Go to" className="os-card p-4" data-testid="work-shortcuts">
      <h2 className="mb-2 font-heading text-base font-semibold">Go to</h2>
      <ul className="space-y-2">
        {items.map((i) => (
          <li key={i.href} className="text-sm">
            <Link href={i.href} className="font-medium text-accent underline-offset-4 hover:underline">{i.label}</Link>
            {i.hint ? <InfoHint label={i.label} className="ml-1">{i.hint}</InfoHint> : null}
            {i.note ? <span className="block text-os-ui text-muted-foreground">{i.note}</span> : null}
          </li>
        ))}
      </ul>
    </nav>
  );
}

export interface SiteBooking { id: string; location: string; startsAt: string; endsAt: string; state: string; who: string }

/** The next site booking that has not ended, with its place, time and who is going. Hidden when none is booked. */
export function NextOnSiteCard({ booking, count, href, when }: { booking: SiteBooking | null; count: number; href: string; when: string }) {
  if (!booking) return null;
  return (
    <section aria-label="Next on site" className="os-card p-4">
      <h2 className="mb-2 font-heading text-base font-semibold">Next on site</h2>
      <div className="flex items-start gap-2.5 text-sm">
        <MapPin className="mt-0.5 h-4 w-4 flex-none text-accent" aria-hidden />
        <div className="min-w-0">
          <p className="break-words font-medium">{booking.location}</p>
          <p className="text-os-ui text-muted-foreground">{when}</p>
          <p className="text-os-ui text-muted-foreground">{booking.who} · {booking.state === "confirmed" ? "Confirmed" : "Tentative"}</p>
        </div>
      </div>
      <Link href={href} className="mt-2.5 inline-block text-os-ui font-medium text-accent underline-offset-4 hover:underline">{count > 1 ? `View all ${count} site bookings` : "Open site plan"}</Link>
    </section>
  );
}
