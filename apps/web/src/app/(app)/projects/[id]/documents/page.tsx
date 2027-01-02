import Link from "next/link";
import { redirect } from "next/navigation";
import { Download } from "lucide-react";
import { isFinishedProject, type IssuedPlanPayload } from "@enginious-hr/domain";
import { Alert } from "@/components/ui/alert";
import { InfoHint } from "@/components/ui/info-hint";
import { Badge } from "@/components/ui/badge";
import { buttonVariants } from "@/components/ui/button";
import { EmptyState } from "@/components/ui/empty-state";
import { LoadError } from "@/components/workspace/states";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { Fact, Muted, Panel } from "@/components/projects/parts";
import { SalesInputsPanel } from "@/components/projects/sales-inputs-panel";
import { Fm1JobFolderSlot } from "@/components/fm1/job-folder-slot";
import { Fm2ProjectFiles } from "@/components/fm2/project-files";
import { formatFileSize } from "@/components/sales/format";
import { getProjectsContext } from "@/lib/projects/context";
import { loadProjectView } from "@/lib/projects/data";
import { filePurposeLabel } from "@/lib/projects/file-purposes";
import { formatDate, formatDateTime, todayIso } from "@/lib/projects/format";
import { createClient } from "@/lib/supabase/server";
import { cn } from "@/lib/utils";
import { AddFileForms, OpenFileButton, RemoveFileButton } from "./file-forms";
import { FileGovernancePanel } from "./file-governance";
import { FileSharePanel } from "./file-share";
import { IssueTimelineForm, RecordAcceptedForm, RecordSentForm } from "./plan-forms";
import { ClientTimelinePicker, type PickerRow } from "./client-timeline-picker";
import { ClientTimelineTaskPicker, type TaskPickRow } from "./client-timeline-task-picker";
import { PlanTable } from "./plan-table";
import { planItemWhen } from "../timeline/timeline-helpers";
import { PLAN_KIND_LABELS } from "@/lib/projects/plan-view";

export const metadata = { title: "Documents" };

function Fact3({ label, recorded, children }: { label: string; recorded: boolean; children?: React.ReactNode }) {
  return (
    <Fact label={label}>
      {recorded ? <><Badge variant="outline" className="border-[hsl(var(--os-green)/0.4)] text-[hsl(var(--os-green))]">Recorded</Badge> <span className="ml-1">{children}</span></> : <span className="text-muted-foreground">Not recorded</span>}
    </Fact>
  );
}

export default async function DocumentsPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const ctx = await getProjectsContext();
  if (!ctx) return null;
  const view = await loadProjectView(ctx, id);
  if (!view) return null;
  if (view.level !== "details") redirect(`/projects/${id}`);
  const { project } = view;
  const supabase = await createClient();
  const finished = isFinishedProject(project.status);
  const isClient = project.kind === "client";

  const [filesRes, plansRes, outdatedRes, previewRes, pickMilestonesRes, pickItemsRes, pickTasksRes, chosenTasksRes] = await Promise.all([
    supabase.from("proj_files").select("*").eq("project_id", id).is("deleted_at", null).order("created_at", { ascending: false }),
    isClient ? supabase.from("proj_issued_plans").select("*").eq("project_id", id).order("version", { ascending: false }) : Promise.resolve({ data: [] }),
    isClient ? supabase.rpc("proj_plan_outdated", { p_project_id: id }) : Promise.resolve({ data: null }),
    // The preview is the payload exactly as it would be issued now, with its fingerprint: issuing sends the fingerprint back, so only this preview can be issued.
    isClient && view.canManage ? supabase.rpc("proj_plan_preview", { p_project_id: id }) : Promise.resolve({ data: null, error: null }),
    isClient && view.canManage ? supabase.from("proj_milestones").select("id, title, due_date, client_facing, version").eq("project_id", id).order("sort_order").limit(300) : Promise.resolve({ data: null }),
    isClient && view.canManage ? supabase.from("proj_plan_items").select("id, plan, title, start_date, end_date, starts_at, ends_at, tz, client_facing, version, status, sort_order").eq("project_id", id).neq("status", "cancelled").order("sort_order").limit(300) : Promise.resolve({ data: null }),
    // Individual tasks that could be chosen, and the ones already chosen (readable by the project's managers only). Never read for anyone else.
    isClient && view.canManage ? supabase.from("proj_tasks").select("id, title, start_date, due_date, status").eq("project_id", id).neq("status", "cancelled").order("due_date", { nullsFirst: false }).order("title").limit(300) : Promise.resolve({ data: null, error: null }),
    isClient && view.canManage ? supabase.from("proj_client_timeline_tasks").select("task_id, client_title").eq("project_id", id) : Promise.resolve({ data: null, error: null }),
  ]);
  const tasksFailed = Boolean(pickTasksRes.error || chosenTasksRes.error);
  const chosenTitle = new Map((chosenTasksRes.data ?? []).map((c) => [c.task_id, c.client_title]));
  const TASK_STATUS: Record<string, string> = { todo: "To do", in_progress: "In progress", ready_for_review: "Ready for review", done: "Done", deferred: "Deferred" };
  const taskRows: TaskPickRow[] = (pickTasksRes.data ?? []).map((t) => ({
    id: t.id, title: t.title, statusLabel: TASK_STATUS[t.status] ?? t.status, chosen: chosenTitle.has(t.id), clientTitle: chosenTitle.get(t.id) ?? null,
    when: t.start_date && t.due_date ? `${formatDate(t.start_date)} to ${formatDate(t.due_date)}` : t.due_date ? `Due ${formatDate(t.due_date)}` : t.start_date ? `From ${formatDate(t.start_date)}` : "No date",
  }));
  // The existing milestones and timeline activities, as tick boxes (a failed read just hides the chooser; the preview and issued versions still show).
  const pickRows: PickerRow[] = [
    ...(pickMilestonesRes.data ?? []).map((m) => ({ kind: "mile" as const, id: m.id, title: m.title, when: m.due_date ? `Due ${formatDate(m.due_date)}` : "No date", group: "Milestones", clientFacing: m.client_facing, version: m.version })),
    ...(pickItemsRes.data ?? []).map((i) => ({
      kind: "item" as const, id: i.id, title: i.title, group: PLAN_KIND_LABELS[i.plan as "delivery" | "site"] ?? "Timeline",
      when: planItemWhen(i as unknown as Parameters<typeof planItemWhen>[0], view.details?.site_timezone ?? "UTC").source, clientFacing: i.client_facing, version: i.version,
    })),
  ];
  // A failed read is never an empty list: files and issued versions each say so, and what depends on them is not offered.
  const filesFailed = Boolean(filesRes.error);
  const plansFailed = isClient && Boolean((plansRes as { error?: unknown }).error);
  const files = filesRes.data ?? [];
  const plans = plansRes.data ?? [];
  const outdated = outdatedRes.data === true;
  const previewData = (previewRes.data ?? null) as { payload?: IssuedPlanPayload; hash?: string } | null;
  const preview = previewData?.payload ?? null;
  const previewHash = typeof previewData?.hash === "string" ? previewData.hash : null;
  const previewFailed = isClient && view.canManage && (Boolean(previewRes.error) || !preview || !previewHash);
  const today = todayIso();
  const latest = plans.find((p) => !p.superseded_at) ?? null;

  return (
    <div className="space-y-6">
      <SalesInputsPanel projectId={id} isPm={view.project.pm_user_id === ctx.userId} retryHref={`/projects/${id}/documents`} />
      <div className="space-y-4 empty:hidden"><Fm1JobFolderSlot kind="project" scopeId={id} /><Fm2ProjectFiles projectId={id} people={view.people.map((p) => ({ id: p.user_id, name: p.full_name ?? "Unnamed" }))} files={files.filter((f) => f.id).map((f) => ({ id: f.id, name: f.label || f.original_name || "File" }))} /></div>
      {view.canManage ? <FileGovernancePanel projectId={id} finished={finished} /> : null}
      <FileSharePanel projectId={id} finished={finished} />
      <Panel title="Project files" description="Private to this project's members and founders. Not part of the client timeline."
        hint={<>Files are checked before they become available, and every download re-checks that you still have access. Restricted files are visible to the Project Manager only. Commercial documents belong in Sales &amp; CRM, not here.</>}>
        {filesFailed ? (
          <LoadError what="the project files" retryHref={`/projects/${id}/documents`} note="This is not an empty list. Nothing can be added or removed here until it loads." />
        ) : files.length === 0 ? (
          <EmptyState dense title="No files or links yet" description="Briefs, drawings and confirmations the team needs go here." />
        ) : (
          <Table stack>
            <TableHeader><TableRow><TableHead>Name</TableHead><TableHead>Kind</TableHead><TableHead>Added</TableHead><TableHead><span className="sr-only">Actions</span></TableHead></TableRow></TableHeader>
            <TableBody>
              {files.map((f) => {
                const name = f.label || f.original_name || f.url || "Untitled";
                const mayRemove = !finished && view.canManage;                       // D6: members add, open and edit; only the manager removes
                return (
                  <TableRow key={f.id}>
                    <TableCell className="min-w-48">
                      <p className="break-words font-medium">{name}</p>
                      <p className="text-os-ui text-muted-foreground">{f.kind === "link" ? "Link" : [f.original_name, formatFileSize(f.size_bytes)].filter(Boolean).join(" · ")}</p>
                    </TableCell>
                    <TableCell>
                      <div className="flex flex-wrap gap-1">
                        <Badge variant="outline" className="whitespace-nowrap">{filePurposeLabel(f.purpose)}</Badge>
                        {f.restricted ? <Badge variant="outline" className="whitespace-nowrap border-[hsl(var(--os-amber)/0.4)] text-[hsl(var(--os-amber))]">Restricted</Badge> : null}
                      </div>
                    </TableCell>
                    <TableCell className="whitespace-nowrap text-muted-foreground">{view.nameOf(f.uploaded_by)}<br />{formatDateTime(f.created_at)}</TableCell>
                    <TableCell>
                      <div className="flex flex-wrap items-start justify-end gap-1">
                        <OpenFileButton fileId={f.id} />
                        {mayRemove ? <RemoveFileButton projectId={id} fileId={f.id} label={name} /> : null}
                      </div>
                    </TableCell>
                  </TableRow>
                );
              })}
            </TableBody>
          </Table>
        )}
        {filesFailed ? null : !finished && !(view.standing.isMember || view.isFounder) ? (
          <Muted className="mt-3">You are reading this project as Operations Manager. Files and links are added by the people on the project.</Muted>
        ) : !finished ? (
          <div className="mt-5 border-t border-border pt-4">
            <h3 className="mb-3 text-sm font-semibold">Add a file or a link</h3>
            <AddFileForms projectId={id} isManager={view.canManage} />
          </div>
        ) : <Muted className="mt-3">This project is completed, so files can no longer be added or removed.</Muted>}
      </Panel>

      <Panel
        title="Client timeline"
        description="Issued versions are frozen."
        hint={<>The timeline the client sees: only the milestones, activities, dependencies and individual tasks the Project Manager chose. Nothing is client-facing by default. Of a chosen task the client sees a title, its dates and its status in plain words. It never contains task notes, files or outputs, who a task is assigned to, why something is blocked, discussions, staff notes, commercial figures or confidential attachments.</>}
        actions={isClient && view.canManage && !finished && previewHash && !previewFailed && !plansFailed ? <IssueTimelineForm projectId={id} reference={project.reference} hasIssued={plans.length > 0} previewHash={previewHash} /> : null}
      >
        {!isClient ? (
          <Muted>Client timelines are for client projects. This is an internal project, so there is nothing to issue.</Muted>
        ) : (
          <div className="space-y-5">
            <Alert role="note">
              Issuing or downloading a PDF sends nothing to the client. “Sent” and “accepted” are recorded by a person.
              <InfoHint label="issued, sent and accepted" className="ml-1">“Issued”, “sent to the client” and “client accepted” are three separate facts, each recorded by a person. Generating or downloading the PDF never sends anything.</InfoHint>
            </Alert>

            {view.canManage ? (
              <div id="choose-client-items" data-testid="ct-choose">
                <h3 className="mb-2 text-sm font-semibold">1. Choose what the client sees</h3>
                {pickRows.length === 0 ? (
                  <EmptyState dense title="No milestones or timeline activities yet" description={`Add milestones in the Tracker or timeline activities in the Delivery timeline, then tick the ones the client should see.`}
                    action={<div className="flex flex-wrap gap-2"><Link href={`/projects/${id}/delivery?view=milestones`} className={buttonVariants({ variant: "outline", size: "sm" })}>Add milestones</Link><Link href={`/projects/${id}/plan`} className={buttonVariants({ variant: "outline", size: "sm" })}>Open the timelines</Link></div>} />
                ) : (
                  <ClientTimelinePicker projectId={id} rows={pickRows} canEdit={!finished} />
                )}
                <div id="choose-client-tasks" className="mt-5" data-testid="ct-choose-tasks">
                  <h4 className="mb-2 text-sm font-semibold">Individual tasks (optional)</h4>
                  {tasksFailed ? (
                    <Alert variant="warning" role="alert" data-testid="ct-tasks-load-error">The tasks could not be loaded, so they cannot be chosen right now. Reload the page to try again. Tasks already chosen stay on the preview below.</Alert>
                  ) : taskRows.length === 0 ? (
                    <Muted>This project has no tasks to choose from.</Muted>
                  ) : (
                    <ClientTimelineTaskPicker projectId={id} rows={taskRows} canEdit={!finished} />
                  )}
                </div>
              </div>
            ) : null}

            {view.canManage ? (
              <div id="issue-preview" data-testid="ct-preview">
                <h3 className="mb-2 text-sm font-semibold">2. Preview: what would be issued now<InfoHint label="what would be issued" className="ml-1">This is the live preview of the next version, built from the ticks above plus any client-facing dependencies (marked on the Delivery timeline page). It is exactly what the client would receive: issuing freezes this preview and nothing else. Nothing is sent until a version is issued and a person records it as sent.</InfoHint></h3>
                {previewFailed ? <Alert variant="warning" role="alert" data-testid="ct-preview-load-error">The preview could not be loaded, so a new version cannot be issued right now. Reload the page to try again.</Alert> : <PlanTable payload={preview!} />}
              </div>
            ) : null}

            <div id="issued-versions" data-testid="ct-issued">
              <h3 className="mb-2 text-sm font-semibold">{view.canManage ? "3. " : ""}Issued versions (frozen)</h3>
              {plansFailed ? (
                <LoadError what="the issued versions" retryHref={`/projects/${id}/documents#issued-versions`} note="This does not mean no version was issued. Do not issue another version until this loads." />
              ) : plans.length === 0 ? (
                <EmptyState dense title="No version has been issued" description={view.canManage ? "Issuing freezes the timeline as version 1." : "The Project Manager issues the client timeline when it is ready."} />
              ) : (
                <ul className="space-y-4">
                  {plans.map((p) => {
                    const isLatest = latest?.id === p.id;
                    return (
                      <li key={p.id} className="rounded-md border border-border p-3">
                        <div className="flex flex-wrap items-center gap-2">
                          <h4 className="text-sm font-semibold">Version {p.version}</h4>
                          <Badge variant="outline" className="whitespace-nowrap">{p.client_reference}</Badge>
                          {p.superseded_at ? <Badge variant="outline" className="text-muted-foreground">Replaced by a newer version</Badge> : <Badge variant="outline" className="border-[hsl(var(--os-green)/0.4)] text-[hsl(var(--os-green))]">Latest</Badge>}
                          {isLatest && outdated ? <Badge variant="outline" className="border-[hsl(var(--os-amber)/0.4)] text-[hsl(var(--os-amber))]">Outdated: the plan has changed since</Badge> : null}
                          <a className={cn(buttonVariants({ variant: "outline", size: "sm" }), "ml-auto")} href={`/projects/${id}/documents/plans/${p.id}/pdf`} target="_blank" rel="noopener noreferrer">
                            <Download className="h-3.5 w-3.5" aria-hidden /> Download PDF
                          </a>
                        </div>
                        {isLatest && outdated ? <Alert variant="warning" role="status" className="mt-3">⚠ The client-facing plan has changed since this version was issued, so the client may be looking at an outdated timeline. {view.canManage && !finished ? "Issue a new version when the changes are final." : "The Project Manager can issue a new version."}</Alert> : null}
                        <dl className="mt-3 grid gap-3 sm:grid-cols-3">
                          <Fact3 label="Issued" recorded>{formatDateTime(p.issued_at)} by {view.nameOf(p.issued_by)}</Fact3>
                          <Fact3 label="Sent to the client" recorded={Boolean(p.sent_at)}>{p.sent_at ? `${formatDateTime(p.sent_at)}: ${p.sent_note ?? ""}` : null}</Fact3>
                          <Fact3 label="Accepted by the client" recorded={Boolean(p.accepted_on)}>{p.accepted_on ? `${formatDate(p.accepted_on)} by ${p.accepted_contact ?? "unnamed contact"}${p.accepted_note ? ` (${p.accepted_note})` : ""}` : null}</Fact3>
                        </dl>
                        {p.note ? <Muted className="mt-2">Note: {p.note}</Muted> : null}
                        {view.canManage && !finished ? (
                          <div className="mt-3 flex flex-wrap gap-2">
                            {!p.sent_at ? <RecordSentForm projectId={id} planId={p.id} version={p.version} /> : null}
                            {!p.accepted_on && !p.superseded_at ? <RecordAcceptedForm projectId={id} planId={p.id} version={p.version} today={today} /> : null}
                          </div>
                        ) : null}
                        <details className="mt-3">
                          <summary className="cursor-pointer text-sm font-medium">Show this version as a table</summary>
                          <div className="mt-3"><PlanTable payload={p.payload as unknown as IssuedPlanPayload} /></div>
                        </details>
                      </li>
                    );
                  })}
                </ul>
              )}
            </div>
          </div>
        )}
      </Panel>
      {view.canManage ? (
        <Panel title="Closeout report" description="Needs your review and an approved version before it can be downloaded."
          hint={<>An internal report written from this project&apos;s records: scope and final delivery, team and ownership, decisions, client feedback, handover and open items. You review what is used and edit the draft. It can be drafted before the project is closed.</>}>
          <Link href={`/projects/${id}/closeout`} className={buttonVariants({ variant: "outline", size: "sm" })} data-testid="closeout-entry">Generate closeout report</Link>
        </Panel>
      ) : null}
    </div>
  );
}
