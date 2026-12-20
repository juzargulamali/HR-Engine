import Link from "next/link";
import { notFound } from "next/navigation";
import { ArrowLeft, CheckCircle2, Circle } from "lucide-react";
import { Alert } from "@/components/ui/alert";
import { Badge } from "@/components/ui/badge";
import { InfoHint } from "@/components/ui/info-hint";
import { LoadError } from "@/components/workspace/states";
import { SalesCompanyMemory } from "@/components/sales/company-memory";
import { AvailabilityBadge, StageBadge } from "@/components/sales/badges";
import { formatDate, formatDateTime, formatMoney } from "@/components/sales/format";
import { displayNameFor, getCrmContext } from "@/lib/crm/context";
import { loadOpportunityDetailResult } from "@/lib/crm/data";
import { loadEditionLabel } from "@/lib/crm/events/data";
import { createClient } from "@/lib/supabase/server";
import { HANDOVER_REOPENED_NOTICE } from "../closure-helpers";
import { ContactsPanel } from "../contacts-panel";
import { buildHandoverPackage, dateRangeText, fileDisplayName, HANDOVER_STATUS_LABELS } from "../helpers";
import { Fact, Muted, Panel } from "../parts";
import { EventFact } from "../event-fact";
import { Suspense } from "react";
import { suggestSiteTimezone } from "@/lib/projects/site-timezone";
import { buildOppView } from "../view";
import { HandoverProcess } from "@/components/projects/handover-process";
import { HandoverForm } from "./handover-form";
import { loadProjectHandover, ProjectHandoverPanel } from "./project-handover";
import { loadHandoverInputs, loadOfferableFiles } from "@/lib/projects/handover-inputs-data";
import { HandoverInputsChooser } from "@/components/projects/handover-inputs-list";

export const metadata = { title: "Handover" };

export default async function HandoverPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const ctx = await getCrmContext();
  if (!ctx) return null;
  const result = await loadOpportunityDetailResult(ctx, id);
  if (result.kind === "not_found") notFound();
  // The handover page is built from the enquiry: when it could not be read nothing is shown or offered (no save, no submit). Not "not found", not "no access".
  if (result.kind !== "ok") {
    return (
      <div className="space-y-5">
        <Link href={`/sales/opportunities/${id}`} className="inline-flex items-center gap-1 in-[.os-signature]:pointer-coarse:min-h-[40px] text-sm text-muted-foreground hover:text-foreground">
          <ArrowLeft className="h-3.5 w-3.5" aria-hidden /> Back to the enquiry
        </Link>
        <h1 className="text-2xl font-semibold">Handover package</h1>
        {result.kind === "denied"
          ? <Alert variant="destructive" role="alert">You do not have access to this enquiry, so its handover cannot be shown.</Alert>
          : <LoadError what="this enquiry" retryHref={`/sales/opportunities/${id}/handover`} note="The handover cannot be prepared or submitted from here until it loads. Nothing was changed." />}
      </div>
    );
  }
  const { detail, failed } = result;
  const view = buildOppView(ctx, detail, failed);
  const { opp, canEdit } = view;
  const retry = `/sales/opportunities/${opp.id}/handover`;
  const back = (
    <Link href={`/sales/opportunities/${opp.id}`} className="inline-flex items-center gap-1 in-[.os-signature]:pointer-coarse:min-h-[40px] text-sm text-muted-foreground hover:text-foreground">
      <ArrowLeft className="h-3.5 w-3.5" aria-hidden /> Back to {opp.reference}
    </Link>
  );

  if (!view.isWon) {
    // A handover that was prepared before the opportunity was reopened is kept exactly as it was: explain, show it read-only, never redo it.
    const kept = failed.has("handover") ? null : detail.handover;
    const keptPm = kept?.pm_user_id ? ctx.personName(kept.pm_user_id) : null;
    return (
      <div className="space-y-5">
        {back}
        <h1 className="text-2xl font-semibold">Handover package</h1>
        {kept ? (
          <>
            <Alert variant="warning" role="status">
              <p>{HANDOVER_REOPENED_NOTICE}</p>
              <p className="mt-1">{opp.reference} is currently <StageBadge stage={opp.stage} />. A handover package can only be prepared or changed while it is Won.</p>
            </Alert>
            <Panel
              title="Handover record, kept as it was"
              description={kept.prepared_at ? `Prepared ${formatDateTime(kept.prepared_at)}${kept.prepared_by ? ` by ${ctx.personName(kept.prepared_by)}` : ""}.${kept.handed_over_at ? ` Handed over ${formatDateTime(kept.handed_over_at)}.` : ""}` : "It was never marked ready."}
            >
              <dl className="grid gap-3 sm:grid-cols-3">
                <Fact label="Status when it was left">{HANDOVER_STATUS_LABELS[kept.status] ?? kept.status}</Fact>
                <Fact label="Project Manager">{kept.pm_user_id ? (keptPm && keptPm !== "Unknown" ? keptPm : "Chosen (name not available to you)") : "Not chosen"}</Fact>
                <Fact label="Notes">{kept.notes ?? "None"}</Fact>
              </dl>
              <p className="mt-3 text-sm text-muted-foreground">This is only the record of who and what was chosen. The rest of the package is built from the opportunity when it is Won again.</p>
            </Panel>
          </>
        ) : (
          <Alert role="status">
            A handover package can only be prepared once the opportunity is Won, with a purchase order or authorised email on record. {opp.reference} is currently <StageBadge stage={opp.stage} />.
          </Alert>
        )}
        {failed.has("handover") ? <LoadError what="the earlier handover record" retryHref={retry} note="If one was prepared before this enquiry was reopened it cannot be shown until it loads." /> : null}
      </div>
    );
  }

  const projectHandover = await loadProjectHandover(opp.id);
  // The Sales-side Project Manager and status form is only the working route when Projects & Tasks is not installed. Otherwise the one
  // process below is the route and the Project Manager is named on Projects, Handovers, so the directory is not needed here.
  // Project Managers are any active staff (not only Sales users): read through the directory function, names only for non-founders.
  let staff: { id: string; name: string }[] = [];
  let staffFailed = false;
  if (canEdit && !projectHandover.installed) {
    const supabase = await createClient();
    const { data, error: staffError } = await supabase.rpc("crm_staff_directory");
    staffFailed = !!staffError;
    staff = (data ?? []).map((p) => ({ id: p.user_id, name: displayNameFor(p) }));
  }
  const handoverFailed = failed.has("handover");
  const packageFailed = failed.has("proposals") || failed.has("files") || failed.has("contacts");
  const handover = handoverFailed ? null : detail.handover;
  const pmId = handover?.pm_user_id ?? null;
  const pmName = pmId ? (staff.find((p) => p.id === pmId)?.name ?? ctx.personName(pmId)) : null;
  const status = handover?.status ?? "draft";
  // Keep the currently chosen Project Manager selectable even if the directory did not return them.
  const people = pmId && !staff.some((p) => p.id === pmId) ? [...staff, { id: pmId, name: pmName ?? "Former colleague" }] : staff;

  // A NEW brief suggests the site's time zone from the enquiry's location, then the company's country (not always Dubai). A saved brief keeps its own.
  const suggestion = suggestSiteTimezone({ location: opp.location, countryCode: ctx.companies.find((c) => c.id === opp.company_id)?.countryCode });
  const pkg = buildHandoverPackage({ opp, proposals: detail.proposals, files: detail.files, contactCount: detail.contacts.length, availability: detail.item.availability });
  const latestSent = detail.proposals.find((p) => p.status === "sent");
  const show = dateRangeText(opp.event_start, opp.event_end, formatDate);
  // The Project Manager cannot read the event edition: events are Sales data (readable only with a Sales grant) and no Projects screen shows them. So a NEW brief
  // starts with the edition written into "Notes for the Project Manager", which the PM does read. It is a suggestion in a field Sales reviews, edits or removes
  // before saving; a saved brief keeps its own notes. If the edition cannot be read nothing is written (never a guess).
  const edition = opp.event_edition_id ? await loadEditionLabel(opp.event_edition_id).catch(() => null) : null;
  const editionNote = edition ? `Event / Exhibition: ${edition.label}. The dates in this brief are this enquiry's own.` : "";
  const zoho = detail.zoho;
  const earlierRecord = !!handover && (status !== "draft" || !!pmId || !!(handover.notes ?? "").trim());
  // Only used when Projects & Tasks is not installed in this environment (the older, Sales-side record is then the only handover there is).
  const usesProjects = projectHandover.installed && !projectHandover.failed;
  const steps = [
    { label: "Commercially won", done: true, detail: `${pkg.evidenceLabel ?? "Evidence"} ${pkg.evidenceReference ?? ""}, dated ${formatDate(pkg.evidenceDate)}` },
    { label: "Handover package", done: !handoverFailed && status !== "draft", detail: handoverFailed ? "Could not load" : (HANDOVER_STATUS_LABELS[status] ?? status) },
  ];

  return (
    <div className="space-y-5">
      {/* The enquiry's company is the context here, so the next Sales page opens in it. */}
      <SalesCompanyMemory companyId={opp.company_id} />
      <header className="space-y-2">
        {back}
        <div>
          <p className="text-sm text-muted-foreground">{opp.reference} · {detail.item.companyName} · Handover package</p>
          <h1 className="mt-1 break-words text-2xl font-semibold">{opp.title}</h1>
          <p className="mt-1 text-sm text-muted-foreground">Everything the Project Manager needs to start, taken from the opportunity as it stands. It is a summary of agreed facts, not a project.</p>
        </div>
        {projectHandover.installed ? (
          <p className="text-sm text-muted-foreground">One process: prepare the delivery brief, submit it, a founder or Operations Manager assigns the Project Manager, and the Project Manager accepts it, which creates the project. Commercially won: {pkg.evidenceLabel ?? "evidence"} {pkg.evidenceReference ?? ""}, dated {formatDate(pkg.evidenceDate)}.</p>
        ) : (
          <Alert role="status">Projects &amp; Tasks is not installed in this environment, so only the Sales-side package below can be recorded here.</Alert>
        )}
      </header>

      {projectHandover.installed && projectHandover.failed ? null : projectHandover.installed ? (
        <HandoverProcess status={projectHandover.status?.status ?? null} />
      ) : (
        <ol className="grid gap-3 sm:grid-cols-2" aria-label="Handover progress">
          {steps.map((s) => (
            <li key={s.label} className="flex gap-2.5 rounded-lg border border-border bg-card px-4 py-3">
              {s.done ? <CheckCircle2 className="mt-0.5 h-4 w-4 flex-none text-success" aria-hidden /> : <Circle className="mt-0.5 h-4 w-4 flex-none text-muted-foreground" aria-hidden />}
              <div className="min-w-0">
                <p className="text-sm font-medium">{s.label} <span className="font-normal text-muted-foreground">· {s.done ? "Done" : "Not yet"}</span></p>
                <p className="break-words text-sm text-muted-foreground">{s.detail}</p>
              </div>
            </li>
          ))}
        </ol>
      )}

      {/* With Projects & Tasks installed the enquiry's open points are listed in "Needs attention" of the readiness block below (one place, and it says they do not block submitting). */}
      {packageFailed ? (
        <LoadError what="the checklist of gaps" retryHref={retry} note="The proposals, files or contacts it is built from could not be read, so it is not shown as complete or as having no gaps." />
      ) : pkg.gaps.length > 0 && !usesProjects ? (
        <Alert variant="warning">
          <p className="font-medium">{pkg.gaps.length} {pkg.gaps.length === 1 ? "gap" : "gaps"} to resolve before this is complete</p>
          <ul className="mt-1 list-disc space-y-0.5 pl-5">{pkg.gaps.map((g) => <li key={g}>{g}</li>)}</ul>
        </Alert>
      ) : null}

      {!projectHandover.installed ? (
        <Panel
          title="Project Manager and status"
          description={handover?.prepared_at ? `Prepared ${formatDateTime(handover.prepared_at)}${handover.prepared_by ? ` by ${ctx.personName(handover.prepared_by)}` : ""}.${handover.handed_over_at ? ` Handed over ${formatDateTime(handover.handed_over_at)}.` : ""}` : "Not marked ready yet."}
        >
          {handoverFailed ? (
            <LoadError what="the Sales-side handover record" retryHref={retry} note="The Project Manager and status cannot be changed until it loads." />
          ) : canEdit && staffFailed ? (
            // The form's Project Manager choice comes from the directory: withheld rather than offered with nobody to choose, and the chosen name is not guessed.
            <LoadError what="the staff names" retryHref={`/sales/opportunities/${opp.id}/handover`} note="The Project Manager cannot be chosen until they load." />
          ) : canEdit ? (
            <HandoverForm key={handover?.updated_at ?? "new"} opportunityId={opp.id} status={status} pmUserId={pmId} notes={handover?.notes ?? null} people={people} />
          ) : (
            <dl className="grid gap-3 sm:grid-cols-3">
              <Fact label="Project Manager">{pmName ?? "Not chosen yet"}</Fact>
              <Fact label="Status">{HANDOVER_STATUS_LABELS[status] ?? status}</Fact>
              <Fact label="Notes">{handover?.notes ?? "None"}</Fact>
            </dl>
          )}
          {!canEdit ? <p className="mt-3 text-sm text-muted-foreground">Only the owner ({view.ownerName}) or a founder can change this.</p> : null}
        </Panel>
      ) : null}

      <ProjectHandoverPanel
        state={projectHandover}
        opportunityId={opp.id}
        canEdit={canEdit}
        personName={(id) => (id ? ctx.personName(id) : "Unknown")}
        facts={{
          edition: edition?.label ?? null, contactCount: failed.has("contacts") ? null : detail.contacts.length, salesGaps: packageFailed ? [] : pkg.gaps,
          clientName: detail.item.client?.name ?? null, agencyName: detail.item.agency?.name ?? null,
          contacts: failed.has("contacts") ? null : detail.contacts.map((c) => ({ id: c.contact.id, name: c.contact.name, roleTitle: c.contact.role_title ?? c.role ?? null, organisation: c.organisation?.name ?? null })),
        }}
        defaults={{
          title: opp.title, clientName: "", location: opp.location ?? "", siteTimezone: suggestion.zone, siteTimezoneNote: suggestion.because, installStart: opp.install_start ?? "", eventStart: opp.event_start ?? "",
          eventEnd: opp.event_end ?? "", scope: opp.scope ?? "", exclusions: opp.exclusions ?? "", notes: editionNote, technologies: opp.technologies, risks: opp.risks,
        }}
      />

      {projectHandover.installed && projectHandover.row && !projectHandover.failed ? <HandoverInputsSection opportunityId={opp.id} handoverId={projectHandover.row.id} canAct={canEdit} status={projectHandover.row.status} pm={projectHandover.row.pm_user_id ? ctx.personName(projectHandover.row.pm_user_id) : null} retry={retry} /> : null}

      {projectHandover.installed && handoverFailed ? <LoadError what="the earlier Sales-side handover record" retryHref={retry} /> : null}

      {projectHandover.installed && earlierRecord ? (
        <details className="rounded-lg border border-border bg-card px-4 py-3">
          <summary className="cursor-pointer text-sm font-medium">Earlier Sales-side handover record (kept for history)</summary>
          <div className="mt-3 space-y-3">
            <p className="text-sm text-muted-foreground">
              This is the older Sales-side note, kept exactly as it was and no longer edited. The Project Manager is named, and the project is created, through the process above.
              {handover?.prepared_at ? ` Prepared ${formatDateTime(handover.prepared_at)}${handover.prepared_by ? ` by ${ctx.personName(handover.prepared_by)}` : ""}.` : ""}{handover?.handed_over_at ? ` Marked handed over ${formatDateTime(handover.handed_over_at)}.` : ""}
            </p>
            <dl className="grid gap-3 sm:grid-cols-3">
              <Fact label="Project Manager then chosen">{pmName ?? "Not chosen"}</Fact>
              <Fact label="Status then">{HANDOVER_STATUS_LABELS[status] ?? status}</Fact>
              <Fact label="Notes">{handover?.notes ?? "None"}</Fact>
            </dl>
          </div>
        </details>
      ) : null}

      {/* Everything below is the enquiry as Sales holds it today. It is NOT what the Project Manager receives: that is the brief above. */}
      <div>
        <h2 className="flex items-center gap-1 font-heading text-lg font-semibold">On the enquiry now (Sales only)
          <InfoHint label="the Sales record">
            <p>The enquiry&apos;s current facts, for you to check the brief against. The Project Manager does not see this section: prices, payment terms, proposals, files and contacts stay in Sales &amp; CRM.</p>
            <p className="mt-1.5">Changing the enquiry does not change a brief that is already saved. Edit the brief above if the Project Manager needs the change.</p>
          </InfoHint>
        </h2>
      </div>
      <div className="grid gap-6 md:grid-cols-2">
        <Panel title="Accepted scope">
          {pkg.scope ? <p className="whitespace-pre-wrap break-words text-sm">{pkg.scope}</p> : <Muted>Not written down.</Muted>}
          <h3 className="mb-1 mt-4 text-os-ui font-semibold uppercase tracking-wide text-muted-foreground">Exclusions</h3>
          {pkg.exclusions ? <p className="whitespace-pre-wrap break-words text-sm">{pkg.exclusions}</p> : <Muted>None recorded.</Muted>}
        </Panel>
        <Panel title="Accepted proposal">
          {failed.has("proposals") || failed.has("files") ? <LoadError what="the proposal versions" retryHref={retry} note="Whether one was accepted is not known until they load." /> : pkg.acceptedProposal ? (
            <div className="space-y-1 text-sm">
              <p className="font-medium">Version {pkg.acceptedProposal.version} <Badge variant="success">Accepted</Badge></p>
              {pkg.acceptedProposal.sent_on ? <p className="text-sm text-muted-foreground">Sent {formatDate(pkg.acceptedProposal.sent_on)}</p> : null}
              {pkg.acceptedProposal.note ? <p className="break-words">{pkg.acceptedProposal.note}</p> : null}
              <p className="break-words text-sm text-muted-foreground">{pkg.acceptedProposalFile ? `Document: ${fileDisplayName(pkg.acceptedProposalFile)}` : "No document linked to this version."}</p>
            </div>
          ) : (
            <Muted>No proposal is recorded as accepted.{latestSent ? ` The latest sent is version ${latestSent.version} (${formatDate(latestSent.sent_on)}); it was not recorded as accepted.` : ""}</Muted>
          )}
          {/* What the client was sent is stated exactly as recorded. An estimate recorded as sent is never presented as the accepted document: acceptance is its own record. */}
          {failed.has("estimateSends") ? <p role="alert" className="mt-3 text-sm text-destructive">Could not load which estimates were recorded as sent.</p> : detail.estimateSends.length > 0 ? (
            <div className="mt-3 border-t border-border pt-3 text-sm">
              <p className="font-medium">Estimates recorded as sent to the client</p>
              <ul className="mt-1 space-y-1">
                {detail.estimateSends.map((s) => (
                  <li key={s.id}><Link href={`/sales/opportunities/${opp.id}/quotations/${s.proposal_id}`} className="underline-offset-2 hover:underline">{s.reference} · revision {s.revision}</Link>, sent {formatDate(s.sent_on)}</li>
                ))}
              </ul>
              <p className="mt-1 text-muted-foreground">Recorded as sent, not as accepted. Which revision the client agreed to is what the confirmation of the win and the scope below say.</p>
            </div>
          ) : null}
        </Panel>
        <Panel title="Confirmation of the win">
          <div className="space-y-1 text-sm">
            <p className="font-medium">{pkg.evidenceLabel ?? "Evidence"}: {pkg.evidenceReference}</p>
            <p className="text-sm text-muted-foreground">Dated {formatDate(pkg.evidenceDate)}</p>
            {failed.has("files") ? <LoadError what="the files and links" retryHref={retry} note="Whether a document is attached is not known until they load." /> : pkg.evidenceFiles.length > 0 ? (
              <ul className="mt-2 list-disc space-y-0.5 pl-5">{pkg.evidenceFiles.map((f) => <li key={f.id} className="break-words">{fileDisplayName(f)}</li>)}</ul>
            ) : <p className="text-sm text-muted-foreground">No document attached under Files.</p>}
          </div>
        </Panel>
        <Panel title="Promised technologies">
          {opp.technologies.length === 0 ? <Muted>None listed.</Muted> : (
            <ul className="space-y-1 text-sm">{opp.technologies.map((t, i) => <li key={`${i}-${t.name}`} className="flex justify-between gap-3"><span className="min-w-0 break-words">{t.name}</span><span className="tabular-nums">× {t.qty}</span></li>)}</ul>
          )}
          <div className="mt-3 space-y-1 border-t border-border/70 pt-3">
            <AvailabilityBadge state={detail.item.availability} />
            {opp.availability_by ? <p className="text-sm text-muted-foreground">Checked by {ctx.personName(opp.availability_by)} on {formatDateTime(opp.availability_at)}. {opp.availability_notes ?? ""}</p> : <p className="text-sm text-muted-foreground">No availability check is recorded.</p>}
            <p className="text-sm text-muted-foreground">A dated check, not a reservation.</p>
          </div>
        </Panel>
        <Panel title="Dates and place">
          <dl className="space-y-3">
            <Fact label="Installation starts">{opp.install_start ? formatDate(opp.install_start) : "Not confirmed"}</Fact>
            <Fact label="Show">{show ?? "Not confirmed"}</Fact>
            <Fact label="Location">{opp.location ?? "Not recorded"}</Fact>
            <Fact label="Event / Exhibition"><Suspense fallback="…"><EventFact editionId={opp.event_edition_id} /></Suspense></Fact>
          </dl>
          <p className="mt-3 text-sm text-muted-foreground">These are this enquiry&apos;s own dates. They may differ from the event edition&apos;s dates on purpose.</p>
        </Panel>
        <Panel title="Money and payment">
          <dl className="space-y-3">
            <Fact label="Confirmed value">{formatMoney(detail.item.value, opp.currency)}</Fact>
            <Fact label="Payment terms">{opp.payment_terms ?? "Not recorded"}</Fact>
            <Fact label="Zoho Books references (entered by hand)">
              {failed.has("zoho") ? <span className="text-destructive">Could not load</span> : zoho && (zoho.quote_ref || zoho.invoice_ref) ? [zoho.quote_ref ? `Quote ${zoho.quote_ref}` : null, zoho.invoice_ref ? `Invoice ${zoho.invoice_ref}` : null].filter(Boolean).join(" · ") : "None recorded"}
            </Fact>
          </dl>
        </Panel>
        <Panel title="Contacts" className="md:col-span-2">{failed.has("contacts") ? <LoadError what="the contacts" retryHref={retry} /> : <ContactsPanel contacts={detail.contacts} />}</Panel>
        <Panel title="Unresolved risks" className="md:col-span-2">
          {opp.risks.length === 0 ? <Muted>None recorded.</Muted> : <ul className="list-disc space-y-1 pl-5 text-sm">{opp.risks.map((r, i) => <li key={`${i}-${r}`} className="break-words">{r}</li>)}</ul>}
        </Panel>
      </div>
      <p className="text-sm text-muted-foreground">Won {formatDate(opp.closed_at)}. To correct something in this package, change it on the opportunity; this page always shows the current facts.</p>
    </div>
  );
}

/** Which files go to delivery. Every Sales member of the company can see what was chosen; only the enquiry owner or a founder can clear, choose or withdraw, and the database enforces both. */
async function HandoverInputsSection({ opportunityId, handoverId, canAct, status, pm, retry }: { opportunityId: string; handoverId: string; canAct: boolean; status: string; pm: string | null; retry: string }) {
  const [inputs, offer] = await Promise.all([loadHandoverInputs(handoverId), loadOfferableFiles(opportunityId)]);
  if (inputs.kind === "denied") return null;
  return (
    <Panel title="Files for delivery" description="The drawings and brief the Project Manager and the project team will work from.">
      {inputs.kind === "failed" || offer.kind === "failed"
        ? <LoadError what="the files for delivery" retryHref={retry} note="Nothing can be chosen or withdrawn until this loads. Nothing was changed." />
        : <HandoverInputsChooser opportunityId={opportunityId} handoverId={handoverId} offerable={offer.files} chosen={inputs.inputs}
            receivers={pm ? `${pm} (Project Manager), then everyone assigned to the project once the handover is accepted` : "the Project Manager once named, then everyone assigned to the project once the handover is accepted"}
            editable={canAct && (status === "draft" || status === "clarification_requested" || status === "accepted")} readOnlyReason={canAct ? null : "Only the enquiry owner or a founder can choose or withdraw files."} />}
    </Panel>
  );
}
