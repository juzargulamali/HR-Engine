import "server-only";
import { cache } from "react";
import { loadProjectUnread } from "@/lib/chat/data";
import { canDecideScope, hasProjCapability, isOpenTask, isProjFounder } from "@enginious-hr/domain";
import { createClient } from "@/lib/supabase/server";
import type { ProjectsContext } from "./context";
import { dateText, todayIso } from "./format";
import { groupTasksByDue, handoverWaitsOnMe, isWaitingOnMyReview, waitingOnByTask, type DependencyEdge, type ReviewContext } from "./work-logic";
import type { ProjHandoverRow, ProjProjectPersonRow, ProjScopeDecisionWaitingRow, ProjTaskRow } from "@/types/projects";
import type { ProjectStanding } from "@enginious-hr/domain";
import { buildTaskRow, type ProjectLookup, type TaskRowData } from "@/components/projects/tasks/task-logic";

export interface WorkTask extends ProjTaskRow {
  projectReference: string;
  projectName: string;
  projectStatus: string;
}

export interface MyWork {
  open: WorkTask[];
  reviews: WorkTask[];
  today: string;
}

const OPEN = ["todo", "in_progress", "ready_for_review"];
const ok = (...results: { error?: { message: string } | null }[]) => {
  for (const r of results) if (r.error) throw new Error(`Work could not be loaded: ${r.error.message}`);
};

/**
 * My open tasks (assignee or collaborator) and the tasks waiting on my review, each with its project's reference and name. Everything
 * is read through the person's own session, so RLS decides what is visible (a project they can no longer see is simply absent).
 * A failed read throws (never "nothing"): the caller shows "could not load".
 */
export const loadMyWork = cache(async (ctx: ProjectsContext): Promise<MyWork> => {
  const today = todayIso();
  if (ctx.grants.length === 0) return { open: [], reviews: [], today };
  const supabase = await createClient();
  const [{ data: collab, error: collabError }, { data: teams, error: teamsError }, { data: acting, error: actingError }] = await Promise.all([
    supabase.from("proj_task_collaborators").select("task_id").eq("user_id", ctx.userId),
    supabase.from("proj_teams").select("id, project_id").eq("head_user_id", ctx.userId).is("removed_at", null),
    supabase.from("proj_project_members").select("project_id, acting_until").eq("user_id", ctx.userId).eq("role", "acting_pm").is("removed_at", null),
  ]);
  ok({ error: collabError }, { error: teamsError }, { error: actingError });
  const collabIds = (collab ?? []).map((c) => c.task_id);
  const [mine, collabTasks, reviewCandidates] = await Promise.all([
    supabase.from("proj_tasks").select("*").eq("assignee_id", ctx.userId).in("status", OPEN),
    collabIds.length > 0 ? supabase.from("proj_tasks").select("*").in("id", collabIds).in("status", OPEN) : Promise.resolve({ data: [] as ProjTaskRow[], error: null }),
    supabase.from("proj_tasks").select("*").eq("status", "ready_for_review").neq("assignee_id", ctx.userId),
  ]);
  ok(mine, collabTasks, reviewCandidates);
  const byId = new Map<string, ProjTaskRow>();
  for (const t of [...(mine.data ?? []), ...(collabTasks.data ?? [])]) byId.set(t.id, t);
  const open = [...byId.values()];
  const candidates = reviewCandidates.data ?? [];

  const projectIds = [...new Set([...open.map((t) => t.project_id), ...candidates.map((t) => t.project_id)])];
  const { data: projects, error: projectsError } = projectIds.length > 0 ? await supabase.from("proj_projects").select("id, reference, name, status, company_id, pm_user_id").in("id", projectIds) : { data: [], error: null };
  ok({ error: projectsError });
  const projectBy = new Map((projects ?? []).map((p) => [p.id, p]));
  const headBy = new Map<string, string[]>();
  for (const t of teams ?? []) headBy.set(t.project_id, [...(headBy.get(t.project_id) ?? []), t.id]);
  const actingSet = new Set((acting ?? []).filter((a) => a.acting_until && a.acting_until >= today).map((a) => a.project_id));

  const decorate = (t: ProjTaskRow): WorkTask | null => {
    const p = projectBy.get(t.project_id);
    return p ? { ...t, projectReference: p.reference, projectName: p.name, projectStatus: p.status } : null;
  };
  const reviews = candidates
    .filter((t) => {
      const p = projectBy.get(t.project_id);
      if (!p) return false;
      const rc: ReviewContext = { userId: ctx.userId, isFounder: isProjFounder(ctx.grants, p.company_id), isPm: p.pm_user_id === ctx.userId, isActingPm: actingSet.has(p.id), headOfTeamIds: headBy.get(p.id) ?? [] };
      return isWaitingOnMyReview(t, rc);
    })
    .map(decorate)
    .filter((t): t is WorkTask => t !== null);
  return { open: open.map(decorate).filter((t): t is WorkTask => t !== null), reviews, today };
});

export interface ProjectsAttention {
  overdueTasks: number;
  dueSoonTasks: number;
  reviewsWaiting: number;
  handoversWaiting: number;
  /** Proposed scope changes the person may decide (a founder or an approve_scope holder, member or not), on projects that are still open. */
  scopeChangesWaiting: number;
  /** The project holding the oldest of them. */
  scopeChangeProjectId: string | null;
  /** The oldest proposal itself: the My Day row opens its decision page, which works without project membership. */
  scopeChangeId: string | null;
  unreadMessages: number;
  unreadProjects: number;
  /** The handovers behind `handoversWaiting`, one per handover (their number is that count). */
  handoverList: { id: string; opportunityId: string; reference: string; title: string; status: string; at: string }[];
  /** The scope proposals behind `scopeChangesWaiting`, oldest first. */
  scopeList: { id: string; projectId: string; projectReference: string; projectName: string; title: string; at: string }[];
}

/**
 * The "needs you" numbers shared by the Projects overview and My Day: real counts from the same queries, never estimates.
 * THROWS when a read fails (never zeros): My Day shows one "could not be loaded" line, the Projects overview says so too.
 */
export const loadProjectsAttention = cache(async (ctx: ProjectsContext): Promise<ProjectsAttention> => {
  const empty: ProjectsAttention = { overdueTasks: 0, dueSoonTasks: 0, reviewsWaiting: 0, handoversWaiting: 0, scopeChangesWaiting: 0, scopeChangeProjectId: null, scopeChangeId: null, unreadMessages: 0, unreadProjects: 0, handoverList: [], scopeList: [] };
  if (ctx.grants.length === 0) return empty;
  const supabase = await createClient();
  const deciderCompanies = new Set(ctx.grants.map((g) => g.companyId).filter((c) => canDecideScope(ctx.grants, c)));
  const [work, handovers, unread, scope] = await Promise.all([
    loadMyWork(ctx),
    supabase.from("proj_handovers").select("id, company_id, status, pm_user_id, crm_opportunity_id, crm_reference, title, submitted_at, updated_at").in("status", ["submitted", "pm_assigned"]).limit(100),
    loadProjectUnread(),
    // Proposed scope changes the person may decide NOW, from the narrow function (id, project reference, title, time only): a holder of approve_scope who is not a member of the
    // project is authorised to decide but cannot read the proposal through row-level security. Only worth asking for someone who may decide one.
    deciderCompanies.size > 0 ? supabase.rpc("proj_scope_decisions_waiting") : Promise.resolve({ data: [] as ProjScopeDecisionWaitingRow[], error: null }),
  ]);
  ok(handovers, scope);
  if (unread === null) throw new Error("Project chat unread counts could not be loaded");
  // The function returns only open proposals on projects still open, in companies where the person decides, oldest first.
  const scopeRows = scope.data ?? [];
  const scopeWaiting = scopeRows.length;
  const oldestScope = scopeRows[0] ?? null;
  const groups = groupTasksByDue(work.open, work.today);
  const unreadRows = [...unread.values()];
  const handoverList = (handovers.data ?? [])
    .filter((h) => handoverWaitsOnMe(h, ctx.userId, (c) => hasProjCapability(ctx.grants, c, "assign_pm")))
    .map((h) => ({ id: h.id, opportunityId: h.crm_opportunity_id, reference: h.crm_reference, title: h.title, status: h.status, at: h.submitted_at ?? h.updated_at }));
  return {
    overdueTasks: groups.overdue.length,
    dueSoonTasks: groups.soon.length,
    reviewsWaiting: work.reviews.length,
    handoversWaiting: handoverList.length,
    scopeChangesWaiting: scopeWaiting,
    scopeChangeProjectId: oldestScope?.project_id ?? null,
    scopeChangeId: oldestScope?.scope_change_id ?? null,
    unreadMessages: unreadRows.reduce((n, r) => n + r, 0),
    unreadProjects: unreadRows.length,
    handoverList,
    scopeList: scopeRows.map((r) => ({ id: r.scope_change_id, projectId: r.project_id, projectReference: r.project_reference, projectName: r.project_name, title: r.title, at: r.proposed_at })),
  };
});

export type HandoverWithNames = ProjHandoverRow & { pmName: string | null; salesName: string | null; companyName: string };

// ---- Rows for the My Work table and board -----------------------------------------------------------------------

export interface WorkRows {
  today: string;
  /** Open tasks assigned to me or shared with me as a collaborator. */
  mine: TaskRowData[];
  /** Tasks waiting for a review I may give (never my own work). */
  reviews: TaskRowData[];
  /** Open tasks of the projects and teams I lead: every task of a project I manage (PM, temporary leader, founder), my team's tasks where I head a department. */
  team: TaskRowData[];
  /** Whether "My team" means anything for this person (they lead at least one project or team). */
  canSeeTeam: boolean;
  /** Open blocked tasks this person can help clear: they are the person named to unblock it, or nobody is named and they manage the whole project. */
  blockers: TaskRowData[];
  /** This person's own tasks that they sent for review: nothing for them to do, the next step is a reviewer's. Not part of `mine`. */
  waiting: TaskRowData[];
  /** This person's own open tasks whose current output version had changes requested: the next version is theirs to upload. */
  changes: TaskRowData[];
  /** For the tasks above (mine, sent for review, waiting on my review): the output version that is awaiting review or has changes requested, so a row can link to that exact version. */
  outputs: Record<string, OutputRef>;
  /** True when the version lookup failed: the lists still work, but "Changes requested" and the version links are then not known (the page says so instead of showing none). */
  outputsFailed: boolean;
  /** True when the one dependency read failed: the lists still work, but "Waiting on ..." is then not known (the page says so instead of showing none). */
  dependenciesFailed: boolean;
  /** True when there were more tasks than the one dependency read covers: rows beyond the limit show no "Waiting on" (the page says so). */
  dependenciesPartial: boolean;
}

/** The language table is not in the generated client types: a minimal shape for the one read. */
interface UntypedClient {
  from(table: string): { select(cols: string): { in(col: string, values: string[]): PromiseLike<{ data: { line_id: string; language: string | null }[] | null; error: { message: string } | null }> } };
}

export interface OutputRef { versionId: string; versionNo: number; status: "awaiting" | "changes_requested" }
/** At most this many task ids go into the one dependency read (and the language lookup), so the request stays small. */
export const DEPENDENCY_LOOKUP_LIMIT = 300;
/** At most this many task ids go into the one version lookup, so the request stays small however many tasks a person has. */
export const OUTPUT_LOOKUP_LIMIT = 300;

const FINISHED = "(completed,archived)";

/**
 * Everything the My Work table and board show, as rows that already say what this person may change on each task (the same rules as the
 * task page). Read through the person's own session, so RLS decides what exists for them. Unlike loadMyWork, a failed read throws, so
 * the page can say "could not load" instead of showing an empty list.
 */
export const loadWorkRows = cache(async (ctx: ProjectsContext): Promise<WorkRows> => {
  const today = todayIso();
  const none: WorkRows = { today, mine: [], reviews: [], team: [], canSeeTeam: false, blockers: [], waiting: [], changes: [], outputs: {}, outputsFailed: false, dependenciesFailed: false, dependenciesPartial: false };
  if (ctx.grants.length === 0) return none;
  const supabase = await createClient();
  const founderCompanies = ctx.grants.map((g) => g.companyId).filter((c) => isProjFounder(ctx.grants, c));
  const [collabRes, headRes, memberRes, pmRes, founderRes] = await Promise.all([
    supabase.from("proj_task_collaborators").select("task_id").eq("user_id", ctx.userId),
    supabase.from("proj_teams").select("id, project_id").eq("head_user_id", ctx.userId).is("removed_at", null),
    supabase.from("proj_project_members").select("project_id, role, team_id, acting_until").eq("user_id", ctx.userId).is("removed_at", null),
    supabase.from("proj_projects").select("id").eq("pm_user_id", ctx.userId).not("status", "in", FINISHED),
    founderCompanies.length > 0 ? supabase.from("proj_projects").select("id").in("company_id", founderCompanies).not("status", "in", FINISHED) : Promise.resolve({ data: [] as { id: string }[], error: null }),
  ]);
  ok(collabRes, headRes, memberRes, pmRes, founderRes);

  const memberBy = new Map((memberRes.data ?? []).map((m) => [m.project_id, m]));
  const headTeams = new Map<string, string[]>();
  for (const t of headRes.data ?? []) headTeams.set(t.project_id, [...(headTeams.get(t.project_id) ?? []), t.id]);
  const wholeProject = new Set<string>([
    ...(pmRes.data ?? []).map((p) => p.id),
    ...(founderRes.data ?? []).map((p) => p.id),
    ...(memberRes.data ?? []).filter((m) => m.role === "acting_pm" && !!m.acting_until && m.acting_until >= today).map((m) => m.project_id),
  ]);
  const leadIds = [...new Set([...wholeProject, ...headTeams.keys()])];
  const collabIds = (collabRes.data ?? []).map((c) => c.task_id);

  const [mineRes, collabTasksRes, reviewRes, teamRes, namedRes] = await Promise.all([
    supabase.from("proj_tasks").select("*").eq("assignee_id", ctx.userId).in("status", OPEN),
    collabIds.length > 0 ? supabase.from("proj_tasks").select("*").in("id", collabIds).in("status", OPEN) : Promise.resolve({ data: [] as ProjTaskRow[], error: null }),
    supabase.from("proj_tasks").select("*").eq("status", "ready_for_review").neq("assignee_id", ctx.userId),
    leadIds.length > 0 ? supabase.from("proj_tasks").select("*").in("project_id", leadIds).in("status", OPEN).limit(1000) : Promise.resolve({ data: [] as ProjTaskRow[], error: null }),
    // Blocked tasks that name this person as the one who can unblock them (whoever they are assigned to).
    supabase.from("proj_tasks").select("*").eq("unblock_owner_id", ctx.userId).not("blocked_at", "is", null).in("status", OPEN),
  ]);
  ok(mineRes, collabTasksRes, reviewRes, teamRes, namedRes);

  const mineById = new Map<string, ProjTaskRow>();
  for (const t of [...(mineRes.data ?? []), ...(collabTasksRes.data ?? [])]) mineById.set(t.id, t);
  const teamTasks = (teamRes.data ?? []).filter((t) => wholeProject.has(t.project_id) || (!!t.team_id && (headTeams.get(t.project_id) ?? []).includes(t.team_id)));
  const blockerById = new Map<string, ProjTaskRow>();
  for (const t of namedRes.data ?? []) blockerById.set(t.id, t);
  // Nobody named: it falls to whoever manages the whole project.
  for (const t of teamTasks) if (t.blocked_at && !t.unblock_owner_id && wholeProject.has(t.project_id)) blockerById.set(t.id, t);
  const projectIds = [...new Set([...mineById.values(), ...(reviewRes.data ?? []), ...teamTasks, ...blockerById.values()].map((t) => t.project_id))];
  if (projectIds.length === 0) return { ...none, canSeeTeam: leadIds.length > 0 };

  const [projRes, teamsRes, delRes, msRes] = await Promise.all([
    supabase.from("proj_projects").select("id, reference, name, status, company_id, pm_user_id").in("id", projectIds),
    supabase.from("proj_teams").select("id, project_id, name").in("project_id", projectIds).is("removed_at", null),
    supabase.from("proj_deliverables").select("id, project_id, title, milestone_id").in("project_id", projectIds),
    supabase.from("proj_milestones").select("id, project_id, title").in("project_id", projectIds),
  ]);
  ok(projRes, teamsRes, delRes, msRes);
  const projectBy = new Map((projRes.data ?? []).map((p) => [p.id, p]));

  const standingOf = (pid: string): ProjectStanding | null => {
    const p = projectBy.get(pid);
    if (!p) return null;
    const m = memberBy.get(pid);
    return {
      companyId: p.company_id, grants: ctx.grants, isPm: p.pm_user_id === ctx.userId, isMember: !!m, isActingPm: m?.role === "acting_pm" && !!m.acting_until && m.acting_until >= today,
      headOfTeamIds: headTeams.get(pid) ?? [], isSalesLinked: false, status: p.status,
    };
  };
  // People are only needed where this person can reassign (manage the project or head a team in it).
  const leaderProjects = projectIds.filter((pid) => wholeProject.has(pid) || (headTeams.get(pid)?.length ?? 0) > 0);
  const peopleResults = await Promise.all(leaderProjects.map(async (pid) => [pid, await supabase.rpc("proj_project_people", { p_project_id: pid })] as const));
  const peopleBy = new Map<string, ProjProjectPersonRow[]>();
  for (const [pid, r] of peopleResults) {
    ok(r);
    peopleBy.set(pid, r.data ?? []);
  }

  const lookups = new Map<string, ProjectLookup>();
  for (const pid of projectIds) {
    const p = projectBy.get(pid);
    const standing = standingOf(pid);
    if (!p || !standing) continue;
    lookups.set(pid, {
      project: { id: p.id, reference: p.reference, name: p.name, status: p.status },
      standing,
      teams: (teamsRes.data ?? []).filter((t) => t.project_id === pid),
      deliverables: (delRes.data ?? []).filter((d) => d.project_id === pid),
      milestones: (msRes.data ?? []).filter((m) => m.project_id === pid),
      people: peopleBy.get(pid) ?? [],
    });
  }
  const rc = { userId: ctx.userId, today, nameOf: (id: string) => ctx.personName(id), formatDate: (d: string) => dateText(d) };
  const toRows = (tasks: readonly ProjTaskRow[]): TaskRowData[] =>
    tasks.flatMap((t) => {
      const look = lookups.get(t.project_id);
      return look ? [{ ...buildTaskRow(t, look, rc), waitingOn: waitingBy.get(t.id) ?? [], language: languageBy.get(t.id) ?? null }] : [];
    });

  // A task waits on my review when it is ready, is not mine, and I lead the project or the task's team (the same rule as the review queue).
  const reviews = (reviewRes.data ?? []).filter((t) => {
    const p = projectBy.get(t.project_id);
    if (!p) return false;
    const rctx: ReviewContext = {
      userId: ctx.userId, isFounder: isProjFounder(ctx.grants, p.company_id), isPm: p.pm_user_id === ctx.userId,
      isActingPm: standingOf(t.project_id)?.isActingPm ?? false, headOfTeamIds: headTeams.get(t.project_id) ?? [],
    };
    return isWaitingOnMyReview(t, rctx);
  });
  const sent = (t: ProjTaskRow) => t.assignee_id === ctx.userId && t.status === "ready_for_review";
  const own = [...mineById.values()];
  // The output versions that are waiting for a review or sent back, for the tasks this person owns or reviews (one bounded read through their own session: the version table is only readable
  // on projects they can see). Failing to read them never hides the task lists.
  const lookupIds = [...new Set([...own, ...reviews].map((t) => t.id))].slice(0, OUTPUT_LOOKUP_LIMIT);
  const outputs: Record<string, OutputRef> = {};
  let outputsFailed = false;
  if (lookupIds.length > 0) {
    const versionRes = await supabase.from("proj_task_output_versions").select("id, task_id, version_no, status").in("task_id", lookupIds).in("status", ["awaiting", "changes_requested"]).order("version_no");
    if (versionRes.error) outputsFailed = true;
    // Ordered by version number, so the newest open version of a task is the one kept.
    else for (const v of versionRes.data ?? []) outputs[v.task_id] = { versionId: v.id, versionNo: v.version_no, status: v.status as OutputRef["status"] };
  }
  // Unfinished prerequisites and the requirement language, for the rows below. Information only: no row is added, removed or blocked because of them.
  const allTasks = [...new Map([...mineById.values(), ...reviews, ...blockerById.values(), ...teamTasks].map((t) => [t.id, t] as const)).values()].filter((t) => isOpenTask(t.status));
  const extraIds = allTasks.map((t) => t.id);
  const extraLookup = extraIds.slice(0, DEPENDENCY_LOOKUP_LIMIT);
  const dependenciesPartial = extraIds.length > extraLookup.length;
  let dependenciesFailed = false;
  const waitingBy = new Map<string, string[]>();
  const languageBy = new Map<string, "en" | "ar">();
  if (extraLookup.length > 0) {
    // ONE batched read for every loaded task. The prerequisite is embedded and read under the same row-level security, so one that this person cannot read comes back null and is never named.
    const depRes = await supabase.from("proj_task_dependencies").select("task_id, depends_on_task_id, prereq:proj_tasks!depends_on_task_id(title, status)").in("task_id", extraLookup);
    if (depRes.error) dependenciesFailed = true;
    else for (const [id, titles] of waitingOnByTask((depRes.data ?? []) as unknown as DependencyEdge[])) waitingBy.set(id, titles);
    // Language tag of the released requirement (proj_dp_lines.task_id -> proj_trk_line_ext.language), under the caller's own RLS. Fails closed: any error or unreadable row = no badge.
    try {
      const lineRes = await supabase.from("proj_dp_lines").select("id, task_id").in("task_id", extraLookup).is("removed_at", null);
      const lines = lineRes.error ? [] : (lineRes.data ?? []).filter((l): l is typeof l & { task_id: string } => !!l.task_id);
      if (lines.length > 0) {
        const ext = await (supabase as unknown as UntypedClient).from("proj_trk_line_ext").select("line_id, language").in("line_id", lines.map((l) => l.id));
        if (!ext.error) {
          const langOf = new Map((ext.data ?? []).map((x) => [x.line_id, x.language] as const));
          for (const l of lines) {
            const lang = langOf.get(l.id);
            if ((lang === "en" || lang === "ar") && !languageBy.has(l.task_id)) languageBy.set(l.task_id, lang);
          }
        }
      }
    } catch {
      languageBy.clear();
    }
  }
  const changesTasks = own.filter((t) => t.assignee_id === ctx.userId && outputs[t.id]?.status === "changes_requested");
  return {
    today, mine: toRows(own.filter((t) => !sent(t))), reviews: toRows(reviews), team: toRows(teamTasks), canSeeTeam: leadIds.length > 0,
    blockers: toRows([...blockerById.values()]), waiting: toRows(own.filter(sent)), changes: toRows(changesTasks), outputs, outputsFailed, dependenciesFailed, dependenciesPartial,
  };
});
