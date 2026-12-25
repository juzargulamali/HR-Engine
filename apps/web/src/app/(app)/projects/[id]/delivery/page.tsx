import Link from "next/link";
import { notFound, redirect } from "next/navigation";
import { isFinishedProject } from "@enginious-hr/domain";
import { Alert } from "@/components/ui/alert";
import type { Option } from "@/components/projects/delivery/delivery-forms";
import { DeliveryPlanView } from "@/components/projects/delivery/delivery-plan-view";
import { LoadError } from "@/components/workspace/states";
import { getProjectsContext } from "@/lib/projects/context";
import { loadProjectView, memberOptions } from "@/lib/projects/data";
import { loadDeliveryPlan } from "@/lib/projects/delivery-plan/data";
import { canEditSection, DP_SECTIONS } from "@/lib/projects/delivery-plan/model";
import { sameCandidates, type PlanLineRef, type RequestLineRow } from "@/lib/projects/delivery-plan/same-requirement";
import { parseTrackerFilter } from "@/lib/projects/delivery-plan/tracker";
import { todayIso } from "@/lib/projects/format";
import { createClient } from "@/lib/supabase/server";
import { RegisterView } from "@/components/projects/deliverables/output-views";
import { loadProjectFileChoices, loadRegister } from "@/lib/projects/phase2/data";
import { loadOsExtras } from "@/lib/projects/delivery-plan/os-data";
import { SalesInputsPanel } from "@/components/projects/sales-inputs-panel";
import { Fm1JobFolderSlot } from "@/components/fm1/job-folder-slot";
import { Fm2ProjectFiles } from "@/components/fm2/project-files";
import { handoverWelcome } from "@/lib/projects/handover-welcome";
import { trackerNeedsRegister } from "@/lib/projects/delivery-plan/register-need";
import { filterRegister, parseRegisterFilter, type RegisterFilter } from "@/lib/projects/phase2/model";

export const metadata = { title: "Tracker" };

/**
 * The Tracker of one project: the Project Plan (the Delivery Plan, same records and same address, `/delivery`): technologies / activations, each with the requirements that apply. Every member of the project reads all of it. Whoever manages the
 * project edits deliverable rows and releases; a section's delegate edits that section's lines; any member raises a correction. Work is entered once here: Release creates
 * the tasks and adds hardware to the DRAFT equipment request (submitting that to the warehouse stays on the Equipment tab). Progress is read from those records.
 */
export default async function DeliveryPlanPage({ params, searchParams }: { params: Promise<{ id: string }>; searchParams: Promise<{ view?: string; open?: string; from?: string; f?: string; show?: string; q?: string }> }) {
  const { id } = await params;
  const sp = await searchParams;
  const ctx = await getProjectsContext();
  if (!ctx) return null;
  const view = await loadProjectView(ctx, id);
  if (!view) notFound();
  if (view.level !== "details") redirect(`/projects/${id}`);
  const heading = <h2 className="text-lg font-semibold">Tracker</h2>;

  const res = await loadDeliveryPlan(id);
  if (res.state === "not_installed") return <div className="space-y-4">{heading}<Alert role="status">The Tracker (the Project Plan) is not installed in this environment yet. Nothing else about this project is affected.</Alert></div>;
  if (res.state === "denied") return <div className="space-y-4">{heading}<Alert role="status">The Tracker is for the people working on this project. The Project Manager can add you if you should take part.</Alert></div>;
  if (res.state === "error") return <div className="space-y-4">{heading}<LoadError what="the Tracker" retryHref={`/projects/${id}/delivery`} /></div>;
  const plan = res.plan;
  const readOnly = isFinishedProject(view.project.status);
  const members: Option[] = memberOptions(view);
  const mySections = DP_SECTIONS.filter((s) => !readOnly && canEditSection(plan, s));

  // Stock items (for a hardware line) and image files (for a reference image) are read with the person's own session. A failed read is said on the form; it never
  // shows as "no stock" or "no images".
  const db = await createClient();
  const [stockRes, fileRes] = await Promise.all([
    mySections.includes("hardware") ? db.from("inv_items").select("id, name, status").eq("company_id", view.project.company_id).neq("status", "retired").order("name").limit(2000) : Promise.resolve({ data: [], error: null }),
    db.from("proj_files").select("id, label, original_name, mime_type").eq("project_id", id).eq("kind", "file").is("deleted_at", null).like("mime_type", "image/%").order("created_at", { ascending: false }).limit(200),
  ]);
  // Lines that could be the same requirement (PROJ-01). Read with the person's own session, only for people who manage the plan; a failed read shows no control, never a wrong one.
  let same: Record<string, ReturnType<typeof sameCandidates>[string]> = {};
  if (plan.can_manage && !readOnly) {
    const [pl, rl] = await Promise.all([
      db.from("proj_dp_lines").select("*").eq("project_id", id).eq("section", "hardware"),
      db.from("inv_request_lines").select("id, item_id, qty, status, note, sort_order, created_at, request_id, inv_requests!inner(code, status, source, project_id)").eq("inv_requests.project_id", id),
    ]);
    if (!pl.error && !rl.error) {
      const reqRows: RequestLineRow[] = (rl.data ?? []).map((r) => {
        const q = (Array.isArray(r.inv_requests) ? r.inv_requests[0] : r.inv_requests) as { code: string | null; status: string; source: string | null } | null;
        return { id: r.id, item_id: r.item_id, qty: Number(r.qty), status: r.status, request_code: q?.code ?? null, request_status: q?.status ?? "draft", source: q?.source ?? null, request_id: r.request_id, note: r.note, sort_order: r.sort_order, created_at: r.created_at };
      });
      same = sameCandidates(((pl.data ?? []) as unknown as PlanLineRef[]).map((p) => ({ id: p.id, inv_item_id: p.inv_item_id, request_line_id: p.request_line_id, section: p.section, removed_at: p.removed_at, version: p.version, qty: p.qty === null ? null : Number(p.qty) })), reqRows);
    }
  }
  const stock: Option[] = (stockRes.data ?? []).map((s) => ({ id: s.id, name: s.name }));
  const images: Option[] = (fileRes.data ?? []).map((f) => ({ id: f.id, name: f.label || f.original_name || "Image" }));

  // Enginious OS 2A + 2B: one bounded read for languages, inputs, handover links and file links. `not_installed` = the plan draws as before; an error is said once on the page.
  const osRes = await loadOsExtras(id);
  const extras = osRes.state === "ok" ? osRes.extras : null;
  // A technology already grouped under an activation (confirmed link) is not "not in the plan yet": the existing pending list does not know about links.
  const linked = new Set((extras?.scope ?? []).filter((t) => t.state === "confirmed").map((t) => t.name.trim().toLowerCase()));
  const shownPlan = plan.scope && linked.size > 0
    ? { ...plan, scope: { ...plan.scope, pending: (plan.scope.pending ?? []).filter((t) => !linked.has(String((t as { name?: string }).name ?? "").trim().toLowerCase())) } }
    : plan;
  // The register (Submitted and Approved of the English / Arabic tracks, tagged or not) and the choosable files are read only when something on the page can use them.
  const trackerView = sp.view === "timeline" || sp.view === "work-schedule" ? "timeline" : sp.view === "deliverables" ? "deliverables" : sp.view === "sheet" && extras ? "sheet" : sp.view === "inputs" && extras ? "inputs" : "breakdown";
  // Guidance after accepting a handover: only for the person who can act, and only while the step it names is still to do. Already loaded.
  const welcome = handoverWelcome({ fromHandover: sp.from === "handover", canManage: plan.can_manage, readOnly, activations: plan.items.length, pendingTechnologies: (shownPlan.scope?.pending ?? []).length });
  const needsFiles = !!extras && !readOnly || (!!extras && extras.file_links.length + extras.inputs.length > 0);
  const [trackRegister, fileChoices] = await Promise.all([
    trackerNeedsRegister(trackerView, plan, extras) ? loadRegister(id) : Promise.resolve(null),
    needsFiles && sp.view !== "timeline" ? loadProjectFileChoices(id) : Promise.resolve(null),
  ]);

  // The Deliverables view: the register from the same records as the task panel (one database read, scoped to this person).
  let deliverablesSlot: React.ReactNode = null;
  if (sp.view === "deliverables") {
    const reg = await loadRegister(id);
    const filter = parseRegisterFilter(sp.f);
    if (reg.state === "ok") {
      const { data: fb } = view.canManage && !readOnly ? await db.from("proj_feedback").select("id, source, request_text").eq("project_id", id).order("received_on", { ascending: false }).limit(50) : { data: [] };
      deliverablesSlot = (
        <RegisterView projectId={id} register={reg.data} filter={filter} userId={ctx.userId} rows={filterRegister(reg.data.rows, filter as RegisterFilter, ctx.userId)} feedback={(fb ?? []).map((f) => ({ id: f.id, name: `${f.source}: ${f.request_text.slice(0, 80)}` }))}
          activations={plan.items.map((i) => ({ id: i.id, name: `${i.key} ${i.title}` }))} hrefFor={(f) => `/projects/${id}/delivery?view=deliverables${f === "all" ? "" : `&f=${f}`}`}
          isReviewer={(r) => !readOnly && r.assignee_id !== ctx.userId && (view.canManage || (!!r.team_id && view.headOfTeamIds.includes(r.team_id)))} />
      );
    } else {
      deliverablesSlot = reg.state === "not_installed" ? <Alert role="status">Deliverables are not installed in this environment yet. The rest of the Project Plan is unaffected.</Alert>
        : reg.state === "denied" ? <Alert role="status">The deliverables register is for the people working on this project.</Alert> : <LoadError what="the deliverables register" retryHref={`/projects/${id}/delivery?view=deliverables`} />;
    }
  }

  return (
    <div className="space-y-4">
      {welcome ? <Alert role="status" data-testid="dp-welcome">This project was created from the accepted handover. Start here: {welcome === "bring_in" ? <><strong>press Bring in accepted technologies</strong> (the accepted technologies are not added automatically)</> : <strong>add the first activation</strong>}, then assign and schedule what each needs and release it. The <Link href={`/projects/${id}/work`} className="font-medium underline">Work overview</Link> is one click away.</Alert> : null}
    <SalesInputsPanel projectId={id} isPm={view.project.pm_user_id === ctx.userId} retryHref={`/projects/${id}/delivery`} />
    <div className="space-y-4 empty:hidden"><Fm1JobFolderSlot kind="project" scopeId={id} /><Fm2ProjectFiles projectId={id} people={members} /></div>
    <DeliveryPlanView projectId={id} plan={shownPlan} userId={ctx.userId} readOnly={readOnly} statusWord={view.project.status} members={members} stock={stock} stockFailed={!!stockRes.error}
      images={images} imagesFailed={!!fileRes.error} sameCandidates={same} nameOfUser={view.nameOf}
      view={trackerView}
      extras={extras} extrasFailed={osRes.state === "error" || osRes.state === "denied"} register={trackRegister && trackRegister.state === "ok" ? trackRegister.data.rows : null} fileChoices={fileChoices} deliverablesSlot={deliverablesSlot} initialFilter={parseTrackerFilter(sp.show)} initialQuery={typeof sp.q === "string" ? sp.q.slice(0, 100) : ""} openKey={typeof sp.open === "string" && /^D\d{3,}$/.test(sp.open) ? sp.open : null} today={todayIso()} />
    </div>
  );
}
