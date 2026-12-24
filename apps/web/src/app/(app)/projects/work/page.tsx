import { InfoHint } from "@/components/ui/info-hint";
import Link from "next/link";
import { loadProjectUnread } from "@/lib/chat/data";
import { ClipboardCheck, FileWarning, ListChecks, ShieldAlert, Hourglass } from "lucide-react";
import { cn } from "@/lib/utils";
import { Alert } from "@/components/ui/alert";
import { buttonVariants } from "@/components/ui/button";
import { EmptyState } from "@/components/ui/empty-state";
import { OsHero } from "@/components/os/hero";
import { OsStatCard } from "@/components/os/stat-card";
import { MyProjects, type MyProjectItem } from "@/components/projects/my-projects";
import { MyWorkOutputs } from "@/components/projects/my-work-outputs";
import { Muted, PageHeader, Panel } from "@/components/projects/parts";
import { loadSalesInputsAwaitingReview } from "@/lib/projects/handover-inputs-data";
import { TaskBoard } from "@/components/projects/tasks/task-board";
import { TaskPanel } from "@/components/projects/tasks/task-panel";
import { TaskTable } from "@/components/projects/tasks/task-table";
import { DEFAULT_TASK_COLUMNS, parseTaskSort, sortTaskRows, TASK_COLUMNS, TASK_COLUMN_IDS } from "@/components/projects/tasks/task-logic";
import { ColumnsMenu } from "@/components/workspace/columns-menu";
import { ListToolbar } from "@/components/workspace/list-toolbar";
import { LoadError } from "@/components/workspace/states";
import { firstParam, paramsToRecord, parseColumns, parseRecordId, parseView, withParams } from "@/components/workspace/url-state";
import { ViewSwitch } from "@/components/workspace/view-switch";
import { getProjectsContext } from "@/lib/projects/context";
import { loadDirectoryResult } from "@/lib/projects/data";
import { canSeeProjectDetails, milestoneProjectIds, nextMilestones } from "@/lib/projects/directory";
import { describeNotification } from "@/lib/projects/notification-text";
import { loadProjectsAttention, DEPENDENCY_LOOKUP_LIMIT, loadWorkRows, type WorkRows } from "@/lib/projects/my-work";
import { outputLinkLines } from "@/lib/projects/my-work-outputs";
import { loadOperationsDay } from "@/lib/my-day/operations-day";
import { opsReviewCandidates } from "@/lib/my-day/operations";
import { MY_WORK_LABELS, MY_WORK_SHOWS, narrowMyWork, parseMyWorkShow, selectMyWorkRows, type MyWorkShow } from "@/lib/projects/work-logic";
import { createClient } from "@/lib/supabase/server";
import { formatDateTime } from "@/components/sales/format";
import { RememberList } from "@/components/workspace/list-memory";
import { MarkAllRead } from "./mark-read-button";
import { Fm2MyWorkFiles } from "@/components/fm2/my-work-files";

export const metadata = { title: "My Work" };

type SearchParams = Record<string, string | string[] | undefined>;
const BASE = "/projects/work";

const EMPTY: Record<MyWorkShow, { title: string; description: string }> = {
  mine: { title: "No open tasks", description: "You can add your own task inside a project you are part of." },
  next: { title: "Nothing to do next", description: "Open tasks of yours that nothing is holding up, and tasks sent back for changes." },
  changes: { title: "No changes were requested", description: "A reviewer asked for changes to an output of yours: the task shows here until you upload a new version." },
  team: { title: "No open tasks in your team", description: "Open tasks of the projects you manage and the project teams you lead." },
  overdue: { title: "Nothing is overdue", description: "Open tasks of yours whose due date has passed." },
  blockers: { title: "No blocker is waiting on you", description: "Blocked tasks that name you, and blocked tasks with nobody named on a project you manage." },
  waiting: { title: "Nothing of yours is waiting for review", description: "Tasks you sent for review stay here until a reviewer accepts them or sends them back. There is nothing for you to do meanwhile." },
  review: { title: "Nothing is waiting for your review", description: "You never review your own work." },
};

/**
 * One place for tasks. A table by default (Board is the other view of the same tasks), filtered to My tasks, My team (only for people who
 * lead something), Overdue or Waiting for review. A task opens in a panel beside the list without losing the list; status, due date and
 * assignee are edited in place only where the person may. Handovers waiting for them are in the same place, and project notices stay below.
 */
export default async function MyWorkPage({ searchParams }: { searchParams: Promise<SearchParams> }) {
  const sp = await searchParams;
  const ctx = await getProjectsContext();
  if (!ctx) return null;
  if (ctx.grants.length === 0) {
    return (
      <div className="space-y-4">
        <PageHeader title="My Work" />
        <Alert role="status">My Work lists the tasks assigned to you in projects you are part of. Your access here is to your own Sales projects, which have no tasks for you. <Link href="/projects" className="underline underline-offset-2">Open Projects</Link>.</Alert>
      </div>
    );
  }

  let work: WorkRows;
  try {
    work = await loadWorkRows(ctx);
  } catch (e) {
    console.error("[projects] my work load failed", e);
    return (
      <div className="space-y-4">
        <PageHeader title="My Work" />
        <LoadError what="your tasks" retryHref={BASE} />
      </div>
    );
  }
  const [attention, opsDay, salesReview] = await Promise.all([
    loadProjectsAttention(ctx).catch((e) => { console.error("[projects] handover count failed", e); return null; }),
    // Operations reviews waiting for this person (a version the Project Manager submitted): only for people who are an Operations Manager; the same read as My Day, the link opens that exact version.
    loadOperationsDay().catch((e) => { console.error("[projects] operations reviews failed", e); return "error" as const; }),
    loadSalesInputsAwaitingReview(),
  ]);
  const opsReviews = opsDay && opsDay !== "error" ? opsReviewCandidates(opsDay, ctx.userId, new Date()) : [];

  const current = paramsToRecord(sp);
  const show = parseMyWorkShow(firstParam(sp, "show"), work.canSeeTeam);
  const mode = parseView(firstParam(sp, "view"));
  const sort = parseTaskSort(firstParam(sp, "sort"));
  const columns = parseColumns(firstParam(sp, "cols"), TASK_COLUMN_IDS, DEFAULT_TASK_COLUMNS);
  const q = firstParam(sp, "q").trim().slice(0, 100);
  const base = selectMyWorkRows({ mine: work.mine, team: work.team, reviews: work.reviews, blockers: work.blockers, waiting: work.waiting, changes: work.changes }, show, work.today);
  const projects = [...new Map(base.map((r) => [r.projectId, `${r.projectName}`])).entries()].sort((a, b) => a[1].localeCompare(b[1]));
  const projectId = projects.some(([id]) => id === firstParam(sp, "project")) ? firstParam(sp, "project") : "";
  const rows = sortTaskRows(narrowMyWork(base, q, projectId), sort);
  const showProject = true; // My Work is the one place that spans projects: the project is always shown
  const filtered = q !== "" || projectId !== "";
  const taskParam = parseRecordId(firstParam(sp, "task"));

  const supabase = await createClient();
  const { data: notices, error: noticeError } = await supabase.rpc("proj_my_notifications", { p_limit: 40 });
  const notifications = notices ?? [];
  const unread = notifications.filter((n) => !n.read_at).length;

  // The projects this person is a member of, with the next milestone (members only) and unread discussion, for one-click access.
  const myProjects: MyProjectItem[] = await (async () => {
    const { rows: directory } = await loadDirectoryResult();
    const mine = directory.filter((d) => d.is_member && d.status !== "completed" && d.status !== "archived");
    if (mine.length === 0) return [];
    const ids = milestoneProjectIds(mine, ctx.grants);
    const [{ data: ms }, unreadMap] = await Promise.all([
      ids.length > 0 ? supabase.from("proj_milestones").select("project_id, title, due_date, status").in("project_id", ids).in("status", ["planned", "in_progress", "ready_for_acceptance"]).not("due_date", "is", null) : Promise.resolve({ data: [] as { project_id: string; title: string; due_date: string | null; status: string }[] }),
      loadProjectUnread(),
    ]);
    const next = nextMilestones(ms ?? []);
    const unreadBy = unreadMap ?? new Map<string, number>();
    return mine.map((p) => ({ id: p.id, name: p.name, reference: p.reference, nextMilestone: canSeeProjectDetails(p, ctx.grants) ? (next.get(p.id) ?? null) : null, unread: unreadBy.get(p.id) ?? 0 }));
  })();

  const counts: Record<MyWorkShow, number> = {
    mine: work.mine.length,
    team: work.team.length,
    overdue: selectMyWorkRows({ mine: work.mine, team: [], reviews: [] }, "overdue", work.today).length,
    next: selectMyWorkRows({ mine: work.mine, team: [], reviews: [], changes: work.changes }, "next", work.today).length,
    changes: work.changes.length,
    review: work.reviews.length + opsReviews.length,
    blockers: work.blockers.length,
    waiting: work.waiting.length,
  };
  // The versions behind the output views: each line opens the task in the panel with that exact version in view, keeping the filter, the search and the project in the address.
  const versionHref = (taskId: string, versionId: string) => withParams(BASE, current, { task: taskId, version: versionId });
  const outputLines = show === "waiting" || show === "review" || show === "changes" ? outputLinkLines(show, rows, work.outputs, versionHref) : [];
  const opsLines = show === "review" && !filtered ? opsReviews.map((c) => ({ taskId: c.key, versionId: c.key, title: c.title, context: c.context ?? "", text: c.what, href: c.href })) : [];
  const showOptions = MY_WORK_SHOWS.filter((s) => s !== "team" || work.canSeeTeam).map((s) => ({ value: s === "mine" ? "" : s, label: `${MY_WORK_LABELS[s]} (${counts[s]})` }));

  return (
    <div className="space-y-5">
      <RememberList section="my-work" />
      <OsHero title="My Work" eyebrow="Projects" />

      {/* Different things, never mixed: what to do next, what came back with changes, what is waiting on a reviewer, and the reviews I owe. Each card's number is the number of rows its list shows. */}
      <ul className="grid grid-cols-2 gap-3 lg:grid-cols-4" aria-label="What needs you">
        <li><OsStatCard href={withParams(BASE, current, { show: "next" }, ["task", "version"])} label={MY_WORK_LABELS.next} value={counts.next} icon={ListChecks} edge="cyan" active={show === "next"} testId="mywork-filter-do-next" /></li>
        <li><OsStatCard href={withParams(BASE, current, { show: "changes" }, ["task", "version"])} label={MY_WORK_LABELS.changes} value={counts.changes} icon={FileWarning} edge="amber" active={show === "changes"} testId="mywork-filter-changes" /></li>
        <li><OsStatCard href={withParams(BASE, current, { show: "waiting" }, ["task", "version"])} label={MY_WORK_LABELS.waiting} value={counts.waiting} icon={Hourglass} edge="blue" active={show === "waiting"} testId="mywork-filter-waiting" /></li>
        <li><OsStatCard href={withParams(BASE, current, { show: "review" }, ["task", "version"])} label={MY_WORK_LABELS.review} value={counts.review} icon={ShieldAlert} edge="blue" active={show === "review"} testId="mywork-filter-review" /></li>
      </ul>
      <div className="empty:hidden"><Fm2MyWorkFiles /></div>
      <nav aria-label="More views" className="flex flex-wrap items-center gap-2 text-sm">
        {([["mine", "All my open tasks"], ["blockers", "Blockers I can help clear"], ["overdue", "Overdue"], ...(work.canSeeTeam ? [["team", "My team's open tasks"] as const] : [])] as const).map(([key, label]) => (
          <Link key={key} href={withParams(BASE, current, { show: key === "mine" ? null : show === key ? null : key }, ["task", "version"])} scroll={false} aria-current={show === key ? "true" : undefined} data-testid={`mywork-view-${key}`}
            className={cn("inline-flex min-h-9 items-center gap-1.5 rounded-full border px-3 font-medium", show === key ? "border-primary bg-primary/10 text-foreground" : "border-border text-muted-foreground hover:text-foreground")}>
            {label}<span className="tabular-nums text-foreground">{counts[key]}</span>
          </Link>
        ))}
        <InfoHint label="My Work">
          <p>Do next: your open tasks that nothing is holding up. Changes requested: a reviewer sent an output back to you. Waiting for review: you sent it and someone else decides.</p>
          <p className="mt-1.5">Having several tasks on one day is normal and is never flagged.</p>
        </InfoHint>
      </nav>
      {work.outputsFailed ? <Alert variant="warning" role="status" data-testid="mywork-outputs-failed">The output versions could not be loaded just now, so Changes requested and the links to a version may be incomplete. Your tasks below are unaffected; reload to try again.</Alert> : null}

      {work.dependenciesFailed ? <Alert variant="warning" role="status" data-testid="mywork-deps-failed">Task dependencies could not be loaded just now, so the Waiting on notes are not shown on any task. Your tasks below are unaffected; reload to try again.</Alert> : null}
      {work.dependenciesPartial && !work.dependenciesFailed ? <Alert variant="warning" role="status" data-testid="mywork-deps-partial">You have a very large number of open tasks, so the Waiting on notes are only shown for the first {DEPENDENCY_LOOKUP_LIMIT}.</Alert> : null}

      {salesReview.kind === "failed" ? <LoadError what="Sales files waiting for your review" retryHref={BASE} /> : null}
      {salesReview.kind === "ok" && salesReview.rows.length > 0 ? (
        <Alert role="status" data-testid="mywork-sales-review" className="flex flex-wrap items-center justify-between gap-2">
          <span><strong>{salesReview.rows.reduce((n, r) => n + r.awaiting, 0)} later Sales file{salesReview.rows.reduce((n, r) => n + r.awaiting, 0) === 1 ? "" : "s"} waiting for your review</strong> in {salesReview.rows.map((r) => r.projectName).join(", ")}.</span>
          <Link href={`/projects/${salesReview.rows[0]!.projectId}/documents`} className={buttonVariants({ variant: "outline", size: "sm" })}>Review</Link>
        </Alert>
      ) : null}
      {!attention ? <LoadError what="your waiting handovers" retryHref={BASE} /> : null}
      {attention && attention.handoversWaiting > 0 ? (
        <Alert role="status" className="flex flex-wrap items-center justify-between gap-2">
          <span><strong>{attention.handoversWaiting} handover{attention.handoversWaiting === 1 ? "" : "s"} waiting on you.</strong> A Sales handover needs a Project Manager or your acceptance.</span>
          <Link href="/projects/handovers" className={buttonVariants({ variant: "outline", size: "sm" })}>Open handovers</Link>
        </Alert>
      ) : null}

      <MyProjects items={myProjects} />
      {myProjects.length > 0 && (await loadProjectUnread()) === null ? <Alert variant="warning" role="status">Unread chat counts could not be loaded just now, so no project above shows one. The Chat button still lists your groups.</Alert> : null}

      <div className="space-y-3">
        <ListToolbar
          search={{ value: q, placeholder: "Search tasks or projects" }}
          filters={[
            { name: "show", label: "Show", value: show === "mine" ? "" : show, options: showOptions },
            ...(projects.length > 1 ? [{ name: "project", label: "Project", value: projectId, options: [{ value: "", label: "All projects" }, ...projects.map(([id, name]) => ({ value: id, label: name }))] }] : []),
          ]}
          clearHref={filtered ? withParams(BASE, current, {}, ["q", "project"]) : undefined}
        >
          {mode === "table" ? <ColumnsMenu columns={TASK_COLUMNS.map((c) => ({ id: c.id, label: c.label }))} selected={columns} defaults={DEFAULT_TASK_COLUMNS} /> : null}
          <ViewSwitch current={mode} tableHref={withParams(BASE, current, { view: null })} boardHref={withParams(BASE, current, { view: "board" })} />
        </ListToolbar>

        <MyWorkOutputs title={show === "changes" ? "Outputs sent back to you" : show === "review" ? "Outputs waiting for your review" : "Outputs waiting for review"} lines={outputLines} />
        <MyWorkOutputs title="Operations reviews waiting for you" lines={opsLines} testId="mywork-ops-reviews" />
        {rows.length === 0 && opsLines.length > 0 ? null : rows.length === 0 ? (
          <EmptyState
            icon={ClipboardCheck}
            title={filtered ? "No task matches" : EMPTY[show].title}
            description={filtered ? "Clear the search or the project filter." : EMPTY[show].description}
            action={filtered ? <Link href={withParams(BASE, current, {}, ["q", "project"])} scroll={false} className={buttonVariants({ variant: "outline", size: "sm" })}>Clear</Link> : <Link href="/projects" className={buttonVariants({ variant: "outline", size: "sm" })}>Open Projects</Link>}
          />
        ) : mode === "board" ? (
          <TaskBoard rows={rows} basePath={BASE} current={current} showProject={showProject} />
        ) : (
          <TaskTable rows={rows} columns={columns} sort={sort} basePath={BASE} current={current} showProject={showProject} caption={MY_WORK_LABELS[show]} />
        )}
        {work.team.length >= 1000 && show === "team" ? <Muted>Showing the first 1,000 open tasks of your teams. Narrow the list with the search or the project filter.</Muted> : null}
      </div>

      <Panel title="Project notices" hint={<><p>Assignments, review requests, mentions and changes that need your attention. No message text is ever copied into a notice.</p><p className="mt-1.5">You are told when you are added to a project, assigned a task, asked to review, mentioned, or when a deadline you depend on moves.</p></>} actions={<MarkAllRead unread={unread} />}>
        {noticeError ? (
          <LoadError what="your notices" retryHref={BASE} />
        ) : notifications.length === 0 ? (
          <Muted>No notices yet.</Muted>
        ) : (
          <ul className="divide-y divide-border">
            {notifications.map((n) => {
              const v = describeNotification(n.type, n.payload);
              return (
                <li key={n.id} className="flex flex-wrap items-start justify-between gap-x-4 gap-y-1 py-2.5 text-sm">
                  <div className="min-w-0">
                    {v.href ? <Link href={v.href} className="break-words underline-offset-2 hover:underline">{v.text}</Link> : <span className="break-words">{v.text}</span>}
                    {!n.read_at ? <span className="ml-2 rounded-full bg-accent px-1.5 text-os-ui font-semibold text-accent-foreground">New</span> : null}
                  </div>
                  <span className="whitespace-nowrap text-muted-foreground">{formatDateTime(n.created_at)}</span>
                </li>
              );
            })}
          </ul>
        )}
      </Panel>

      {taskParam ? <TaskPanel rawTaskId={taskParam} basePath={BASE} current={current} backFrom="my-work" /> : null}
    </div>
  );
}
