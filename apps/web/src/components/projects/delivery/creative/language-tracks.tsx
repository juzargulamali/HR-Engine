"use client";

import { Fragment } from "react";
import { ActionForm, Field } from "@/components/sales/action-form";
import { LoadError } from "@/components/workspace/states";
import { OsBadge, type OsTone } from "@/components/os/pills";
import { Select } from "@/components/ui/select";
import { Textarea } from "@/components/ui/textarea";
import { formatDateTime } from "@/lib/projects/format";
import { addCreativeSequence, requestLanguageRevision, setItemLanguage, setLineLanguage, verifyLine } from "@/lib/actions/projectsLanguages";
import { CREATIVE_STAGES, FACT_KEYS, FACT_LABELS, languageTracks, revisionPlan, type CreativeRequirement, type Fact, type FactKey, type LanguageTrack } from "@/lib/projects/delivery-plan/creative";
import { canEditSection, type DeliveryPlan, type DpItem } from "@/lib/projects/delivery-plan/model";
import { LANGUAGES, LANGUAGE_LABELS, type Language, type OsExtras } from "@/lib/projects/delivery-plan/os";
import { reviewStateWord, type OutputVersion, type RegisterRow } from "@/lib/projects/phase2/model";
import { FormDialog, type Done } from "./form-dialog";

interface Option { id: string; name: string }
const FACT_TONE: Record<Fact["state"], OsTone> = { yes: "green", none: "quiet", unknown: "amber" };
const FACT_WORD: Record<Fact["state"], string> = { yes: "Yes", none: "No", unknown: "Unknown" };

/** One fact as a chip: the words say yes / no / unknown (unknown = could not be read, never "no"). */
export function FactChip({ k, fact }: { k: FactKey; fact: Fact }) {
  return (
    <span title={fact.text} data-testid={`fact-${k}`} data-state={fact.state}>
      <OsBadge tone={FACT_TONE[fact.state]} dot className="min-h-6">
        {FACT_LABELS[k]}: {FACT_WORD[fact.state]}
        <span className="sr-only"> ({fact.text})</span>
      </OsBadge>
    </span>
  );
}

function Versions({ row }: { row: RegisterRow }) {
  if (row.versions.length === 0) return <p className="text-os-ui text-muted-foreground">No version submitted yet.</p>;
  return (
    <ol className="space-y-1.5" aria-label="Output versions and decisions">
      {[...row.versions].sort((a, b) => b.version_no - a.version_no).map((v: OutputVersion) => (
        <li key={v.id} className="break-words text-os-ui" data-testid={`version-${v.version_no}`}>
          <span className="font-medium">Version {v.version_no}</span>: {reviewStateWord(v)}{v.is_current ? " (current)" : ""}. Submitted by {v.submitted_by_name ?? "someone"} on {formatDateTime(v.attached_at)}.
          {v.decided_at ? ` Decided by ${v.decided_by_name ?? "someone"} on ${formatDateTime(v.decided_at)}.` : ""}
          {v.approved_at ? ` Approved ${formatDateTime(v.approved_at)}.` : ""}
          {v.decision_note ? <span dir="auto" className="block text-muted-foreground">“{v.decision_note}”</span> : null}
        </li>
      ))}
    </ol>
  );
}

function TagLanguage({ projectId, req }: { projectId: string; req: CreativeRequirement }) {
  return (
    <ActionForm action={setLineLanguage} submitLabel="Set language" pendingLabel="Saving…" className="flex flex-wrap items-end gap-2">
      <input type="hidden" name="projectId" value={projectId} />
      <input type="hidden" name="lineId" value={req.line.id} />
      <input type="hidden" name="was" value={req.language ?? ""} />
      <div>
        <label htmlFor={`lang-${req.line.id}`} className="mb-1 block text-os-ui font-medium text-muted-foreground">Language of this requirement</label>
        <Select id={`lang-${req.line.id}`} name="language" defaultValue={req.language ?? ""} className="min-h-11 sm:min-h-0">
          <option value="">Not tagged</option>
          {LANGUAGES.map((l) => <option key={l} value={l}>{LANGUAGE_LABELS[l]}</option>)}
        </Select>
      </div>
    </ActionForm>
  );
}

type Perm = Pick<DeliveryPlan, "can_manage" | "my_sections">;

function VerifyControls({ projectId, req, canManage }: { projectId: string; req: CreativeRequirement; canManage: boolean }) {
  const verified = req.facts.verified.state === "yes";
  if (req.facts.verified.state === "unknown") return null;
  if (verified && !canManage) return null;   // only the Project Manager withdraws a verification (the database refuses anyone else)
  return verified ? (
    <FormDialog label="Withdraw verification" title="Withdraw verification" description="The requirement stays approved; only the verification is withdrawn.">
      {(done) => (
        <ActionForm action={verifyLine} submitLabel="Withdraw verification" variant="outline" onDone={(s) => done(s as Done)}>
          <input type="hidden" name="projectId" value={projectId} /><input type="hidden" name="lineId" value={req.line.id} /><input type="hidden" name="verified" value="false" />
          <Field label="Why (optional)" htmlFor={`vw-${req.line.id}`}><Textarea id={`vw-${req.line.id}`} name="note" rows={2} maxLength={500} /></Field>
        </ActionForm>
      )}
    </FormDialog>
  ) : (
    <FormDialog label="Mark verified (device test)" title="Mark verified (device test)" description="Verified is its own fact: it needs the work to be done and approved, and it is not the same as approved.">
      {(done) => (
        <ActionForm action={verifyLine} submitLabel="Mark verified" onDone={(s) => done(s as Done)}>
          <input type="hidden" name="projectId" value={projectId} /><input type="hidden" name="lineId" value={req.line.id} /><input type="hidden" name="verified" value="true" />
          <Field label="Note (for example the device and what was checked)" htmlFor={`vn-${req.line.id}`}><Textarea id={`vn-${req.line.id}`} name="note" rows={2} maxLength={500} dir="auto" /></Field>
        </ActionForm>
      )}
    </FormDialog>
  );
}

/** "Request <language> revision": the plan is the requirement's OWN task or version (see revisionPlan); no other language is involved. */
function RevisionControl({ projectId, req, language }: { projectId: string; req: CreativeRequirement; language: Language }) {
  const plan = revisionPlan(req);
  const L = LANGUAGE_LABELS[language];
  if (plan.kind === "unavailable" || plan.kind === "waiting") return <p className="text-os-ui text-muted-foreground" data-testid="revision-note">{plan.text}</p>;
  return (
    <FormDialog label={`Request ${L} revision`} title={`Request ${L} revision`} description={`${plan.text} Only the ${L} requirement changes; the other language keeps its state.`}>
      {(done) => (
        <ActionForm action={requestLanguageRevision} submitLabel={`Request ${L} revision`} onDone={(s) => done(s as Done)}>
          <input type="hidden" name="projectId" value={projectId} /><input type="hidden" name="lineId" value={req.line.id} /><input type="hidden" name="language" value={language} />
          <input type="hidden" name="path" value={plan.kind} /><input type="hidden" name="taskId" value={plan.taskId} />
          {plan.kind === "decide" ? <input type="hidden" name="versionId" value={plan.versionId} /> : null}
          <Field label="What needs changing (required)" htmlFor={`rv-${req.line.id}`}><Textarea id={`rv-${req.line.id}`} name="note" rows={3} maxLength={2000} required dir="auto" /></Field>
        </ActionForm>
      )}
    </FormDialog>
  );
}

function Requirement({ projectId, req, language, readOnly, perm }: { projectId: string; req: CreativeRequirement; language: Language | null; readOnly: boolean; perm: Perm }) {
  const may = !readOnly && canEditSection(perm, req.line.section);
  return (
    <li className="space-y-3 rounded-md border border-border p-3" data-testid={`req-${req.line.id}`}>
      <div className="min-w-0">
        <p className="break-words font-medium" dir="auto">{req.line.description}</p>
        {req.stage ? <p className="text-os-ui text-muted-foreground">Stage: {req.stage}</p> : null}
      </div>
      <div className="flex flex-wrap gap-1.5" role="list" aria-label="Where this requirement stands: five separate facts">
        {FACT_KEYS.map((k) => <span key={k} role="listitem"><FactChip k={k} fact={req.facts[k]} /></span>)}
      </div>
      {req.row ? <details className="text-os-ui"><summary className="min-h-11 cursor-pointer py-2 font-medium sm:min-h-0 sm:py-0">Output versions and decisions ({req.row.versions.length})</summary><div className="mt-2"><Versions row={req.row} /></div></details> : null}
      {may ? (
        <div className="flex flex-wrap items-end gap-2">
          {!req.line.released_at || perm.can_manage ? <TagLanguage projectId={projectId} req={req} /> : null}
          <VerifyControls projectId={projectId} req={req} canManage={perm.can_manage} />
          {language ? <RevisionControl projectId={projectId} req={req} language={language} /> : null}
        </div>
      ) : null}
    </li>
  );
}

function AddRequirements({ projectId, itemId, language, members }: { projectId: string; itemId: string; language: Language; members: Option[] }) {
  const L = LANGUAGE_LABELS[language];
  return (
    <FormDialog label={`Add ${L} requirements`} title={`Add ${L} requirements`} description="Creates a chain of requirements, each waiting for the one before, tagged with the language. Adding it again creates nothing twice." variant="default">
      {(done) => (
        <ActionForm action={addCreativeSequence} submitLabel={`Add ${L} requirements`} onDone={(s) => done(s as Done)}>
          <input type="hidden" name="projectId" value={projectId} /><input type="hidden" name="itemId" value={itemId} /><input type="hidden" name="language" value={language} />
          <fieldset className="space-y-1"><legend className="text-sm font-medium">Stages</legend>
            {CREATIVE_STAGES.map((s) => <label key={s} className="flex min-h-11 items-center gap-2 text-sm sm:min-h-0"><input type="checkbox" name="stage" value={s} defaultChecked />{s}</label>)}
          </fieldset>
          <Field label="Owner (optional)" htmlFor={`own-${language}`}>
            <Select id={`own-${language}`} name="ownerId" defaultValue=""><option value="">The activation&apos;s accountable owner</option>{members.map((m) => <option key={m.id} value={m.id}>{m.name}</option>)}</Select>
          </Field>
        </ActionForm>
      )}
    </FormDialog>
  );
}

function SetApplicable({ projectId, itemId, language, applicable, label }: { projectId: string; itemId: string; language: Language; applicable: boolean; label: string }) {
  return (
    <ActionForm action={setItemLanguage} submitLabel={label} variant="outline" className="inline-block">
      <input type="hidden" name="projectId" value={projectId} /><input type="hidden" name="itemId" value={itemId} /><input type="hidden" name="language" value={language} /><input type="hidden" name="applicable" value={String(applicable)} />
    </ActionForm>
  );
}

function Track({ projectId, item, track, members, readOnly, perm }: { projectId: string; item: DpItem; track: LanguageTrack; members: Option[]; readOnly: boolean; perm: Perm }) {
  const staff = perm.can_manage || perm.my_sections.length > 0;
  const L = LANGUAGE_LABELS[track.language];
  return (
    <section aria-labelledby={`lt-${item.id}-${track.language}`} className="space-y-3 rounded-lg border border-border p-3" data-testid={`track-${track.language}`} data-state={track.state}>
      <div className="flex flex-wrap items-center gap-2">
        <h4 id={`lt-${item.id}-${track.language}`} className="font-heading text-sm font-semibold">{L}</h4>
        <OsBadge tone={track.state === "work" ? "blue" : track.state === "na" ? "quiet" : "amber"} dot>{track.state === "work" ? "Has work" : track.state === "na" ? "Not applicable" : "Not decided yet"}</OsBadge>
      </div>
      {track.state === "work" ? (
        <ul className="space-y-3">{track.requirements.map((r) => <Requirement key={r.line.id} projectId={projectId} req={r} language={track.language} readOnly={readOnly} perm={perm} />)}</ul>
      ) : track.state === "na" ? (
        <div className="space-y-2">
          <p className="text-os-ui" data-testid="na-text">{L} is marked not applicable for this activation{track.na?.by ? ` by ${track.na.by}` : ""}{track.na?.at ? ` on ${formatDateTime(track.na.at)}` : ""}. It is a decision, not an empty list.</p>
          {!readOnly && staff ? <SetApplicable projectId={projectId} itemId={item.id} language={track.language} applicable label={`${L} applies again`} /> : null}
        </div>
      ) : (
        <div className="space-y-2">
          <p className="text-os-ui text-muted-foreground" data-testid="unset-text">Nobody has said yet whether {L} is needed here. Add its requirements, or mark it not applicable.</p>
          {!readOnly && staff ? <div className="flex flex-wrap gap-2"><AddRequirements projectId={projectId} itemId={item.id} language={track.language} members={members} /><SetApplicable projectId={projectId} itemId={item.id} language={track.language} applicable={false} label="Mark not applicable" /></div> : null}
        </div>
      )}
    </section>
  );
}

/**
 * One activation's English and Arabic creative work side by side. Each language is its own set of requirements (own task, output versions, decisions), so a revision in one never changes
 * the other. `register` null = the outputs could not be read (the chips then say Unknown); `extras` null = the language data could not be read (a load error, not an empty list).
 */
export function LanguageTracks({ projectId, item, extras, register, members, readOnly, perm }: { perm: Perm; projectId: string; item: DpItem; extras: OsExtras | null; register: readonly RegisterRow[] | null; members: Option[]; readOnly: boolean }) {
  const t = languageTracks(item, extras, register);
  if (t.unreadable) return <LoadError what="the language tracks" note="The English and Arabic requirements of this activation are not shown because they could not be read." />;
  return (
    <div className="space-y-3" data-testid={`language-tracks-${item.id}`}>
      <h3 className="font-heading text-sm font-semibold">Languages</h3>
      <div className="grid grid-cols-1 gap-3 lg:grid-cols-2">
        {t.tracks.map((tr) => <Fragment key={tr.language}><Track projectId={projectId} item={item} track={tr} members={members} readOnly={readOnly} perm={perm} /></Fragment>)}
      </div>
      {t.untagged.length > 0 ? (
        <section className="space-y-2" aria-label="Requirements without a language" data-testid="untagged">
          <p className="text-os-ui text-muted-foreground">These requirements are not tagged with a language yet.</p>
          <ul className="space-y-3">{t.untagged.map((r) => <Requirement key={r.line.id} projectId={projectId} req={r} language={null} readOnly={readOnly} perm={perm} />)}</ul>
        </section>
      ) : null}
    </div>
  );
}
