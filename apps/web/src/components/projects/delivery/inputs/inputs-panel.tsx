"use client";

import Link from "next/link";
import { ActionForm, Field } from "@/components/sales/action-form";
import { OsBadge, type OsTone } from "@/components/os/pills";
import { Input } from "@/components/ui/input";
import { Select } from "@/components/ui/select";
import { Textarea } from "@/components/ui/textarea";
import { formatDateTime, dateText } from "@/lib/projects/format";
import { addInputFeedback, decideInput, receiveInput, removeInput, saveInput } from "@/lib/actions/projectsInputs";
import { canReceive, canRemove, DECISION_LABELS, decisionNeedsNote, decisionsFor, inputMissing, neededOnOptions, neededOnText, neededOnValue, sortInputs, STALE_INPUT_MESSAGE, taskHref, type InputDecision } from "@/lib/projects/delivery-plan/inputs";
import type { DeliveryPlan } from "@/lib/projects/delivery-plan/model";
import { INPUT_STATUS_LABELS, RESPONSIBLE_LABELS, inputNext, type InputStatus, type OsExtras, type OsInput, type OsInputEvent } from "@/lib/projects/delivery-plan/os";
import { ClientKey, FormDialog, type Done } from "../creative/form-dialog";
import { useRouter } from "next/navigation";
import { useState, useTransition } from "react";
import { Alert } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { FileAttachments } from "../media/file-attachments";
import { FilePreviewDialog } from "../media/file-preview-dialog";
import { filesOf } from "@/lib/projects/delivery-plan/os";

interface Option { id: string; name: string }
const STATUS_TONE: Record<InputStatus, OsTone> = { requested: "amber", received: "blue", clarification: "amber", accepted: "green", rejected: "red", not_needed: "quiet" };
const EVENT_LABELS: Record<OsInputEvent["kind"], string> = { requested: "Requested", received: "Received", question: "Question", feedback: "Feedback", decision: "Decision", assignment: "Task assigned" };

function InputFields({ plan, members, input, itemId, defaultNeeded }: { plan: DeliveryPlan; members: Option[]; input?: OsInput; itemId?: string | null; defaultNeeded?: string }) {
  const needed = neededOnOptions(plan);
  const id = input?.id ?? "new";
  return (
    <>
      <Field label="What is needed" htmlFor={`in-title-${id}`}><Input id={`in-title-${id}`} name="title" required maxLength={200} defaultValue={input?.title ?? ""} dir="auto" placeholder="For example: Arabic logo, vector" className="min-h-11 sm:min-h-0" /></Field>
      <Field label="Needed on (activation or requirement)" htmlFor={`in-on-${id}`}>
        <Select id={`in-on-${id}`} name="neededOn" defaultValue={input ? neededOnValue(input) : defaultNeeded ?? (itemId ? `item:${itemId}` : "")} className="min-h-11 sm:min-h-0">
          <option value="">Not linked to an activation</option>
          {needed.map((o) => <option key={o.value} value={o.value}>{o.label}</option>)}
        </Select>
      </Field>
      <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
        <Field label="Destination (screen or component)" htmlFor={`in-dest-${id}`}><Input id={`in-dest-${id}`} name="destination" maxLength={200} defaultValue={input?.destination ?? ""} dir="auto" className="min-h-11 sm:min-h-0" /></Field>
        <Field label="Required format" htmlFor={`in-fmt-${id}`}><Input id={`in-fmt-${id}`} name="format" maxLength={200} defaultValue={input?.format ?? ""} dir="auto" className="min-h-11 sm:min-h-0" /></Field>
        <Field label="Who provides it" htmlFor={`in-kind-${id}`}>
          <Select id={`in-kind-${id}`} name="responsibleKind" defaultValue={input?.responsible_kind ?? "client"} className="min-h-11 sm:min-h-0">{(["client", "agency", "internal"] as const).map((k) => <option key={k} value={k}>{RESPONSIBLE_LABELS[k]}</option>)}</Select>
        </Field>
        <Field label="Organisation name" htmlFor={`in-org-${id}`}><Input id={`in-org-${id}`} name="responsibleOrg" maxLength={200} defaultValue={input?.responsible_org ?? ""} dir="auto" className="min-h-11 sm:min-h-0" /></Field>
        <Field label="Internal follow-up owner" htmlFor={`in-own-${id}`}>
          <Select id={`in-own-${id}`} name="followUpOwnerId" defaultValue={input?.follow_up_owner_id ?? ""} className="min-h-11 sm:min-h-0"><option value="">Not named yet</option>{members.map((m) => <option key={m.id} value={m.id}>{m.name}</option>)}</Select>
        </Field>
        <Field label="Deadline" htmlFor={`in-due-${id}`}><Input id={`in-due-${id}`} name="deadline" type="date" defaultValue={input?.deadline ?? ""} className="min-h-11 sm:min-h-0" /></Field>
      </div>
    </>
  );
}

const SAVED_FIRST = "Someone else saved this input first, so yours was not saved. What you typed is still here.";
type FormAction = React.ComponentProps<typeof ActionForm>["action"];

/** What is saved now, for the person whose own save was refused. */
function SavedNow({ input, plan, members }: { input: OsInput; plan: DeliveryPlan; members: Option[] }) {
  const rows: [string, string | null | undefined][] = [
    ["What is needed", input.title], ["Status", INPUT_STATUS_LABELS[input.status]], ["Needed on", neededOnText(input, plan)], ["Destination", input.destination], ["Required format", input.format],
    ["Who provides it", RESPONSIBLE_LABELS[input.responsible_kind]], ["Organisation name", input.responsible_org], ["Internal follow-up owner", members.find((m) => m.id === input.follow_up_owner_id)?.name ?? input.follow_up_owner_name],
    ["Deadline", input.deadline ? dateText(input.deadline) : null],
  ];
  return (
    <dl className="space-y-1 text-sm" data-testid="input-saved-now">
      {rows.map(([k, v]) => <div key={k} className="flex flex-wrap gap-x-2"><dt className="text-muted-foreground">{k}:</dt><dd className="min-w-0 break-words" dir="auto">{v || "Not set"}</dd></div>)}
    </dl>
  );
}

/**
 * A form that writes against the input's version. The version is the one on screen when the dialog opened, so a background refresh never moves it silently.
 * After a refusal because someone else saved first, the draft stays, saving is held, and the person reads what is saved now before choosing to save theirs.
 */
function VersionedForm({ action, input, plan, members, done, submitLabel, children }: { action: FormAction; input: OsInput; plan: DeliveryPlan; members: Option[]; done: (s: Done) => void; submitLabel: string; children: React.ReactNode }) {
  const router = useRouter();
  const [base, setBase] = useState(input.version);
  const [stale, setStale] = useState(false);
  const [asked, setAsked] = useState(false);
  const [loading, startLoading] = useTransition();
  const run: FormAction = async (prev, fd) => {
    const r = await action(prev, fd);
    const refused = r.error === STALE_INPUT_MESSAGE;
    setStale(refused); setAsked(false);
    return refused ? { ...r, error: SAVED_FIRST } : r;
  };
  const latest = asked && !loading && input.version !== base;
  return (
    <ActionForm action={run} submitLabel={submitLabel} disabled={stale} onDone={(s) => done(s as Done)}>
      <input type="hidden" name="expectedVersion" value={base} />
      {children}
      {stale ? (
        <Alert role="status" className="space-y-2">
          {latest ? (
            <>
              <p className="font-medium">Saved now, by someone else:</p>
              <SavedNow input={input} plan={plan} members={members} />
              <p className="text-sm">Change your text above if needed. To give up your changes, close this window.</p>
              <Button type="button" variant="outline" size="sm" className="min-h-11 sm:min-h-0" onClick={() => { setBase(input.version); setStale(false); }}>I have checked it, let me save</Button>
            </>
          ) : (
            <>
              {asked && !loading ? <p className="text-sm">The saved version has not loaded yet. Try again.</p> : null}
              <Button type="button" variant="outline" size="sm" className="min-h-11 sm:min-h-0" disabled={loading} onClick={() => { setAsked(true); startLoading(() => router.refresh()); }}>{loading ? "Loading…" : "Show the saved version"}</Button>
            </>
          )}
        </Alert>
      ) : null}
    </ActionForm>
  );
}

function RequestDialog({ projectId, plan, members, itemId }: { projectId: string; plan: DeliveryPlan; members: Option[]; itemId?: string | null }) {
  return (
    <FormDialog label="Request input" title="Request an input" description="Say what is needed, from whom, by when, and where it goes. Nothing is released by this." variant="default" dialogSize="wide" testId="input-request">
      {(done) => (
        <ActionForm action={saveInput} submitLabel="Request input" onDone={(s) => done(s as Done)}>
          <input type="hidden" name="projectId" value={projectId} /><ClientKey />
          <InputFields plan={plan} members={members} itemId={itemId} />
        </ActionForm>
      )}
    </FormDialog>
  );
}

function EditDialog({ projectId, plan, members, input }: { projectId: string; plan: DeliveryPlan; members: Option[]; input: OsInput }) {
  return (
    <FormDialog label="Edit" ariaLabel={`Edit ${input.title}`} title="Edit input" dialogSize="wide">
      {(done) => (
        <VersionedForm action={saveInput} input={input} plan={plan} members={members} done={done} submitLabel="Save">
          <input type="hidden" name="projectId" value={projectId} /><input type="hidden" name="inputId" value={input.id} />
          <InputFields plan={plan} members={members} input={input} />
        </VersionedForm>
      )}
    </FormDialog>
  );
}

function ReceiveDialog({ projectId, plan, members, input, files }: { projectId: string; plan: DeliveryPlan; members: Option[]; input: OsInput; files: { id: string; name: string }[] | null | undefined }) {
  return (
    <FormDialog label="Record received" ariaLabel={`Record received for ${input.title}`} title="Record what was received" description={`This becomes received version ${input.received_version + 1}.`}>
      {(done) => (
        <VersionedForm action={receiveInput} input={input} plan={plan} members={members} done={done} submitLabel="Record received">
          <input type="hidden" name="projectId" value={projectId} /><input type="hidden" name="inputId" value={input.id} /><ClientKey />
          {files === null ? <p role="alert" className="text-os-ui text-[hsl(var(--os-red))]">The project&apos;s files could not be loaded, so you cannot choose one here. You can still record what was received in words.</p> : files && files.length > 0 ? (
            <Field label="File that arrived (optional)" htmlFor={`rc-file-${input.id}`}>
              <Select id={`rc-file-${input.id}`} name="fileId" defaultValue="" className="min-h-11 sm:min-h-0"><option value="">No file chosen</option>{files.map((f) => <option key={f.id} value={f.id}>{f.name}</option>)}</Select>
            </Field>
          ) : null}
          <Field label="Note (what arrived, how)" htmlFor={`rc-note-${input.id}`} hint="A file or a note is needed."><Textarea id={`rc-note-${input.id}`} name="note" rows={3} maxLength={2000} dir="auto" /></Field>
        </VersionedForm>
      )}
    </FormDialog>
  );
}

function DecideForm({ projectId, plan, members, input, done }: { projectId: string; plan: DeliveryPlan; members: Option[]; input: OsInput; done: (s: Done) => void }) {
  const options = decisionsFor(input.status);
  const [decision, setDecision] = useState<InputDecision>(options[0]!);
  return (
    <VersionedForm action={decideInput} input={input} plan={plan} members={members} done={done} submitLabel="Save decision">
      <input type="hidden" name="projectId" value={projectId} /><input type="hidden" name="inputId" value={input.id} />
      <Field label="Decision" htmlFor={`dc-${input.id}`}>
        <Select id={`dc-${input.id}`} name="decision" value={decision} onChange={(e) => setDecision(e.target.value as InputDecision)} className="min-h-11 sm:min-h-0">{options.map((d) => <option key={d} value={d}>{DECISION_LABELS[d]}</option>)}</Select>
      </Field>
      <Field label={decision === "rejected" ? "What is wrong (required)" : decision === "clarification" ? "The question (required)" : "Note (optional)"} htmlFor={`dn-${input.id}`}>
        <Textarea id={`dn-${input.id}`} name="note" rows={3} maxLength={2000} dir="auto" required={decisionNeedsNote(decision)} />
      </Field>
    </VersionedForm>
  );
}

function FeedbackDialog({ projectId, plan, input }: { projectId: string; plan: DeliveryPlan; input: OsInput }) {
  const tasks = plan.items.flatMap((it) => it.lines.filter((l) => l.task).map((l) => ({ id: l.task!.id, name: `${it.title}: ${l.task!.title}` })));
  return (
    <FormDialog label="Add feedback" ariaLabel={`Add feedback to ${input.title}`} title="Add feedback" description="A dated line in this input's timeline. Choose an existing task if it led to one.">
      {(done) => (
        <ActionForm action={addInputFeedback} submitLabel="Add feedback" onDone={(s) => done(s as Done)}>
          <input type="hidden" name="projectId" value={projectId} /><input type="hidden" name="inputId" value={input.id} /><ClientKey />
          <Field label="Feedback" htmlFor={`fb-${input.id}`}><Textarea id={`fb-${input.id}`} name="body" rows={3} maxLength={2000} dir="auto" /></Field>
          <Field label="Task it led to (optional)" htmlFor={`fbt-${input.id}`}>
            <Select id={`fbt-${input.id}`} name="taskId" defaultValue="" className="min-h-11 sm:min-h-0"><option value="">No task</option>{tasks.map((t) => <option key={t.id} value={t.id}>{t.name}</option>)}</Select>
          </Field>
        </ActionForm>
      )}
    </FormDialog>
  );
}

function RemoveDialog({ projectId, input }: { projectId: string; input: OsInput }) {
  return (
    <FormDialog label="Remove" ariaLabel={`Remove ${input.title}`} title="Remove this input" description="Only possible while nothing has been received. Otherwise mark it not needed, so the history stays." variant="destructive">
      {(done) => (
        <ActionForm action={removeInput} submitLabel="Remove input" variant="destructive" onDone={(s) => done(s as Done)}>
          <input type="hidden" name="projectId" value={projectId} /><input type="hidden" name="inputId" value={input.id} />
          <p className="text-sm">Remove &ldquo;{input.title}&rdquo;?</p>
        </ActionForm>
      )}
    </FormDialog>
  );
}

/** The file that arrived with ONE received version, opened through the existing private preview (which checks access first). A version recorded with a note only shows none. */
function ReceiptFile({ projectId, event }: { projectId: string; event: OsInputEvent }) {
  const [open, setOpen] = useState(false);
  if (event.file_hidden) return <span className="block text-muted-foreground" data-testid="receipt-hidden">The file of this version is one you may not open.</span>;
  if (!event.file_id) return null;
  return (
    <span className="block">
      <button type="button" className="min-h-11 underline underline-offset-2 sm:min-h-0" onClick={() => setOpen(true)} aria-label={`Open the file received as version ${event.version_no ?? ""}`} data-testid={`receipt-file-${event.version_no ?? "x"}`}>Open the file of this version</button>
      {open ? <FilePreviewDialog projectId={projectId} target={{ fileId: event.file_id, label: `Received version ${event.version_no ?? ""}`, mime: null, kind: "file", size: null }} onClose={() => setOpen(false)} /> : null}
    </span>
  );
}

function InputCard({ p, input }: { p: Pick<Props, "projectId" | "plan" | "members" | "readOnly" | "today" | "canAttach" | "files" | "extras" | "userId">; input: OsInput }) {
  const next = inputNext(input, p.today);
  const missing = inputMissing(input);
  const org = input.responsible_org?.trim() ? `${RESPONSIBLE_LABELS[input.responsible_kind]}: ${input.responsible_org}` : RESPONSIBLE_LABELS[input.responsible_kind];
  const events = [...input.events].sort((a, b) => b.at.localeCompare(a.at));
  // The same rule the database applies: the Project Manager or a section delegate may do everything; the named follow-up owner may only record receipt and feedback on THIS input; anyone else only reads.
  const staff = !p.readOnly && (p.plan.can_manage || p.plan.my_sections.length > 0);
  const owner = !p.readOnly && !!input.follow_up_owner_id && input.follow_up_owner_id === p.userId;
  const edit = staff || owner;
  return (
    <li className="space-y-3 rounded-lg border border-border p-3 sm:p-4" data-testid={`input-${input.id}`} data-late={next.late ? "true" : "false"}>
      <div className="flex flex-wrap items-center gap-2">
        <h4 className="min-w-0 break-words font-heading text-sm font-semibold" dir="auto">{input.title}</h4>
        <OsBadge tone={STATUS_TONE[input.status]} dot>{INPUT_STATUS_LABELS[input.status]}</OsBadge>
        {next.late ? <OsBadge tone="red" dot>Late</OsBadge> : null}
      </div>
      <dl className="grid grid-cols-1 gap-x-4 gap-y-1 text-os-ui sm:grid-cols-2">
        <div><dt className="inline text-muted-foreground">Needed on: </dt><dd className="inline break-words" dir="auto">{neededOnText(input, p.plan)}</dd></div>
        <div><dt className="inline text-muted-foreground">Destination: </dt><dd className="inline break-words" dir="auto">{input.destination ?? "Not set"}</dd></div>
        <div><dt className="inline text-muted-foreground">Required format: </dt><dd className="inline break-words" dir="auto">{input.format ?? "Not set"}</dd></div>
        <div><dt className="inline text-muted-foreground">Responsible: </dt><dd className="inline break-words" dir="auto">{org}</dd></div>
        <div><dt className="inline text-muted-foreground">Follow-up owner: </dt><dd className="inline break-words">{input.follow_up_owner_name ?? "Not named"}</dd></div>
        <div><dt className="inline text-muted-foreground">Deadline: </dt><dd className="inline">{dateText(input.deadline)}</dd></div>
        <div><dt className="inline text-muted-foreground">Received: </dt><dd className="inline">{input.received_version > 0 ? `version ${input.received_version}${input.received_at ? `, ${formatDateTime(input.received_at)}` : ""}` : "Nothing yet"}{input.received_file_hidden ? " (the file is one you may not open)" : ""}</dd></div>
        {input.outstanding_question ? <div className="sm:col-span-2"><dt className="inline text-muted-foreground">Outstanding question: </dt><dd className="inline break-words" dir="auto">{input.outstanding_question}</dd></div> : null}
        <div className="sm:col-span-2"><dt className="inline text-muted-foreground">Resulting task: </dt><dd className="inline">{input.assigned_task_id ? <Link href={taskHref(p.projectId, input.assigned_task_id)} className="font-medium underline underline-offset-2">Open the task</Link> : "None yet"}</dd></div>
      </dl>
      <div className="rounded-md bg-muted/50 p-2 text-os-ui" data-testid="input-next">
        <p><span className="font-medium">Who acts next: </span>{next.who ? next.who : "No one"}.</p>
        <p data-testid="input-next-action">{next.action}</p>
        {missing.length > 0 ? <p data-testid="input-missing"><span className="font-medium">Missing: </span>{missing.join("; ")}.</p> : null}
      </div>
      {p.canAttach !== undefined ? <div><FileAttachments taskId={input.assigned_task_id} projectId={p.projectId} targetType="input" targetId={input.id} links={filesOf(p.extras, "input", input.id)} roles={["reference"]} canEdit={p.canAttach} readOnly={p.readOnly} files={p.files ?? null} /></div> : null}
      <div>
        <h5 className="mb-1 text-os-ui font-medium text-muted-foreground">Timeline</h5>
        {events.length === 0 ? <p className="text-os-ui text-muted-foreground">No events yet.</p> : (
          <ol className="space-y-1" aria-label={`Timeline of ${input.title}`}>
            {events.map((e) => (
              <li key={e.id} className="break-words text-os-ui"><span className="font-medium">{EVENT_LABELS[e.kind]}</span>{e.version_no ? ` (version ${e.version_no})` : ""} · {formatDateTime(e.at)}{e.by_name ? ` · ${e.by_name}` : ""}{e.body ? <span dir="auto" className="block text-muted-foreground">{e.body}</span> : null}{e.task_id ? <Link href={taskHref(p.projectId, e.task_id)} className="underline underline-offset-2">Open the task</Link> : null}{e.kind === "received" ? <ReceiptFile projectId={p.projectId} event={e} /> : null}</li>
            ))}
          </ol>
        )}
      </div>
      {edit ? (
        <div className="flex flex-wrap gap-2">
          {canReceive(input) && (staff || owner) ? <ReceiveDialog projectId={p.projectId} plan={p.plan} members={p.members} input={input} files={p.files?.filter((f) => f.kind !== "cloud")} /> : null}
          {staff ? <FormDialog label="Decide" ariaLabel={`Decide ${input.title}`} title="Decide this input" description={input.status === "received" ? `Version ${input.received_version} is waiting for a decision.` : undefined}>
            {(done) => <DecideForm projectId={p.projectId} plan={p.plan} members={p.members} input={input} done={done} />}
          </FormDialog> : null}
          <FeedbackDialog projectId={p.projectId} plan={p.plan} input={input} />
          {staff ? <EditDialog projectId={p.projectId} plan={p.plan} members={p.members} input={input} /> : null}
          {staff && canRemove(input) && p.plan.can_manage ? <RemoveDialog projectId={p.projectId} input={input} /> : null}
        </div>
      ) : null}
    </li>
  );
}

interface Props {
  projectId: string; plan: DeliveryPlan; extras: OsExtras; members: Option[]; userId: string; readOnly: boolean;
  /** When set, only that activation's inputs. */
  itemId?: string | null; today: string;
  /** Files the person may choose as "what arrived": null = could not be loaded (said so), undefined = none offered. */
  files?: { id: string; name: string; kind: "link" | "file" | "cloud" }[] | null;
  /** Whether this person may attach files to an input (the file control is drawn inside each input). */
  canAttach?: boolean;
}

/**
 * Client input tracking: one record per input from the request to the decision. Late inputs first, then open, then closed; each says what is missing and who acts next.
 * Staff only (inside the project's own access). The database decides who may write; `readOnly` only hides the controls.
 */
export function InputsPanel({ projectId, plan, extras, members, userId, readOnly, itemId = null, today, files, canAttach }: Props) {
  const all = itemId ? extras.inputs.filter((i) => i.item_id === itemId) : extras.inputs;
  const inputs = sortInputs(all, today);
  const late = inputs.filter((i) => inputNext(i, today).late).length;
  return (
    <section className="space-y-3" aria-label="Inputs" data-testid="inputs-panel">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h3 className="font-heading text-sm font-semibold">Inputs ({inputs.length}){late > 0 ? <span className="ml-2 text-[hsl(var(--os-red))]" data-testid="inputs-late">{late} late</span> : null}</h3>
        {!readOnly && (plan.can_manage || plan.my_sections.length > 0) ? <RequestDialog projectId={projectId} plan={plan} members={members} itemId={itemId} /> : null}
      </div>
      {inputs.length === 0 ? <p className="text-os-ui text-muted-foreground" data-testid="inputs-empty">{itemId ? "No input has been requested for this activation." : "No input has been requested on this project."}</p> : (
        <ul className="space-y-3">{inputs.map((i) => <InputCard key={i.id} p={{ projectId, plan, members, readOnly, today, canAttach, files, extras, userId }} input={i} />)}</ul>
      )}
    </section>
  );
}
