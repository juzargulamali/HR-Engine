import Link from "next/link";
import { notFound } from "next/navigation";
import { ArrowLeft } from "lucide-react";
import { allowedStatusMoves, canReopenProject, isFinishedProject, projectStatusLabel } from "@enginious-hr/domain";
import { Alert } from "@/components/ui/alert";
import { PriorityBadge, ProjectStatusBadge } from "@/components/projects/badges";
import { ManageMenu } from "@/components/projects/manage-menu";
import { ProjectHeader } from "@/components/projects/project-header";
import { ProjectTabs } from "@/components/projects/project-tabs";
import { getProjectsContext } from "@/lib/projects/context";
import { loadProjectBudgetAccess } from "@/lib/budget/data";
import { loadProjectView } from "@/lib/projects/data";
import { loadProjectChat, loadProjectUnread } from "@/lib/chat/data";
import { holdsOperationsRight } from "@/lib/chat/model";
import { ProjectChatButton } from "@/components/chat/project-chat-button";
import { dateRangeText, dateText } from "@/lib/projects/format";
import { handoverHref } from "@/lib/projects/handover-list";
import { manageItems, projectTabs } from "@/lib/projects/workspace-nav";
import { createClient } from "@/lib/supabase/server";
import { BackLink } from "@/components/workspace/list-memory";
import { BackToCalendar } from "@/components/projects/calendar/back-to-calendar";
import { LoadError } from "@/components/workspace/states";

/**
 * One project. Members and founders get a quiet header (title, status, Project Manager, the dates that matter, Team and Feedback & changes), five sections (Tracker, Work, Timeline, Equipment, Files), a sixth (Budget) for the people who may open it, a Chat button that opens the
 * project's group in the app-wide Chat panel (enrolled members only), and one "Manage project" menu for the rest; a person who can only see the summary (a Projects-access holder who is not a member, or a linked Sales person) gets
 * the summary page and neither: the details, discussion, plans and files are not theirs.
 */
export default async function ProjectLayout({ children, params }: { children: React.ReactNode; params: Promise<{ id: string }> }) {
  const { id } = await params;
  const ctx = await getProjectsContext();
  if (!ctx) return null;
  // A failed read is "could not load", never "not found" (that is only for a project that is absent or not visible).
  let view: Awaited<ReturnType<typeof loadProjectView>>;
  try {
    view = await loadProjectView(ctx, id);
  } catch (e) {
    console.error("[projects] project could not be loaded", e);
    return (
      <div className="space-y-4">
        <BackLink section="projects" fallback="/projects">All projects</BackLink>
        <LoadError what="this project" retryHref={`/projects/${id}`} />
      </div>
    );
  }
  if (!view) notFound();
  const { project, details } = view;

  // The project's conversation is its group in Chat. Only an enrolled member gets it (the database decides). On a database without project groups yet the old Discussion tab stays.
  // The database is asked only for someone it could let in (on the project's team, or Operations Manager of its company): for anyone else it would only refuse.
  const chat = view.level === "details" ? await loadProjectChat(id, view.standing.isMember || holdsOperationsRight(ctx.grants, project.company_id)) : { state: "not_member" as const };
  let discussion: { unread: string | null } | null = null;
  if (chat.state === "not_installed") {
    const supabase = await createClient();
    const { data, error } = await supabase.rpc("proj_unread_counts");
    const row = (data ?? []).find((r) => r.project_id === id);
    // A failed read is "?", never "no unread".
    discussion = { unread: error ? "?" : row && row.unread > 0 ? (row.unread > 99 ? "99+" : String(row.unread)) : null };
  }
  const chatUnreadRead = chat.state === "ready" ? await loadProjectUnread() : undefined;
  const chatUnread = chatUnreadRead?.get(id) ?? 0;
  const chatUnreadUnknown = chat.state === "ready" && chatUnreadRead === null;     // the read failed: the button says so rather than look like zero
  // The Budget tab: only where the module's own access rules let this person in (the Project Manager, or Finance / view access in the owning company).
  const budgetAccess = view.level === "details" ? await loadProjectBudgetAccess(id) : { can_open: false };
  // The accepted brief stays reachable from the project it created (one small read; row-level security decides whether this person may open it, and a failed or empty read just hides the link).
  let briefId: string | null = null;
  if (view.level === "details" && project.kind === "client") {
    try {
      const { data: hb } = await (await createClient()).from("proj_handovers").select("id").eq("project_id", id).eq("status", "accepted").limit(1);
      briefId = hb?.[0]?.id ?? null;
    } catch { briefId = null; }
  }
  const base = `/projects/${id}`;
  const live = !isFinishedProject(project.status);
  const moves = view.canManage ? allowedStatusMoves(project.kind, project.status) : [];
  const items = manageItems({ base, manager: view.canManage, live, canReopen: canReopenProject(ctx.grants, project.company_id) && !live, hasStatusMoves: moves.length > 0 });
  const editable =
    view.canManage && live && details
      ? {
          id, version: project.version, kind: project.kind, name: project.name, priority: project.priority, isOngoing: project.is_ongoing, startDate: project.start_date,
          endDate: project.end_date, clientName: details.client_name, location: details.location, siteTimezone: details.site_timezone, installStart: details.install_start,
          eventStart: details.event_start, eventEnd: details.event_end, scope: details.scope, exclusions: details.exclusions,
        }
      : null;
  const team = view.level === "details" ? [...new Set([project.pm_user_id, ...view.people.map((p) => p.user_id)].filter((x): x is string => !!x))].map((u) => view.nameOf(u)).filter((n) => n && n !== "—") : [];

  return (
    // The bottom padding keeps the last control clear of the floating Chat button (and, on a phone, of the bottom navigation) when the page is scrolled to its end.
    <div className="space-y-3 pb-24" data-os-wide>
      <ProjectHeader
        tabs={view.level === "summary" ? null : <ProjectTabs tabs={projectTabs(base, discussion, budgetAccess.can_open)} base={base} />}
        back={<>
          <BackLink section="projects" fallback="/projects" className="min-h-8 text-os-ui max-sm:min-h-10 max-sm:min-w-10 max-sm:justify-center" iconOnlyOnPhone>All projects</BackLink>
          {/* Shown only on a record opened from a calendar entry: returns to that calendar with its date, view and filters. */}
          <BackToCalendar projectId={id} />
        </>}
        reference={project.reference}
        title={project.name}
        company={view.companyName}
        teamNames={team}
        teamHref={view.level === "details" ? `${base}/people` : undefined}
        feedbackHref={view.level === "details" ? `${base}/changes` : undefined}
        meta={
          <>
            <ProjectStatusBadge status={project.status} />
            <PriorityBadge priority={project.priority} />
            <span data-testid="project-kind">{project.kind === "client" ? "Client project" : project.is_ongoing ? "Internal, ongoing" : "Internal"}</span>
            <span>Project Manager: <span className="font-medium text-foreground">{view.pmName}</span></span>
            {details?.install_start ? <span>Installation: <span className="font-medium text-foreground">{dateText(details.install_start)}</span></span> : null}
            {details?.event_start ? <span>Event: <span className="font-medium text-foreground">{dateRangeText(details.event_start, details.event_end)}</span></span> : null}
            {briefId ? <Link href={handoverHref(briefId)} className="font-medium text-foreground underline underline-offset-4" data-testid="project-accepted-brief">Accepted brief</Link> : null}
          </>
        }
      >
        {chat.state === "ready" ? <ProjectChatButton groupId={chat.groupId} unread={chatUnread} unreadUnknown={chatUnreadUnknown} compact className="min-h-9 border-transparent px-2 text-muted-foreground hover:text-foreground max-sm:min-w-10 max-sm:justify-center max-sm:px-2.5" /> : null}
        {view.level === "details" ? <Link href={`/reimbursements?project=${id}#add`} className="inline-flex min-h-9 items-center px-2 text-sm text-muted-foreground hover:text-foreground max-sm:hidden">Add expense</Link> : null}
        {view.level === "details" ? (
          <ManageMenu projectId={id} projectName={project.name} items={items} editable={editable} moves={moves} currentStatusLabel={projectStatusLabel(project.status)} />
        ) : null}
      </ProjectHeader>
      {/* On a phone the header's controls sit behind "Details"; adding an expense stays one tap away. */}
      {view.level === "details" ? <Link href={`/reimbursements?project=${id}#add`} className="inline-flex min-h-[40px] items-center text-sm font-medium text-accent underline sm:hidden">Add expense for this job</Link> : null}
      {view.level === "summary" ? (
        <Alert role="status">
          Summary only. Details, tasks, chat and files are for the people working on this project; the Project Manager can add you if you should take part.
        </Alert>
      ) : (
        <>
          {chat.state === "not_member" && view.level === "details" ? <p className="text-os-ui text-muted-foreground" data-testid="project-chat-no-access">Project chat is open to the people on this project and to the company&apos;s Operations Managers. You can open this project but are not on its team, so its chat is not shown to you.</p> : null}
          {chat.state === "error" ? <Alert variant="warning" role="status">Could not check this project&apos;s chat, so its Chat button is missing here. The Chat button at the corner of the page still lists your groups. Reload to try again.</Alert> : null}
          {"loadFailed" in budgetAccess && budgetAccess.loadFailed ? <Alert variant="warning" role="status">Could not check budget access, so the Budget tab may be missing. Reload to try again.</Alert> : null}
        </>
      )}
      {children}
    </div>
  );
}
