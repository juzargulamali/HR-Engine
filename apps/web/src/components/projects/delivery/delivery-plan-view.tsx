import type { SameCandidate } from "@/lib/projects/delivery-plan/same-requirement";
import { SCHEDULE_PURPOSES } from "@/lib/projects/plan-view";
import Link from "next/link";
import { ArrowLeft, Download, FileSpreadsheet, Rows3, Upload } from "lucide-react";
import { Alert } from "@/components/ui/alert";
import { cn } from "@/lib/utils";
import { DetailsMenu } from "@/components/projects/delivery/details-menu";
import { InfoHint } from "@/components/ui/info-hint";
import { EmptyState } from "@/components/ui/empty-state";
import { OsBadge } from "@/components/os/pills";
import { Muted, Panel } from "@/components/projects/parts";
import {
  CorrectionDialog, DecideChange, DecideCorrection, DelegateForm, DeliverableDialog, LineDialog, ReconcileDialog, ReleaseDialog, RemoveDialog, SameRequirementDialog, SeedScopeDialog, SequenceDialog,
  type LineChoice, type Option,
} from "@/components/projects/delivery/delivery-forms";
import { MilestonePanel, PlanSummaryStrip } from "@/components/projects/delivery/plan-summary";
import { PlanTimeline } from "@/components/projects/delivery/plan-timeline";
import { QuickAddDialog } from "@/components/projects/delivery/quick-add-dialog";
import { TrackerList, type TrackerEntry } from "@/components/projects/delivery/tracker-list";
import { SheetView } from "@/components/projects/delivery/sheet/sheet-view";
import { HandoverLinks } from "@/components/projects/delivery/handover/handover-links";
import { DuplicateActivationDialog } from "@/components/projects/delivery/handover/duplicate-activation-dialog";
import { LanguageTracks } from "@/components/projects/delivery/creative/language-tracks";
import { InputsPanel } from "@/components/projects/delivery/inputs/inputs-panel";
import { FileAttachments } from "@/components/projects/delivery/media/file-attachments";
import { filesOf, type OsExtras } from "@/lib/projects/delivery-plan/os";
import type { RegisterRow } from "@/lib/projects/phase2/model";
import { ReorderableLines } from "@/components/projects/delivery/reorderable-lines";
import {
  detailText, hardwareState, lateDependency, lineAttention, lineSchedule, planSummary, routeOf, timelineModel,
} from "@/lib/projects/delivery-plan/insights";
import {
  canEditSection, describeChange, DP_CURRENT_SECTIONS, DP_SECTION_LABELS, DP_SECTIONS, lineProgress, releasePreview, sectionFamily, SUPPLY_ROUTE_LABELS,
  type DeliveryPlan, type DpItem, type DpLine, type DpSection,
} from "@/lib/projects/delivery-plan/model";
import { closedOverview, trackerRows, type TrackerFilter } from "@/lib/projects/delivery-plan/tracker";
import { dateText, formatDateTime, todayIso } from "@/lib/projects/format";

export interface DeliveryPlanViewProps {
  projectId: string; plan: DeliveryPlan; userId: string;
  /** The project is completed or archived: everything is read-only. */
  readOnly: boolean; statusWord: string;
  members: Option[]; stock: Option[]; stockFailed: boolean; images: Option[]; imagesFailed: boolean;
  /** Hardware plan lines that could be the same requirement as an existing request line (loaded for people who manage the plan only). */
  sameCandidates?: Record<string, SameCandidate[]>;
  nameOfUser: (id: string) => string;
  /** Breakdown (the working view, the default) or the Work schedule (`timeline` in the address, `work-schedule` accepted too). Both draw the same plan records. */
  view?: "breakdown" | "timeline" | "deliverables" | "sheet" | "inputs";
  /** Enginious OS 2A + 2B: language tags, client inputs, handover links and file links, read once beside the plan. Absent = the database has not applied migration 20270120000400 (the plan draws as before). */
  extras?: OsExtras | null;
  /** The extras could not be read: said once on the page, and the parts that need them are not drawn (never drawn as empty). */
  extrasFailed?: boolean;
  /** The deliverables register rows, for the English / Arabic tracks (null = could not be read). Only read when a requirement is tagged with a language. */
  register?: readonly RegisterRow[] | null;
  /** The project's files the reader may open, for "choose an existing file" (null = could not be read). */
  fileChoices?: { id: string; name: string; kind: "file" | "link" | "cloud" }[] | null;
  /** The Deliverables register (Phase 2), built by the page from the same records as the task panel; drawn only in the Deliverables view. */
  deliverablesSlot?: React.ReactNode;
  /** The activation to open (its key, D001), from a link in the summary or the Work schedule. */
  openKey?: string | null;
  /** Today as YYYY-MM-DD; the page passes it so the same day is used throughout. */
  today?: string;
  /** The Tracker's filter and search as the address carried them (`show`, `q`). */
  initialFilter?: TrackerFilter;
  initialQuery?: string;
}

const SECTION_ORDER: DpSection[] = ["hardware", "content", "apps", "engineering", "site", "programming", "installation", "testing"];
const WORK_SECTIONS: DpSection[] = ["content", "apps", "engineering", "site"];

/**
 * The Project Plan as drawn, named the Tracker: one row per technology / activation (grouped by zone when the project has zones) that opens to what it needs, the next-step
 * summary, milestones, and the Work schedule / Deliverables views of the same records. It receives the plan already read for this person; which controls it draws follows `plan.can_manage` and
 * `plan.my_sections`, and the database decides again on every action.
 */
export function DeliveryPlanView({ projectId: id, plan, userId, readOnly, statusWord, members, stock, stockFailed, images, imagesFailed, sameCandidates = {}, nameOfUser, view = "breakdown", deliverablesSlot = null, extras = null, extrasFailed = false, register = null, fileChoices = null, openKey = null, today = todayIso(), initialFilter = "all", initialQuery = "" }: DeliveryPlanViewProps) {
  const manage = plan.can_manage && !readOnly;
  const editable = (s: DpSection) => !readOnly && canEditSection(plan, s);
  const mySections = DP_CURRENT_SECTIONS.filter(editable);
  const quickSections: DpSection[] = [...mySections];
  const stockName = new Map(stock.map((s) => [s.id, s.name]));
  const imageName = new Map(images.map((f) => [f.id, f.name]));
  const memberName = new Map(members.map((m) => [m.id, m.name]));
  const milestones = plan.milestones ?? [];
  const milestoneOptions: Option[] = milestones.filter((m) => !["accepted", "deferred"].includes(m.status)).map((m) => ({ id: m.id, name: m.title }));
  const milestoneName = new Map(milestones.map((m) => [m.id, m.title]));
  const nameOf = (field: string, value: string) =>
    field === "owner_id" || field === "assignee_id" ? (memberName.get(value) ?? nameOfUser(value)) : field === "inv_item_id" ? (stockName.get(value) ?? "a stock item")
      : field === "needed_by" || field === "start_date" ? dateText(value) : field === "milestone_id" ? (milestoneName.get(value) ?? "a milestone") : value;
  const allLines = plan.items.flatMap((i) => i.lines.map((l) => ({ i, l })));
  const itemOf = new Map(plan.items.map((i) => [i.id, i]));
  const lineOf = new Map(allLines.map((x) => [x.l.id, x]));
  const proposed = plan.changes.filter((c) => c.status === "proposed");
  const decidedChanges = plan.changes.filter((c) => c.status !== "proposed").slice(0, 10);
  const openCorrections = plan.corrections.filter((c) => c.status === "open");
  const decidedCorrections = plan.corrections.filter((c) => c.status !== "open").slice(0, 10);
  const drafts = allLines.filter((x) => !x.l.released_at).length;
  const preview = releasePreview(plan.items);
  const summary = planSummary(plan, today);
  const releaseHint = preview.tasks + preview.equipment > 0 ? `Release the plan: ${preview.tasks} task${preview.tasks === 1 ? "" : "s"} and ${preview.equipment} equipment line${preview.equipment === 1 ? "" : "s"} are ready.` : null;
  const changeTarget = (c: { item_id: string | null; line_id: string | null }) => {
    if (c.item_id) { const i = itemOf.get(c.item_id); return i ? `${i.key} ${i.title}` : "An activation"; }
    const x = c.line_id ? lineOf.get(c.line_id) : undefined;
    return x ? `${x.l.key} ${x.i.title}: ${x.l.description}` : "A requirement";
  };
  // The released line's task holds the live owner and dates; an owner or date proposal is compared with the plan's stored value, so show the task's value too (data already loaded with the plan: no extra read).
  const liveOf = (c: { line_id: string | null }): Partial<Record<string, string | null>> => {
    const t = c.line_id ? lineOf.get(c.line_id)?.l.task : null;
    return t ? { assignee_id: t.assignee_id ?? null, needed_by: t.due_date ?? null, start_date: t.start_date ?? null } : {};
  };
  const base = `/projects/${id}`;
  const scope = plan.scope;
  const pendingNames = (scope?.pending ?? []).map((t) => String(t.name ?? "")).filter(Boolean);
  const briefOnly = !!scope?.brief && (scope.technologies ?? []).length === 0;
  const others = (self: string): LineChoice[] => allLines.filter((x) => x.l.id !== self && x.l.section !== "hardware").map((x) => ({ id: x.l.id, label: `${x.l.key} ${x.i.title}: ${x.l.description}` }));

  const lineRow = (item: DpItem, l: DpLine) => {
    const p = lineProgress(l);
    const hs = hardwareState(l);
    const sched = lineSchedule(item, l);
    const att = lineAttention(item, l, today).filter((a) => a.kind === "blocker" || a.kind === "late_dependency" || a.kind === "overdue" || a.kind === "no_owner" || a.kind === "task_pending");
    const late = lateDependency(item, l);
    const booked = l.section === "hardware" && !!l.equipment && !l.equipment.missing && !!l.equipment.request_status && l.equipment.request_status !== "draft";
    const route = routeOf(l);
    const detail = detailText(l);
    const target = l.section === "hardware" ? (route === "inventory" ? (l.inv_item_id ? (l.inv_item_name ?? stockName.get(l.inv_item_id) ?? "Stock item chosen (its name could not be read)") : "Not matched to stock") : (sched.owner ?? "No owner yet")) : (sched.owner ? `${sched.owner}${sched.ownerInherited ? " (accountable owner)" : ""}` : "Nobody named yet");
    const when = l.section === "hardware" ? (sched.due ? `needed by ${dateText(sched.due)}` : "no date recorded") : sched.start || sched.due ? `${sched.start ? `starts ${dateText(sched.start)}` : "no start date"} · ${sched.due ? `due ${dateText(sched.due)}` : "no due date"}` : "not scheduled yet";
    const draftRequest = l.equipment?.request_id && l.equipment.request_status === "draft";
    return (
      <div id={`dp-${l.key}`} className="scroll-mt-24 py-2 md:grid md:grid-cols-[minmax(0,2.6fr)_minmax(0,1.7fr)_minmax(0,1.5fr)_minmax(0,1.5fr)_auto] md:items-start md:gap-x-3" data-testid={`dp-line-${l.key}`}>
        <div className="min-w-0" data-testid={`dp-name-${l.key}`}>
          <p className="break-words text-sm"><span className="font-mono text-os-fine text-muted-foreground">{l.key}</span> <span className="font-medium">{l.description}</span>{l.qty !== null ? <span className="text-muted-foreground"> × {l.qty}</span> : null}</p>
          {detail ? <p className="break-words text-os-ui">{detail}</p> : null}
          {l.notes ? <p className="break-words text-os-ui text-muted-foreground">{l.notes}</p> : null}
        </div>
        <p className="mt-0.5 min-w-0 break-words text-os-ui md:mt-0" data-testid={`dp-who-${l.key}`}>
          <span className="text-muted-foreground md:hidden">{l.section === "hardware" ? "Supply: " : "Owner: "}</span>
          {route ? <span className="text-muted-foreground">{SUPPLY_ROUTE_LABELS[route]} · </span> : null}{target}
          {l.section === "hardware" && route === "inventory" && l.assignee_name ? <span className="block">Owner: {l.assignee_name}</span> : null}
        </p>
        <p className="min-w-0 break-words text-os-ui text-muted-foreground" data-testid={`dp-when-${l.key}`}><span className="md:hidden">Dates: </span>{when}{l.milestone_id && milestoneName.get(l.milestone_id) ? ` · for ${milestoneName.get(l.milestone_id)}` : ""}</p>
        <div className="mt-1 flex flex-wrap items-start gap-1 md:mt-0" data-testid={`dp-status-${l.key}`}>
          <OsBadge tone={hs && !readOnly ? hs.tone : readOnly ? "quiet" : p.tone} className="whitespace-normal! text-left">{hs && !readOnly ? hs.text : p.text}</OsBadge>
        </div>
        <div className="mt-1 flex flex-wrap items-center gap-1 md:mt-0 md:justify-end">
          {l.task ? <Link href={`${base}/work?task=${l.task.id}`} className="text-os-ui font-medium text-accent underline-offset-4 hover:underline in-[.os-signature]:pointer-coarse:inline-flex in-[.os-signature]:pointer-coarse:items-center in-[.os-signature]:pointer-coarse:min-h-[40px]">Open task</Link> : null}
          {l.equipment?.request_id ? <Link href={`${base}/equipment?request=${l.equipment.request_id}`} className="text-os-ui font-medium text-accent underline-offset-4 hover:underline in-[.os-signature]:pointer-coarse:inline-flex in-[.os-signature]:pointer-coarse:items-center in-[.os-signature]:pointer-coarse:min-h-[40px]">{draftRequest && !readOnly ? "Review and send to Warehouse" : draftRequest ? "Open equipment request (draft, never sent)" : "Open equipment request"}</Link> : null}
          {editable(l.section) ? (
            <LineDialog projectId={id} itemId={item.id} sections={[l.section]} members={members} stock={stock} stockFailed={stockFailed} milestones={milestoneOptions} others={others(l.id)}
              triggerLabel={l.section === "hardware" && route === "inventory" && !l.inv_item_id && !l.released_at ? "Match to stock" : undefined}
              line={{ id: l.id, version: l.version, section: l.section, description: l.description, qty: l.qty, inv_item_id: l.inv_item_id, assignee_id: l.assignee_id, needed_by: l.needed_by, notes: l.notes, released: !!l.released_at, booked,
                start_date: l.start_date ?? null, supply_route: l.supply_route ?? null, detail: l.detail, milestone_id: l.milestone_id ?? null, depends_on: (l.plan_depends_on ?? []).map((d) => d.line_id), task: l.task ?? null }} />
          ) : null}
          {manage && sameCandidates[l.id]?.length ? <SameRequirementDialog projectId={id} line={{ id: l.id, key: l.key, description: l.description, qty: l.qty, hasOwnRequestLine: !!l.equipment?.request_id }} candidates={sameCandidates[l.id]!} /> : null}
          {editable(l.section) && !l.released_at ? <RemoveDialog projectId={id} kind="line" id={l.id} name={l.description} /> : null}
          {!readOnly ? <CorrectionDialog projectId={id} targetType="line" targetId={l.id} about={`${l.key} ${l.description}`} label="Correction" /> : null}
        </div>
        {extras && (filesOf(extras, "line", l.id).length > 0 || editable(l.section)) ? (
          <div className="min-w-0 md:col-span-5" data-testid={`dp-files-${l.key}`}>
            <FileAttachments taskId={l.task?.id ?? null} projectId={id} targetType="line" targetId={l.id} links={filesOf(extras, "line", l.id)} roles={l.section === "site" ? ["install_evidence", "workshop_photo", "reference"] : ["reference", "workshop_photo"]} canEdit={editable(l.section)} readOnly={readOnly} files={fileChoices} />
          </div>
        ) : null}
        {att.length > 0 || l.task_pending ? (
          <div className="min-w-0 md:col-span-5">
            {att.length > 0 ? (
              <ul className="mt-0.5 space-y-0.5" data-testid={`dp-attention-${l.key}`}>
                {att.map((a, n) => {
                  const live = a.kind === "blocker" ? a.text.replace(/^.*? is blocked: /, "Blocked: ") : a.kind === "late_dependency" ? `Late: ${late}` : a.kind === "no_owner" ? "No owner: name who does this" : a.kind === "overdue" ? `Overdue: ${a.text.replace(/^.* was due /, "was due ")}` : `Task update pending: ${l.task_pending?.reason ?? "the task could not take it"}`;
                  // On a finished project these are what was recorded when it closed, in the quiet colour and with no instruction.
                  const past = a.kind === "blocker" ? a.text.replace(/^.*? is blocked: /, "Was blocked: ") : a.kind === "late_dependency" ? `Was late: ${late}` : a.kind === "no_owner" ? "No owner was recorded" : a.kind === "overdue" ? `Was overdue: ${a.text.replace(/^.* was due /, "due ")}` : "A task update was pending";
                  return <li key={`${a.kind}-${n}`} className={readOnly ? "break-words text-os-ui text-muted-foreground" : "break-words text-os-ui font-medium text-[hsl(var(--os-red))]"}>{readOnly ? past : live}</li>;
                })}
              </ul>
            ) : null}
            {l.task_pending ? (
              <p className="mt-0.5 text-os-ui" data-testid={`dp-pending-${l.key}`}>
                <span className="text-muted-foreground">The plan says {Object.entries(l.task_pending.fields).map(([k, v]) => `${k === "assignee_id" ? "owner" : k === "due_date" ? "due date" : k === "start_date" ? "start date" : "milestone"} ${v === null || v === undefined ? "cleared" : nameOf(k === "assignee_id" ? "assignee_id" : k === "milestone_id" ? "milestone_id" : "needed_by", String(v))}`).join(", ")}; the task still has {l.task?.assignee_name ?? "its owner"}{l.task?.start_date ? `, start ${dateText(l.task.start_date)}` : ""}{l.task?.due_date ? `, due ${dateText(l.task.due_date)}` : ""}{l.task?.milestone_id && milestoneName.get(l.task.milestone_id) ? `, milestone ${milestoneName.get(l.task.milestone_id)}` : ""}. </span>
                {manage ? <ReconcileDialog projectId={id} lineId={l.id} reason={l.task_pending.reason} /> : readOnly ? null : <span className="text-muted-foreground">The Project Manager can resolve it.</span>}
              </p>
            ) : null}
          </div>
        ) : null}
      </div>
    );
  };

  const activationDetail = (item: DpItem) => {
    const sections = SECTION_ORDER.filter((s) => item.lines.some((l) => l.section === s));
    const itemPreview = releasePreview([item]);
    const waitingFor = plan.delegations.filter((d) => !item.lines.some((l) => sectionFamily(l.section) === sectionFamily(d.section)) && (DP_CURRENT_SECTIONS as readonly string[]).includes(sectionFamily(d.section)));
    const seqSection = WORK_SECTIONS.find(editable);
    return (
      <div className="space-y-3" data-testid={`dp-detail-${item.key}`}>
          <div className="flex flex-wrap items-center gap-1.5">
            {manage ? <DeliverableDialog projectId={id} members={members} images={images} item={{ id: item.id, version: item.version, zone: item.zone, title: item.title, specs: item.specs, qty: item.qty ?? null, owner_id: item.owner_id, needed_by: item.needed_by, image_file_id: item.image_file_id, released: !!item.released_at }} /> : null}
            {manage && !item.released_at && item.lines.every((l) => !l.released_at) ? <RemoveDialog projectId={id} kind="deliverable" id={item.id} name={item.title} /> : null}
            {manage && item.lines.some((l) => !l.released_at) ? <ReleaseDialog projectId={id} itemId={item.id} label="Release" preview={itemPreview} /> : null}
            {mySections.length > 0 ? <span data-dp-add><LineDialog projectId={id} itemId={item.id} sections={mySections} members={members} stock={stock} stockFailed={stockFailed} milestones={milestoneOptions} others={others("")} /></span> : null}
            {quickSections.length > 0 ? <QuickAddDialog projectId={id} itemId={item.id} sections={quickSections} members={members} milestones={milestoneOptions} activationOwner={item.owner_name} /> : null}
            {extras ? <DuplicateActivationDialog projectId={id} item={item} members={members} canManage={plan.can_manage} readOnly={readOnly} /> : null}
            {seqSection ? <SequenceDialog projectId={id} itemId={item.id} section={seqSection} members={members} milestones={milestoneOptions} activationOwner={item.owner_name} /> : null}
            {!readOnly ? <CorrectionDialog projectId={id} targetType="deliverable" targetId={item.id} about={`${item.key} ${item.title}`} label="Correction" /> : null}
          </div>
          {item.specs ? <p className="whitespace-pre-wrap break-words text-sm">{item.specs}</p> : null}
          {item.image_file_id ? <p className="text-sm">Reference image: <Link href={`${base}/documents`} className="font-medium underline underline-offset-2">{imageName.get(item.image_file_id) ?? "a project file"}</Link> <span className="text-muted-foreground">(in Files &amp; client plan)</span></p> : null}
          {extras && (item.lines.some((l) => l.section === "content") || extras.line_ext.some((x) => item.lines.some((l) => l.id === x.line_id))) ? (
            <LanguageTracks projectId={id} item={item} extras={extras} register={register} members={members} readOnly={readOnly} perm={plan} />
          ) : null}
          {extras ? (
            <div data-testid={`dp-files-${item.key}`}>
              <FileAttachments projectId={id} targetType="item" targetId={item.id} links={filesOf(extras, "item", item.id)} roles={["reference", "workshop_photo", "install_evidence"]} canEdit={manage || mySections.length > 0} readOnly={readOnly} files={fileChoices} />
            </div>
          ) : null}
          {extras && extras.inputs.some((i) => i.item_id === item.id) ? (
            <InputsPanel projectId={id} plan={plan} extras={extras} members={members} userId={userId} readOnly={readOnly} itemId={item.id} today={today} files={fileChoices}
              canAttach={manage || mySections.length > 0} />
          ) : null}
          {waitingFor.length > 0 ? (
            <p className="text-sm" data-testid={`dp-waiting-${item.key}`}>
              {waitingFor.map((d) => <OsBadge key={d.section} tone="amber" className="mr-1.5">Waiting for {d.name}: {DP_SECTION_LABELS[sectionFamily(d.section)]}</OsBadge>)}
            </p>
          ) : null}
          {sections.length === 0 ? <Muted>No requirements yet.<InfoHint label="requirements" className="ml-1">Add only the sections this {item.title} needs: a simple job may be hardware and site work alone.</InfoHint></Muted> : sections.map((s) => {
            const lines = item.lines.filter((l) => l.section === s);
            const reorder = editable(s) && lines.length > 1;
            return (
              <div key={s} data-testid={`dp-section-${item.key}-${s}`}>
                <h4 className="text-os-ui font-semibold text-muted-foreground">{DP_SECTION_LABELS[s]}{plan.delegations.find((d) => sectionFamily(d.section) === sectionFamily(s)) ? <span className="font-normal"> · defined by {plan.delegations.find((d) => sectionFamily(d.section) === sectionFamily(s))!.name}</span> : null}</h4>
                <div className={`mt-1 hidden border-b border-border pb-1 text-os-fine font-semibold text-muted-foreground md:grid md:grid-cols-[minmax(0,2.6fr)_minmax(0,1.7fr)_minmax(0,1.5fr)_minmax(0,1.5fr)_auto] md:gap-x-3 ${reorder ? "md:ml-16" : ""}`} aria-hidden>
                  <span>Requirement</span><span>{s === "hardware" ? "Supply / owner" : "Owner"}</span><span>Dates</span><span>Status</span><span className="md:w-[9.5rem] md:text-right">Actions</span>
                </div>
                <ReorderableLines projectId={id} itemId={item.id} sectionLabel={DP_SECTION_LABELS[s]} enabled={reorder} rows={lines.map((l) => ({ id: l.id, label: l.key, node: lineRow(item, l) }))} />
              </div>
            );
          })}
      </div>
    );
  };

  const itemById = new Map(plan.items.map((i) => [i.id, i]));
  const tracker = trackerRows(plan, { userId, today, readOnly, canAdd: mySections.length > 0, canRelease: manage, extras: extras ?? undefined }, imageName);
  // The row summaries are cheap; the full breakdown (forms and all) is drawn only for the Tracker view that shows it.
  const entries: TrackerEntry[] = view === "breakdown" ? tracker.map((row) => ({ row, detail: activationDetail(itemById.get(row.id)!) })) : [];

  const menuItem = "flex min-h-9 flex-col justify-center rounded px-2.5 py-1 text-sm hover:bg-muted focus-visible:bg-muted focus-visible:outline-none";
  const viewItem = (v: "breakdown" | "timeline" | "deliverables" | "sheet" | "inputs", label: string, purpose: string) => (
    <Link key={v} href={v === "breakdown" ? `${base}/delivery` : `${base}/delivery?view=${v}`} aria-current={view === v ? "page" : undefined} data-testid={`dp-view-${v}`} className={cn(menuItem, view === v && "bg-primary/10 font-medium")}>
      {label}<span className="text-os-fine font-normal text-muted-foreground">{purpose}</span>
    </Link>
  );
  const otherItem = (href: string, label: string, purpose: string, testId?: string) => (
    <Link key={href} href={href} data-testid={testId} className={menuItem}>{label}<span className="text-os-fine font-normal text-muted-foreground">{purpose}</span></Link>
  );
  // Every other way of seeing the same plan is one menu, each with what it is for, instead of a row of links and a sentence about them.
  const viewsMenu = (
    <DetailsMenu label="Views" icon={<Rows3 className="h-4 w-4" aria-hidden />} labelOnWide testId="dp-views-menu" panelLabel="Other views of this plan" width="w-72">
      {viewItem("breakdown", "Tracker", "One row per activation. The working view.")}
      {extras && mySections.length > 0 ? viewItem("sheet", "Sheet", "Type, paste and fill many rows at once. Same records as the Tracker.") : null}
      {extras ? viewItem("inputs", "Client inputs", "What we are waiting for, from whom, and who acts next.") : null}
      {viewItem("timeline", "Work schedule", SCHEDULE_PURPOSES.work)}
      {viewItem("deliverables", "Deliverables", "Expected outputs and their reviews.")}
      {otherItem(`${base}/plan?plan=site`, "Site schedule", SCHEDULE_PURPOSES.site, "dp-site-schedule-link")}
      {otherItem(`${base}/plan?plan=delivery`, "Delivery timeline", SCHEDULE_PURPOSES.delivery)}
      {otherItem(`${base}/plan?mode=calendar`, "Calendar", SCHEDULE_PURPOSES.calendar)}
    </DetailsMenu>
  );
  const excelMenu = (
    <DetailsMenu label="Excel" icon={<FileSpreadsheet className="h-4 w-4" aria-hidden />} labelOnWide testId="dp-excel-menu" panelLabel="Excel template, import and export">
      <a href={`/api/projects/${id}/delivery-plan/template`} className="flex min-h-9 items-center gap-2 rounded px-2.5 text-sm hover:bg-muted"><Download className="h-4 w-4" aria-hidden /> Download template</a>
      {mySections.length > 0 ? <Link href={`${base}/delivery/import`} className="flex min-h-9 items-center gap-2 rounded px-2.5 text-sm hover:bg-muted"><Upload className="h-4 w-4" aria-hidden /> Import Excel</Link> : null}
      {plan.items.length > 0 ? <a href={`/api/projects/${id}/delivery-plan/export`} className="flex min-h-9 items-center gap-2 rounded px-2.5 text-sm hover:bg-muted"><FileSpreadsheet className="h-4 w-4" aria-hidden /> Export Excel</a> : null}
    </DetailsMenu>
  );
  // One visually dominant action (Add), the release as a quieter button beside it, and the two menus. A closed project has neither button.
  const actions = (
    <>
      {manage ? <DeliverableDialog projectId={id} members={members} images={images} /> : null}
      {manage ? <ReleaseDialog projectId={id} label={drafts > 0 ? `Release plan (${drafts})` : "Release plan"} preview={preview} /> : null}
    </>
  );
  const menus = <>{viewsMenu}{excelMenu}</>;
  const trackerHelp = (
    <InfoHint label="the Tracker" testId="dp-help">
      <p>One row per technology or activation. Open a row to break it into what it needs, assign and schedule it, then release it.</p>
      <p className="mt-1.5">Work is entered once: Release creates the tasks and adds stock-matched hardware to the draft equipment request. Progress comes from those tasks and from Inventory, so it is never typed in twice. The bar under a status is the real share finished; a requirement that was only part sent counts the share sent.</p>
    </InfoHint>
  );
  const history = readOnly ? closedOverview(plan) : null;
  const needAttention = tracker.filter((r) => r.needsAttention).length;
  const VIEW_TITLES = { breakdown: "Tracker", timeline: "Work schedule", deliverables: "Deliverables", sheet: "Sheet", inputs: "Client inputs" } as const;

  return (
    <div className="os-tkpage space-y-3">
      {view !== "breakdown" ? (
        <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-2">
          <div className="flex min-w-0 items-center gap-3">
            <Link href={`${base}/delivery`} className="inline-flex min-h-9 items-center gap-1 text-sm font-medium text-muted-foreground hover:text-foreground" data-testid="dp-back-to-tracker"><ArrowLeft className="h-4 w-4" aria-hidden /> Tracker</Link>
            <h2 className="text-lg font-semibold" data-testid="dp-view-title">{VIEW_TITLES[view]}</h2>
          </div>
          <div className="flex flex-wrap items-center gap-x-1.5 gap-y-2">{actions}{menus}</div>
        </div>
      ) : null}
      {imagesFailed ? <Alert variant="warning" role="status">Could not load this project&apos;s image files, so a reference image cannot be chosen or named just now.</Alert> : null}
      {extrasFailed ? <Alert variant="warning" role="status" data-testid="dp-extras-failed">Could not load the languages, client inputs, handover links and attached files for this project. The rest of the Tracker is shown; try again in a moment.</Alert> : null}
      {extras && view === "breakdown" && (extras.scope.length > 0 || (plan.scope?.technologies ?? []).length > 0) ? (
        <HandoverLinks projectId={id} plan={plan} extras={extras} canManage={manage} readOnly={readOnly} />
      ) : null}

      {manage && pendingNames.length > 0 ? (
        <section aria-label="Bring in the accepted technologies" className="os-card space-y-2 border-primary/60 bg-primary/5 px-4 py-3 sm:px-5" data-testid="dp-scope-pending">
          <h3 className="text-base font-semibold">Next step: bring in the accepted technologies<InfoHint label="bringing in the accepted technologies" className="ml-1.5" testId="dp-seed-help">This is a manual step: accepting a handover does not add anything to the plan by itself. Pressing the button adds one row per technology with its quantity; doing it again never duplicates a row or overwrites what you have edited, and a row you remove stays removed.</InfoHint></h3>
          <p className="text-sm">The accepted handover lists {pendingNames.length} technolog{pendingNames.length === 1 ? "y" : "ies"} that {pendingNames.length === 1 ? "is" : "are"} not in the plan yet: {(scope?.pending ?? []).map((t) => `${t.name}${t.qty ? ` × ${t.qty}` : ""}`).join(", ")}.</p>
          <SeedScopeDialog projectId={id} names={pendingNames} />
        </section>
      ) : null}

      <PlanSummaryStrip projectId={id} summary={summary} manage={manage} canAdd={mySections.length > 0} readOnly={readOnly} releaseHint={releaseHint} activationsNeedingAttention={needAttention} history={history} />
      {readOnly ? (
        <p className="text-os-ui text-muted-foreground" data-testid="dp-closed">
          This project is {statusWord}: a read-only record. <Link href={`${base}/work`} className="font-medium text-foreground underline underline-offset-2">Completion and work</Link> · <Link href={`${base}/history`} className="font-medium text-foreground underline underline-offset-2">History</Link> · <Link href={`${base}/documents`} className="font-medium text-foreground underline underline-offset-2">Files</Link>
        </p>
      ) : null}

      <div className="os-tkpage space-y-4">
        <div className="os-tkpage min-w-0 space-y-4">
          {!readOnly && proposed.length > 0 ? (
            <Panel title={`Proposed changes to released work (${proposed.length})`} description="Nothing that was released changes until the Project Manager approves it."
              hint="An approved owner, date or milestone change is applied to the task through the existing task rules; if the task cannot take it, the requirement shows Task update pending. Booked equipment is changed on the Equipment tab.">
              <ul className="divide-y divide-border" data-testid="dp-proposed">
                {proposed.map((c) => (
                  <li key={c.id} className="space-y-2 py-3">
                    <p className="break-words text-sm font-medium">{changeTarget(c)}</p>
                    <ul className="list-disc pl-5 text-sm">{describeChange(c, nameOf, liveOf(c)).map((t) => <li key={t} className="break-words">{t}</li>)}</ul>
                    <p className="text-os-ui text-muted-foreground">Proposed by {c.proposed_by_name} · {formatDateTime(c.proposed_at)}{c.source === "excel" ? " · from an Excel import" : ""}{c.reason ? ` · Reason: ${c.reason}` : ""}</p>
                    {manage ? <DecideChange projectId={id} changeId={c.id} canDecide /> : c.proposed_by === userId && !readOnly ? <DecideChange projectId={id} changeId={c.id} canDecide={false} /> : <Muted>Waiting for the Project Manager&apos;s decision.</Muted>}
                  </li>
                ))}
              </ul>
            </Panel>
          ) : null}

          {!readOnly && openCorrections.length > 0 ? (
            <Panel title={`Corrections waiting for a decision (${openCorrections.length})`} description="A correction changes nothing by itself." hint="Raised by people on the project. Each goes to one lead; the Project Manager is told.">
              <ul className="divide-y divide-border" data-testid="dp-corrections">
                {openCorrections.map((c) => (
                  <li key={c.id} className="space-y-2 py-3">
                    <p className="break-words text-sm font-medium">{c.target_label}</p>
                    <p className="whitespace-pre-wrap break-words text-sm">{c.body}</p>
                    <p className="text-os-ui text-muted-foreground">Raised by {c.raised_by_name} · {formatDateTime(c.raised_at)} · sent to {c.routed_to_name ?? "the Project Manager"}</p>
                    {!readOnly && (plan.can_manage || c.routed_to === userId) ? <DecideCorrection projectId={id} correctionId={c.id} /> : <Muted>Waiting for {c.routed_to_name ?? "the Project Manager"}.</Muted>}
                  </li>
                ))}
              </ul>
            </Panel>
          ) : null}

          {view === "sheet" && extras ? (
            <SheetView projectId={id} plan={plan} extras={extras} userId={userId} readOnly={readOnly} members={members} stock={stock} today={today} filter={initialFilter} query={initialQuery} />
          ) : view === "inputs" && extras ? (
            <InputsPanel projectId={id} plan={plan} extras={extras} members={members} userId={userId} readOnly={readOnly} today={today} files={fileChoices}
              canAttach={manage || mySections.length > 0} />
          ) : view === "deliverables" ? (
            deliverablesSlot ?? <Muted>The deliverables register could not be shown.</Muted>
          ) : view === "timeline" ? (
            <PlanTimeline projectId={id} model={timelineModel(plan, today)} today={today} />
          ) : plan.items.length === 0 ? (
            // An empty plan has no list toolbar, so the same Add control and Excel menu are offered here (only to a person who may build the plan; a closed project has neither).
            <EmptyState icon={FileSpreadsheet} title="No technologies or activations yet"
              description={manage ? `${pendingNames.length > 0 ? "Bring in the accepted technologies above, or add the first activation here." : "Add the first activation here."} For a longer list, fill in the Excel template and import it.` : readOnly ? "This project is closed. Nothing was added to its plan." : "The Project Manager builds the plan. You will see the whole plan here."}
              action={manage ? <div className="flex flex-wrap items-center justify-center gap-2" data-testid="dp-empty-actions"><DeliverableDialog projectId={id} members={members} images={images} />{excelMenu}</div> : undefined} />
          ) : (
            <TrackerList projectId={id} entries={entries} initialFilter={initialFilter} initialQuery={initialQuery} openKey={openKey} actions={actions} menus={menus} help={trackerHelp} />
          )}

          {milestones.length > 0 ? <MilestonePanel projectId={id} milestones={milestones} /> : null}
        </div>

        {/* The accepted scope never takes a column from the table: a collapsed panel, open only while the plan has no activation to read it beside. */}
        {scope?.brief ? (
          <aside aria-label="Accepted scope" data-testid="dp-brief">
            <details className="os-card px-4 py-3" open={plan.items.length === 0 || undefined}>
              <summary className="cursor-pointer text-sm font-semibold">Accepted scope (brief){briefOnly ? <span className="font-normal text-muted-foreground"> · the handover has a brief only, with no list of technologies</span> : null}</summary>
              <p className="mt-2 whitespace-pre-wrap break-words text-sm">{scope.brief}</p>
            </details>
          </aside>
        ) : null}
      </div>

      {manage ? (
        <Panel title="Who defines each section" hint="Delegate a section to the person who should break it down: Engineering for hardware and integration, Content for assets and UI/UX, Programming for apps, the Site Lead for site work. They add and edit that section's requirements on every technology. You still resolve overlaps and release the work.">
          <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3" data-testid="dp-delegations">
            {DP_CURRENT_SECTIONS.map((s) => <DelegateForm key={s} projectId={id} section={s} current={plan.delegations.find((d) => d.section === s)?.user_id ?? null} members={members} />)}
            {DP_SECTIONS.filter((s) => !(DP_CURRENT_SECTIONS as readonly string[]).includes(s) && plan.delegations.some((d) => d.section === s)).map((s) => <DelegateForm key={s} projectId={id} section={s} current={plan.delegations.find((d) => d.section === s)?.user_id ?? null} members={members} />)}
          </div>
        </Panel>
      ) : plan.delegations.length > 0 ? (
        <Muted>Sections defined by: {plan.delegations.map((d) => `${DP_SECTION_LABELS[d.section]}: ${d.name}`).join(" · ")}. The Project Manager defines the rest and releases the work.</Muted>
      ) : null}

      {decidedCorrections.length + decidedChanges.length > 0 ? (
        <Panel title="Decisions" hint="The latest decided corrections and proposed changes, so the person who raised one can see what was decided and why.">
          <ul className="divide-y divide-border" data-testid="dp-decisions">
            {decidedCorrections.map((c) => (
              <li key={c.id} className="py-2.5 text-sm">
                <p className="break-words"><span className="font-medium">Correction {c.status}</span> · {c.target_label}</p>
                <p className="break-words text-os-ui text-muted-foreground">“{c.body}” · raised by {c.raised_by_name} · decided by {c.decided_by_name ?? "not recorded"}{c.decided_at ? `, ${formatDateTime(c.decided_at)}` : ""}{c.decision_note ? ` · ${c.decision_note}` : ""}</p>
              </li>
            ))}
            {decidedChanges.map((c) => (
              <li key={c.id} className="py-2.5 text-sm">
                <p className="break-words"><span className="font-medium">Change {c.status}</span> · {changeTarget(c)}</p>
                <p className="break-words text-os-ui text-muted-foreground">{describeChange(c, nameOf).join("; ")} · proposed by {c.proposed_by_name}{c.decided_by_name ? ` · decided by ${c.decided_by_name}${c.decided_at ? `, ${formatDateTime(c.decided_at)}` : ""}` : ""}{c.decision_note ? ` · ${c.decision_note}` : ""}</p>
              </li>
            ))}
          </ul>
        </Panel>
      ) : null}

      {!readOnly ? <p className="text-sm"><CorrectionDialog projectId={id} targetType="scope" about="the agreed scope" label="Raise a correction about the agreed scope" variant="outline" /> <span className="text-muted-foreground">A change to the agreed scope itself is proposed and decided under <Link href={`${base}/changes`} className="underline underline-offset-2">Feedback &amp; changes</Link>.</span></p> : null}
    </div>
  );
}
