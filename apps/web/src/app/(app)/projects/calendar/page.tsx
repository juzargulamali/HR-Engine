import { FilterForm, FilterResults, FilterScope } from "@/components/workspace/filter-form";
import { LinkPending } from "@/components/workspace/link-pending";
import Link from "next/link";
import { Alert } from "@/components/ui/alert";
import { Select } from "@/components/ui/select";
import { Button } from "@/components/ui/button";
import { Panel } from "@/components/projects/parts";
import { PageTitle } from "@/components/projects/page-title";
import { CalendarShell } from "@/components/projects/calendar/calendar-views";
import { SpanBars } from "@/components/projects/calendar/span-bars";
import { calendarHref, fetchRange, filterKinds, mapCompanyRows, mapMyRows, mapSiteActivities, parseCalendarParams, visibleRange } from "@/components/projects/calendar/helpers";
import { COMPANY_NOT_SHOWN, getProjectsContext } from "@/lib/projects/context";
import { loadDirectory } from "@/lib/projects/data";
import { todayIso } from "@/lib/projects/format";
import type { SiteActivityRead } from "@/lib/projects/phase2/model";
import { createClient } from "@/lib/supabase/server";
import { RememberList } from "@/components/workspace/list-memory";
import { logServerError } from "@/lib/log";

export const metadata = { title: "Project calendar" };

const MY_KINDS = [
  { id: "task", label: "Task deadlines" }, { id: "review", label: "Review requests" }, { id: "milestone", label: "Milestones" }, { id: "booking", label: "Site bookings" },
  // Opt-in: every dated site activity of the companies you hold a Projects grant for, with the same words the Site schedule uses.
  { id: "site_activity", label: "Site activities" },
];

/** A failed read is logged with its detail and said in plain words; the database's own message is never shown. */
function failRead(what: "my calendar" | "company calendar" | "site activities", cause: unknown): string {
  logServerError({ route: "/projects/calendar", operation: `load ${what}` }, cause);
  return what === "site activities" ? "Site activities could not be loaded. Reload to try again." : "The calendar could not be loaded. Reload to try again.";
}

export default async function ProjectsCalendarPage({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  const sp = await searchParams;
  const ctx = await getProjectsContext();
  if (!ctx) return null;
  const today = todayIso();
  const hasGrants = ctx.grants.length > 0;
  const directory = await loadDirectory();
  // Companies this person can look at: those they hold a Projects grant for, plus those of projects they are only linked to as Sales.
  const companyIds = [...new Set([...ctx.grants.map((g) => g.companyId), ...directory.map((d) => d.company_id)])];
  const scopeRaw = Array.isArray(sp.scope) ? sp.scope[0] : sp.scope;
  const scope: "mine" | "company" = hasGrants && scopeRaw !== "company" ? "mine" : "company";
  const params = parseCalendarParams(sp, today, scope === "mine" ? MY_KINDS.map((k) => k.id) : undefined, "week");
  const companyRaw = Array.isArray(sp.company) ? sp.company[0] : sp.company;
  const companyId = companyIds.includes(companyRaw ?? "") ? (companyRaw as string) : companyIds[0];
  const keep: Record<string, string> = { scope, ...(scope === "company" && companyId ? { company: companyId } : {}) };

  const range = fetchRange(params.view, params.date);
  const supabase = await createClient();
  let error: string | null = null;
  let entries = [] as ReturnType<typeof mapMyRows>;
  if (scope === "mine") {
    const { data, error: e } = await supabase.rpc("proj_my_calendar", { p_from: range.from, p_to: range.to, p_view_tz: params.tz });
    if (e) error = failRead("my calendar", e);
    entries = filterKinds(mapMyRows(data ?? []), params.kinds);
    // Site activities are read only when asked for (the filter), once per company, never for everything by default.
    if (params.kinds.includes("site_activity")) {
      const reads = await Promise.all(ctx.grants.map((g) => g.companyId).filter((c, i, a) => a.indexOf(c) === i).map((cid) => supabase.rpc("proj_site_activities_read", { p_company_id: cid, p_limit: 300 })));
      const acts: SiteActivityRead[] = [];
      for (const r of reads) {
        if (r.error) { const said = failRead("site activities", r.error); if (!error) error = said; continue; }
        if (Array.isArray(r.data)) acts.push(...(r.data as unknown as SiteActivityRead[]));
      }
      entries = [...entries, ...mapSiteActivities(acts, range.from, range.to)];
    }
  } else if (companyId) {
    const { data, error: e } = await supabase.rpc("proj_company_calendar", { p_company_id: companyId, p_from: range.from, p_to: range.to });
    if (e) error = failRead("company calendar", e);
    entries = mapCompanyRows(data ?? []);
  }
  const visible = visibleRange(params.view, params.date);
  const tabClass = "os-switch relative";
  const base = { view: params.view, date: params.date, tz: params.tz === "Asia/Dubai" ? null : params.tz };

  return (
    <FilterScope>
    <div className="space-y-5">
      <RememberList section="calendar" />
      <PageTitle title="Calendar" hint={<>
        <p><strong>My calendar:</strong> deadlines, reviews, milestones and site bookings that are yours. Tick Site activities to add the dated setup, show and dismantling activities of your companies; each opens its row in the Site schedule. On a phone, Agenda lists the days one under the other.</p>
        <p className="mt-1.5"><strong>Company calendar:</strong> the company&apos;s project dates at summary level only: reference, name, status and the start and end dates. Milestones, tasks and bookings are not shown there.{hasGrants ? "" : " People who are only linked to a project as Sales see just their own projects."}</p>
      </>} />
      <nav aria-label="Calendar scope" className="os-switches os-tabs max-w-full overflow-x-auto">
        {hasGrants ? <Link href={calendarHref("/projects/calendar", { ...base, scope: "mine", kind: params.kinds })} aria-current={scope === "mine" ? "page" : undefined} data-active={scope === "mine" ? "true" : undefined} className={tabClass}>My calendar<LinkPending /></Link> : null}
        <Link href={calendarHref("/projects/calendar", { ...base, scope: "company", company: companyId })} aria-current={scope === "company" ? "page" : undefined} data-active={scope === "company" ? "true" : undefined} className={tabClass}>Company calendar<LinkPending /></Link>
      </nav>
      {scope === "company" && companyIds.length > 1 ? (
        <FilterForm values={{ company: companyId ?? "" }} action="/projects/calendar" className="flex flex-wrap items-end gap-2">
          <input type="hidden" name="scope" value="company" />
          <input type="hidden" name="view" value={params.view} />
          <input type="hidden" name="date" value={params.date} />
          <label className="space-y-1 text-sm"><span className="block font-medium">Company</span>
            <Select name="company" defaultValue={companyId} className="w-64">{companyIds.map((id) => <option key={id} value={id}>{ctx.companyName(id) === COMPANY_NOT_SHOWN ? "Company" : ctx.companyName(id)}</option>)}</Select>
          </label>
          <Button type="submit" variant="outline" size="sm">Show</Button>
        </FilterForm>
      ) : null}
      {error ? <Alert variant="destructive" role="alert">{error}</Alert> : null}
      {!companyId && scope === "company" ? (
        <Alert role="status">There is no company to show.</Alert>
      ) : (
        <>
          <CalendarShell
            basePath="/projects/calendar" params={params} keep={keep} today={today} entries={entries} showProject timeZoneSelect={scope === "mine"}
            kindOptions={scope === "mine" ? MY_KINDS : undefined}
            emptyText={scope === "mine" ? "You have no deadlines, reviews, milestones or site bookings in this period. Tick Site activities to add the dated site activities of your companies." : "No project in your view starts or runs in this period."}
          />
          {scope === "company" && entries.length > 0 ? (
            <FilterResults of={companyId ?? ""}><Panel title="Project spans" hint="A drawing of the same dates, for a quick overall picture. The agenda above has the dates in words.">
              <SpanBars entries={entries.filter((e) => (e.endDate ?? e.onDate ?? "") >= visible.from && (e.onDate ?? "") <= visible.to)} label="Project spans in the visible period" />
            </Panel></FilterResults>
          ) : null}
        </>
      )}
    </div>
    </FilterScope>
  );
}
