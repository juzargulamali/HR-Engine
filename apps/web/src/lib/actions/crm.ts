"use server";

import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { z } from "zod";
import type { SupabaseClient } from "@supabase/supabase-js";
import { companyTimeZone, isValidTimeZone, findLikelyDuplicates, validateCrmLink, type DuplicateCandidate, type DuplicateMatch, CRM_CAPABILITIES } from "@enginious-hr/domain";
import { fm1PlanWinQuietly, fm1PrepareContainerQuietly, prepareWorkspaceQuietly } from "@/lib/m365/provision";
import { createClient } from "@/lib/supabase/server";
import type { ActionState } from "./companies";
import { friendlyCrmError } from "@/lib/crm/errors";
import { getCrmContext } from "@/lib/crm/context";
import { loadOrganisations } from "@/lib/crm/data";
import { loadEditionPicker, type EditionOption } from "@/lib/crm/events/data";
import type { EventChoice } from "@/lib/crm/events/model";
import { dueFor, dueInZone } from "@/lib/crm/follow-up-zone";
import { panelReturnHref } from "@/app/(app)/sales/new/enquiry-form-shared";
import { diffZohoForm, isMissingDatabaseFunction, ZOHO_FIELDS, ZOHO_FORM_NAMES, ZOHO_SAVE_UNAVAILABLE } from "@/lib/crm/zoho-save";

/**
 * Sales & CRM server actions. Every one is a thin wrapper over a crm_* database function: the function (not this file)
 * decides who may do what and enforces the stage rules, so a forged request gets the same refusal a normal one would.
 * This layer parses the form, converts a deadline typed on the company's own clock (its Sales time zone; lib/crm/follow-up-zone.ts) to the stored moment, and
 * turns database errors into plain sentences.
 */

const uuid = z.string().uuid();
const optionalText = z.preprocess((v) => (typeof v === "string" && v.trim() === "" ? undefined : v), z.string().trim().optional());
const optionalUuid = z.preprocess((v) => (v === "" || v == null ? undefined : v), uuid.optional());
const optionalDate = z.preprocess((v) => (v === "" || v == null ? undefined : v), z.string().regex(/^\d{4}-\d{2}-\d{2}$/, "Use a valid date").optional());
const optionalNumber = z.preprocess((v) => (v === "" || v == null ? undefined : v), z.coerce.number().nonnegative("Must be zero or more").optional());
const optionalInt = z.preprocess((v) => (v === "" || v == null ? undefined : v), z.coerce.number().int().optional());

const fail = (message: string): ActionState => ({ error: friendlyCrmError(message) });
const firstIssue = (e: z.ZodError) => e.issues[0]?.message ?? "Invalid input.";

/**
 * Says at once when the enquiry has moved on since the person loaded it. The database still makes the real check (and refuses), but
 * a refusal there is slow (see RPC_TIMEOUT_MS), so the ordinary case is answered here, in words, before anything is sent.
 */
async function staleMessage(supabase: Awaited<ReturnType<typeof createClient>>, id: string, expected: number | null | undefined): Promise<string | null> {
  if (expected == null || !Number.isFinite(expected)) return null;
  const { data } = await supabase.from("crm_opportunities").select("version").eq("id", id).maybeSingle();
  return data && data.version !== expected ? "This enquiry was changed by someone else. Reload the page to see the latest version, then make your change again." : null;
}

function refresh(id?: string) {
  revalidatePath("/sales", "layout");
  if (id) revalidatePath(`/sales/opportunities/${id}`);
}


const technologiesSchema = z.preprocess(
  (v) => {
    if (typeof v !== "string" || v.trim() === "") return [];
    try { return JSON.parse(v); } catch { return "invalid"; }
  },
  z.array(z.object({ name: z.string().trim().min(1, "Each technology needs a name"), qty: z.coerce.number().int().min(1, "Quantity must be at least 1") })),
);

// ---------------------------------------------------------------------------------------------------------------
// Opportunities
// ---------------------------------------------------------------------------------------------------------------

const createOpportunitySchema = z.object({
  companyId: uuid,
  title: z.string().trim().min(1, "Give the enquiry a title").max(200),
  source: z.string().min(1, "Choose where the enquiry came from"),
  agencyOrgId: optionalUuid,
  clientOrgId: optionalUuid,
  ownerId: optionalUuid,
  eventEditionId: optionalUuid,
  currency: z.preprocess((v) => (v === "" ? undefined : v), z.string().length(3, "Currency must be a 3-letter code").optional()),
  value: optionalNumber,
  budgetNote: optionalText,
  brief: optionalText,
  eventStart: optionalDate,
  eventEnd: optionalDate,
  installStart: optionalDate,
  location: optionalText,
  scope: optionalText,
  waitingOn: z.preprocess((v) => (v === "" ? undefined : v), z.enum(["client", "internal"]).optional()),
  nextTitle: z.string().trim().min(1, "Say what the next action is"),
  nextDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/, "Choose the date of the next action"),
  nextTime: optionalText,
  nextKind: z.enum(["call", "email", "meeting", "proposal", "other"]).default("other"),
  technologies: technologiesSchema,
  contactIds: z.array(uuid).default([]),
});

export async function createOpportunity(_prev: ActionState, formData: FormData): Promise<ActionState & { /** Set when the outreach this was raised from already has an enquiry: nothing was created, and this is that enquiry. */ existingEnquiryId?: string }> {
  const raw = { ...Object.fromEntries(formData), contactIds: formData.getAll("contactIds").filter((x) => x !== "") };
  const parsed = createOpportunitySchema.safeParse(raw);
  if (!parsed.success) return { error: firstIssue(parsed.error) };
  const d = parsed.data;
  if (!d.agencyOrgId && !d.clientOrgId) return { error: "Choose an agency, an end client, or both." };

  // The company comes from the form, so it is checked here against the companies the person holds Sales access to before anything is sent. The database
  // function checks the same thing again (crm_has_access, and that the company has Sales settings), so a changed request can never save to another company;
  // this check only answers sooner and in plain words. An access list that could not be read saves nothing: it is never treated as "no access".
  const ctx = await getCrmContext();
  if (!ctx || ctx.loadFailed) return { error: "Your Sales access could not be checked, so the enquiry was not saved. Nothing you typed is lost: try again." };
  const company = ctx.companies.find((c) => c.id === d.companyId);
  if (!company) return { error: "You do not have Sales access to that company, so the enquiry was not saved. Choose one of your companies." };
  if (!company.settings) return { error: `${company.name} has no Sales settings yet (reference code and default currency), so an enquiry cannot be recorded for it.` };
  // The next action is typed on the clock of the company the enquiry is for (its Sales time zone, read with the settings above).
  const nextDueRes = dueInZone(companyTimeZone(company.settings), d.nextDate, d.nextTime, "The next action needs a valid date and time.");
  if ("error" in nextDueRes) return { error: nextDueRes.error };
  const nextDue = nextDueRes.iso;

  const supabase = await createClient();
  const fromOutreach = uuid.safeParse(formData.get("outreachId"));
  // The form's submission identifier (made when the form opened, sent with every attempt to save it). With it, ONE database call decides: a first attempt creates
  // the enquiry; the same identifier again (a retry after the answer was lost, a double click that got past the browser) returns the enquiry ALREADY saved and
  // creates nothing; an outreach that already has an enquiry returns that one (crm_create_enquiry, 20270112000400). A form without an identifier, and a database
  // without that function, take the earlier path below.
  const submissionKey = uuid.safeParse(formData.get("submissionKey"));
  if (submissionKey.success) {
    const made = await supabase.rpc("crm_create_enquiry", { p_fields: enquiryFields(d, nextDue), p_submission_key: submissionKey.data, p_outreach_id: fromOutreach.success ? fromOutreach.data : null });
    if (!made.error) {
      const res = parseCreateResult(made.data);
      if (!res) return { error: "The enquiry may have been saved, but the answer could not be read. Open Enquiries to check before saving again." };
      refresh();
      if (res.created) return afterCreate(supabase, formData, d, res.id);
      if (res.existing === "outreach") return { error: OUTREACH_HAS_ENQUIRY, existingEnquiryId: res.id };
      // The same form was already saved: open that enquiry and say so. Nothing typed after the first save was applied.
      redirect(`/sales/opportunities/${res.id}?saved=earlier`);
    }
    if (!isMissingDatabaseFunction(made.error)) return fail(made.error.message);
  }
  // Raised from an outreach: an outreach holds ONE enquiry (crm_outreach.opportunity_id, set by crm_outreach_link_inquiry). A tab left open after the enquiry was
  // already raised would otherwise create a second, unlinked one. So the outreach is read first, as the signed-in person: if it already has an enquiry nothing is
  // created and the person is sent to that one. A check that fails saves nothing and says so; it never goes ahead as if there were none. (An outreach the person
  // cannot read comes back as no row: the enquiry is created and the link step below reports its own refusal, as before.)
  if (fromOutreach.success) {
    const outreach = await (supabase as unknown as SupabaseClient).from("crm_outreach").select("opportunity_id").eq("id", fromOutreach.data).maybeSingle();
    if (outreach.error) return { error: "Could not check whether this outreach already has an enquiry, so nothing was saved. What you entered is still here: try again." };
    const existing = (outreach.data as { opportunity_id: string | null } | null)?.opportunity_id;
    if (existing) return { error: OUTREACH_HAS_ENQUIRY, existingEnquiryId: existing };
  }
  // Raised from an outreach: ONE database call creates the enquiry and links it, after locking the outreach, so two tabs or a double submit that both pass the check
  // above still end with one enquiry (crm_create_enquiry_from_outreach, 20270112000300). The loser of that race is told and offered the existing enquiry, exactly as
  // the stale tab is. A database without that function takes the earlier two-step path below.
  if (fromOutreach.success) {
    const conv = await supabase.rpc("crm_create_enquiry_from_outreach", { p_outreach: fromOutreach.data, p_fields: enquiryFields(d, nextDue) });
    if (!conv.error) {
      const res = parseCreateResult(conv.data);
      if (!res) return { error: "The enquiry may have been saved, but the answer could not be read. Open Enquiries to check before saving again." };
      refresh();
      if (!res.created) return { error: OUTREACH_HAS_ENQUIRY, existingEnquiryId: res.id };
      return afterCreate(supabase, formData, d, res.id);
    }
    if (!isMissingDatabaseFunction(conv.error)) return fail(conv.error.message);
  }
  const { data, error } = await supabase.rpc("crm_create_opportunity", {
    p_company_id: d.companyId,
    p_title: d.title,
    p_source: d.source,
    p_next_title: d.nextTitle,
    p_next_due: nextDue,
    p_next_kind: d.nextKind,
    p_agency_org_id: d.agencyOrgId ?? null,
    p_client_org_id: d.clientOrgId ?? null,
    p_owner_id: d.ownerId ?? null,
    p_currency: d.currency ?? null,
    p_value: d.value ?? null,
    p_budget_note: d.budgetNote ?? null,
    p_brief: d.brief ?? null,
    p_event_start: d.eventStart ?? null,
    p_event_end: d.eventEnd ?? null,
    p_install_start: d.installStart ?? null,
    p_location: d.location ?? null,
    p_technologies: d.technologies,
    p_scope: d.scope ?? null,
    p_waiting_on: d.waitingOn ?? null,
    p_contacts: d.contactIds.map((contact_id) => ({ contact_id })),
  });
  if (error) return fail(error.message);
  refresh();
  // Raised from an outreach ("Create enquiry" on the account's Outreach section): link it, which sets Enquiry raised. The enquiry exists either way; if the
  // link is refused the person lands on the account, where the Outreach section says so and offers "Link an enquiry".
  if (fromOutreach.success) {
    const link = await supabase.rpc("crm_outreach_link_inquiry", { p_outreach: fromOutreach.data, p_opportunity: data });
    if (link.error) redirect(`/sales/accounts/${d.clientOrgId ?? d.agencyOrgId}?company=${d.companyId}&outreach_link=failed`);
  }
  return afterCreate(supabase, formData, d, String(data));
}

const OUTREACH_HAS_ENQUIRY = "This outreach already has an enquiry, so a second one was not created. Open the existing enquiry instead.";

type CreateInput = z.infer<typeof createOpportunitySchema>;

/** The enquiry's fields as the JSON-taking create functions read them (crm_create_opportunity_json maps each key to the same argument of crm_create_opportunity). */
function enquiryFields(d: CreateInput, nextDue: string): Record<string, unknown> {
  return {
    company_id: d.companyId, title: d.title, source: d.source, next_title: d.nextTitle, next_due: nextDue, next_kind: d.nextKind,
    agency_org_id: d.agencyOrgId ?? null, client_org_id: d.clientOrgId ?? null, owner_id: d.ownerId ?? null, currency: d.currency ?? null, value: d.value ?? null,
    budget_note: d.budgetNote ?? null, brief: d.brief ?? null, event_start: d.eventStart ?? null, event_end: d.eventEnd ?? null, install_start: d.installStart ?? null,
    location: d.location ?? null, technologies: d.technologies, scope: d.scope ?? null, waiting_on: d.waitingOn ?? null, contacts: d.contactIds.map((contact_id) => ({ contact_id })),
  };
}

/** `{ id, created, existing }` as the JSON-taking create functions answer. Null when the answer is not that (never treated as "created"). */
function parseCreateResult(raw: unknown): { id: string; created: boolean; existing: string | null } | null {
  if (!raw || typeof raw !== "object") return null;
  const r = raw as Record<string, unknown>;
  if (typeof r.id !== "string" || !uuid.safeParse(r.id).success || typeof r.created !== "boolean") return null;
  return { id: r.id, created: r.created, existing: typeof r.existing === "string" ? r.existing : null };
}

/** What follows a NEW enquiry, whichever function created it: the optional event link, then where the person lands. Always redirects. */
async function afterCreate(supabase: Awaited<ReturnType<typeof createClient>>, formData: FormData, d: CreateInput, id: string): Promise<never> {
  if (!(await fm1PrepareContainerQuietly(id))) await prepareWorkspaceQuietly("enquiry", id);   // FM1 job folder when it applies (no fallback to the old route once it does), else exactly as before
  // The optional Event / Exhibition: its own function (crm_set_opportunity_edition) links it. The enquiry exists either way; if the link is refused (for example the
  // person created it for a colleague, and only the owner or a founder may link) the person lands on the enquiry, which says so and where to link it.
  let linkFailed = false;
  if (d.eventEditionId) {
    const linked = await supabase.rpc("crm_set_opportunity_edition", { p_id: id, p_edition: d.eventEditionId, p_expected_version: null });
    if (linked.error) { console.error("[crm] event link after create refused", linked.error.message); linkFailed = true; }
  }
  // The quick-add dialog asks to land on the list with the new enquiry open in the side panel; anything else keeps the full page.
  // Quick Add returns to the list it was opened from (Follow-ups or Enquiries, with its filters), and the new enquiry opens beside it.
  const returnTo = formData.get("returnTo");
  redirect(linkFailed ? `/sales/opportunities/${id}?event_link=failed` : formData.get("after") === "panel" ? panelReturnHref(typeof returnTo === "string" ? returnTo : null, id) : `/sales/opportunities/${id}`);
}

/** The organisations the edit form's agency and end-client pickers choose from (read through the person's own session). A failed read says so; it is never an empty list. */
export async function loadInquiryOrganisations(keepEdition?: string | null): Promise<
  { ok: true; organisations: { id: string; name: string; kind: "agency" | "client" | "direct"; roles: string[]; place: string | null; country: string | null; website: string | null }[]; editions: EditionOption[]; events: EventChoice[]; editionsFailed: boolean } | { ok: false; error: string }
> {
  const ctx = await getCrmContext();
  if (!ctx || ctx.loadFailed || ctx.companies.length === 0) return { ok: false, error: "You do not have Sales access." };
  try {
    const { organisations } = await loadOrganisations();
    // The editions are optional: if they cannot be read the agency and end-client pickers still work and the Event field says so.
    let editions: EditionOption[] = []; let events: EventChoice[] = []; let editionsFailed = false;
    try { ({ editions, events } = await loadEditionPicker(keepEdition ?? null)); } catch (e) { console.error("[crm] edit: editions load failed", e); editionsFailed = true; }
    return { ok: true, organisations: organisations.map((o) => ({ id: o.id, name: o.name, kind: o.kind, roles: o.roles, place: o.place, country: o.country_code, website: o.website })), editions, events, editionsFailed };
  } catch (e) {
    console.error("[crm] edit: organisations load failed", e);
    return { ok: false, error: "Could not load the organisations. Close this and try again." };
  }
}

const patchFields = {
  title: "text", brief: "text", agency_org_id: "uuid", client_org_id: "uuid", source: "text", currency: "text", value: "number",
  budget_note: "text", payment_terms: "text", event_start: "date", event_end: "date", install_start: "date", location: "text",
  scope: "text", exclusions: "text", waiting_on: "text",
} as const;

/** Edits the fields present in the form (a missing field is left alone; an empty one clears it). */
export async function updateOpportunity(_prev: ActionState, formData: FormData): Promise<ActionState> {
  const id = uuid.safeParse(formData.get("id"));
  if (!id.success) return { error: "Missing opportunity." };
  const version = Number(formData.get("expectedVersion"));
  const patch: Record<string, unknown> = {};
  for (const [key, kind] of Object.entries(patchFields)) {
    if (!formData.has(key)) continue;
    const raw = String(formData.get(key) ?? "").trim();
    if (raw === "") { patch[key] = null; continue; }
    if (kind === "number") {
      const n = Number(raw);
      if (!Number.isFinite(n) || n < 0) return { error: "The value must be zero or more." };
      patch[key] = n;
    } else patch[key] = raw;
  }
  if (formData.has("technologies")) {
    const t = technologiesSchema.safeParse(formData.get("technologies"));
    if (!t.success) return { error: firstIssue(t.error) };
    patch.technologies = t.data;
  }
  if (formData.has("risks")) {
    patch.risks = String(formData.get("risks") ?? "").split("\n").map((s) => s.trim()).filter(Boolean);
  }
  // The Event / Exhibition link has its own function (the enquiry owner or a founder, same version check). An empty value clears the link; the field is posted only when changed.
  let edition: string | null | undefined;
  if (formData.has("event_edition_id")) {
    const raw = String(formData.get("event_edition_id") ?? "").trim();
    if (raw === "") edition = null;
    else if (uuid.safeParse(raw).success) edition = raw;
    else return { error: "Choose the event edition from the list." };
  }
  if (Object.keys(patch).length === 0 && edition === undefined) return { error: "Nothing to save." };
  const supabase = await createClient();
  { const stale = await staleMessage(supabase, id.data, Number.isFinite(version) ? version : null); if (stale) return { error: stale }; }
  let expected: number | null = Number.isFinite(version) ? version : null;
  if (Object.keys(patch).length > 0) {
    const { data, error } = await supabase.rpc("crm_update_opportunity", { p_id: id.data, p_expected_version: expected, p_patch: patch });
    if (error) return fail(error.message);
    if (typeof data === "number") expected = data;   // the details were saved: the link is checked against the version they produced
  }
  if (edition !== undefined) {
    const { error } = await supabase.rpc("crm_set_opportunity_edition", { p_id: id.data, p_edition: edition, p_expected_version: expected });
    if (error) {
      refresh(id.data);
      return { error: `${Object.keys(patch).length > 0 ? "The other details were saved, but the event link was not: " : ""}${friendlyCrmError(error.message)}` };
    }
  }
  refresh(id.data);
  return { error: null };
}

export async function moveStage(id: string, to: string, expectedVersion: number): Promise<ActionState> {
  if (!uuid.safeParse(id).success) return { error: "Missing opportunity." };
  const supabase = await createClient();
  { const stale = await staleMessage(supabase, id, expectedVersion); if (stale) return { error: stale }; }
  const { error } = await supabase.rpc("crm_move_stage", { p_id: id, p_to: to, p_expected_version: expectedVersion });
  if (error) return fail(error.message);
  refresh(id);
  return { error: null };
}

const holdSchema = z.object({
  id: uuid, reason: z.string().trim().min(1, "A reason is required"), reviewDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/, "Choose a review date"),
  expectedVersion: z.coerce.number().int().optional(),
});
export async function holdOpportunity(_prev: ActionState, formData: FormData): Promise<ActionState> {
  const p = holdSchema.safeParse(Object.fromEntries(formData));
  if (!p.success) return { error: firstIssue(p.error) };
  const supabase = await createClient();
  { const stale = await staleMessage(supabase, p.data.id, p.data.expectedVersion); if (stale) return { error: stale }; }
  const { error } = await supabase.rpc("crm_hold_opportunity", { p_id: p.data.id, p_reason: p.data.reason, p_review_date: p.data.reviewDate, p_expected_version: p.data.expectedVersion ?? null });
  if (error) return fail(error.message);
  refresh(p.data.id);
  return { error: null };
}

const resumeSchema = z.object({
  id: uuid, nextTitle: z.string().trim().min(1, "Say what the next action is"), nextDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/, "Choose a date"),
  nextTime: optionalText, nextKind: z.enum(["call", "email", "meeting", "proposal", "other"]).default("other"), expectedVersion: z.coerce.number().int().optional(),
});
export async function resumeOpportunity(_prev: ActionState, formData: FormData): Promise<ActionState> {
  const p = resumeSchema.safeParse(Object.fromEntries(formData));
  if (!p.success) return { error: firstIssue(p.error) };
  const supabase = await createClient();
  const dueRes = await dueFor(supabase, { opportunityId: p.data.id }, p.data.nextDate, p.data.nextTime, "The next action needs a valid date and time.");
  if ("error" in dueRes) return { error: dueRes.error };
  const due = dueRes.iso;
  { const stale = await staleMessage(supabase, p.data.id, p.data.expectedVersion); if (stale) return { error: stale }; }
  const { error } = await supabase.rpc("crm_resume_opportunity", { p_id: p.data.id, p_next_title: p.data.nextTitle, p_next_due: due, p_next_kind: p.data.nextKind, p_expected_version: p.data.expectedVersion ?? null });
  if (error) return fail(error.message);
  refresh(p.data.id);
  return { error: null };
}

const wonSchema = z.object({
  id: uuid, evidenceType: z.enum(["purchase_order", "authorised_email"], { message: "Choose the type of confirmation" }),
  evidenceReference: z.string().trim().min(1, "Enter the PO number or the email reference"),
  evidenceDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/, "Enter the date on the document"), note: optionalText, expectedVersion: z.coerce.number().int().optional(),
});
export async function markWon(_prev: ActionState, formData: FormData): Promise<ActionState> {
  const p = wonSchema.safeParse(Object.fromEntries(formData));
  if (!p.success) return { error: firstIssue(p.error) };
  const supabase = await createClient();
  { const stale = await staleMessage(supabase, p.data.id, p.data.expectedVersion); if (stale) return { error: stale }; }
  const { error } = await supabase.rpc("crm_mark_won", { p_id: p.data.id, p_evidence_type: p.data.evidenceType, p_evidence_reference: p.data.evidenceReference, p_evidence_date: p.data.evidenceDate, p_note: p.data.note ?? null, p_expected_version: p.data.expectedVersion ?? null });
  if (error) return fail(error.message);
  await fm1PlanWinQuietly(p.data.id);                                                        // the confirmed win: record the plan to Projects in Progress (database only; the person confirms any move later)
  refresh(p.data.id);
  // From a dialog (side panel, board) the person stays where they are; the page behind refreshes with the new stage.
  if (formData.get("after") === "stay") return { error: null };
  redirect(`/sales/opportunities/${p.data.id}`);
}

const lostSchema = z.object({ id: uuid, reason: z.string().trim().min(1, "A reason is required"), expectedVersion: z.coerce.number().int().optional() });
export async function markLost(_prev: ActionState, formData: FormData): Promise<ActionState> {
  const p = lostSchema.safeParse(Object.fromEntries(formData));
  if (!p.success) return { error: firstIssue(p.error) };
  const supabase = await createClient();
  { const stale = await staleMessage(supabase, p.data.id, p.data.expectedVersion); if (stale) return { error: stale }; }
  const { error } = await supabase.rpc("crm_mark_lost", { p_id: p.data.id, p_reason: p.data.reason, p_expected_version: p.data.expectedVersion ?? null });
  if (error) return fail(error.message);
  refresh(p.data.id);
  if (formData.get("after") === "stay") return { error: null };
  redirect(`/sales/opportunities/${p.data.id}`);
}

const assignSchema = z.object({ id: uuid, newOwner: uuid, reason: optionalText });
export async function assignOwner(_prev: ActionState, formData: FormData): Promise<ActionState> {
  const p = assignSchema.safeParse(Object.fromEntries(formData));
  if (!p.success) return { error: "Choose the new owner." };
  const supabase = await createClient();
  const { error } = await supabase.rpc("crm_assign_owner", { p_id: p.data.id, p_new_owner: p.data.newOwner, p_reason: p.data.reason ?? null });
  if (error) return fail(error.message);
  refresh(p.data.id);
  return { error: null };
}

// ---------------------------------------------------------------------------------------------------------------
// Organisations and contacts, duplicate checks
// ---------------------------------------------------------------------------------------------------------------

const orgSchema = z.object({ name: z.string().trim().min(1, "Enter the name").max(200), kind: z.enum(["agency", "client", "direct"]), place: optionalText, note: optionalText });
export async function createOrganisation(_prev: ActionState & { id?: string }, formData: FormData): Promise<ActionState & { id?: string }> {
  const p = orgSchema.safeParse(Object.fromEntries(formData));
  if (!p.success) return { error: firstIssue(p.error) };
  const supabase = await createClient();
  const { data, error } = await supabase.rpc("crm_create_organisation", { p_name: p.data.name, p_kind: p.data.kind, p_place: p.data.place ?? null, p_note: p.data.note ?? null });
  if (error) return fail(error.message);
  refresh();
  return { error: null, id: data };
}

const contactSchema = z.object({
  organisationId: optionalUuid, name: z.string().trim().min(1, "Enter the name").max(200), roleTitle: optionalText,
  email: z.preprocess((v) => (v === "" ? undefined : v), z.string().trim().email("That email address does not look right").optional()), phone: optionalText,
});
export async function createContact(_prev: ActionState & { id?: string }, formData: FormData): Promise<ActionState & { id?: string }> {
  const p = contactSchema.safeParse(Object.fromEntries(formData));
  if (!p.success) return { error: firstIssue(p.error) };
  const supabase = await createClient();
  const { data, error } = await supabase.rpc("crm_create_contact", { p_organisation_id: p.data.organisationId ?? null, p_name: p.data.name, p_role_title: p.data.roleTitle ?? null, p_email: p.data.email ?? null, p_phone: p.data.phone ?? null });
  if (error) return fail(error.message);
  refresh();
  return { error: null, id: data };
}

export async function findSimilarOrganisations(name: string): Promise<{ id: string; name: string; kind: string; place: string | null }[]> {
  if (name.trim().length < 3) return [];
  const supabase = await createClient();
  const { data } = await supabase.rpc("crm_find_similar_organisations", { p_name: name });
  return data ?? [];
}

/** Candidate duplicates for an enquiry being entered, scored in the domain package (organisation overlap alone never flags). */
export async function checkDuplicates(subject: {
  agencyOrgId?: string | null; clientOrgId?: string | null; title?: string; eventStart?: string | null; installStart?: string | null; location?: string | null;
  technologies?: { name: string; qty: number }[];
}): Promise<DuplicateMatch[]> {
  const supabase = await createClient();
  const { data, error } = await supabase.rpc("crm_find_duplicate_candidates", {
    p_agency_org_id: subject.agencyOrgId || null, p_client_org_id: subject.clientOrgId || null,
    p_event_start: subject.eventStart || null, p_install_start: subject.installStart || null, p_location: subject.location || null,
  });
  // A failed check is not "no duplicates": throw so the form says it could not check.
  if (error) throw new Error("Could not check for duplicates");
  const candidates: DuplicateCandidate[] = (data ?? []).map((r) => ({
    id: r.opportunity_id, reference: r.reference, stage: r.stage, agencyOrgId: r.agency_org_id, clientOrgId: r.client_org_id, title: r.title,
    eventStart: r.event_start, installStart: r.install_start, location: r.location, technologies: r.technologies, createdAt: r.created_at,
  }));
  return findLikelyDuplicates(subject, candidates);
}

// ---------------------------------------------------------------------------------------------------------------
// Contacts on an opportunity (shared records), and reopening a closed opportunity
// ---------------------------------------------------------------------------------------------------------------

const linkSchema_ = z.object({ opportunityId: uuid, contactId: uuid, role: optionalText });
export async function linkContact(_prev: ActionState, formData: FormData): Promise<ActionState> {
  const p = linkSchema_.safeParse(Object.fromEntries(formData));
  if (!p.success) return { error: "Choose a contact." };
  const supabase = await createClient();
  const { error } = await supabase.rpc("crm_link_contact", { p_opportunity_id: p.data.opportunityId, p_contact_id: p.data.contactId, p_role: p.data.role ?? null });
  if (error) return fail(error.message);
  refresh(p.data.opportunityId);
  return { error: null };
}

export async function unlinkContact(opportunityId: string, contactId: string): Promise<ActionState> {
  if (!uuid.safeParse(opportunityId).success || !uuid.safeParse(contactId).success) return { error: "Missing details." };
  const supabase = await createClient();
  const { error } = await supabase.rpc("crm_unlink_contact", { p_opportunity_id: opportunityId, p_contact_id: contactId });
  if (error) return fail(error.message);
  refresh(opportunityId);
  return { error: null };
}

/** Adds a brand-new person AND puts them on this opportunity. If linking is refused the new contact still exists (shared, unlinked). */
export async function createAndLinkContact(_prev: ActionState, formData: FormData): Promise<ActionState> {
  const opportunityId = uuid.safeParse(formData.get("opportunityId"));
  if (!opportunityId.success) return { error: "Missing opportunity." };
  const p = contactSchema.safeParse(Object.fromEntries(formData));
  if (!p.success) return { error: firstIssue(p.error) };
  const role = optionalText.safeParse(formData.get("role"));
  const supabase = await createClient();
  const created = await supabase.rpc("crm_create_contact", { p_organisation_id: p.data.organisationId ?? null, p_name: p.data.name, p_role_title: p.data.roleTitle ?? null, p_email: p.data.email ?? null, p_phone: p.data.phone ?? null });
  if (created.error) return fail(created.error.message);
  const linked = await supabase.rpc("crm_link_contact", { p_opportunity_id: opportunityId.data, p_contact_id: created.data, p_role: (role.success ? role.data : undefined) ?? null });
  if (linked.error) {
    refresh(opportunityId.data);
    return { error: `The contact was added to Clients but could not be put on this opportunity: ${friendlyCrmError(linked.error.message)}` };
  }
  refresh(opportunityId.data);
  return { error: null };
}

const contactEditSchema = z.object({
  contactId: uuid, opportunityId: optionalUuid, name: z.string().trim().min(1, "Enter the name").max(200), roleTitle: optionalText,
  email: z.preprocess((v) => (v === "" ? undefined : v), z.string().trim().email("That email address does not look right").optional()), phone: optionalText,
});
/** Edits the SHARED contact record (it changes everywhere the person appears; each linked opportunity's timeline records it). */
export async function updateContact(_prev: ActionState, formData: FormData): Promise<ActionState> {
  const p = contactEditSchema.safeParse(Object.fromEntries(formData));
  if (!p.success) return { error: firstIssue(p.error) };
  const supabase = await createClient();
  const { error } = await supabase.rpc("crm_update_contact", {
    p_contact_id: p.data.contactId,
    p_patch: { name: p.data.name, role_title: p.data.roleTitle ?? null, email: p.data.email ?? null, phone: p.data.phone ?? null },
  });
  if (error) return fail(error.message);
  refresh(p.data.opportunityId);
  revalidatePath("/sales/clients");
  return { error: null };
}

const reopenSchema = z.object({
  id: uuid, reason: z.string().trim().min(1, "Say why it is being reopened"),
  nextTitle: z.string().trim().min(1, "Say what the new next action is"), nextDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/, "Choose a date"),
  nextTime: optionalText, nextKind: z.enum(["call", "email", "meeting", "proposal", "other"]).default("other"),
  toStage: z.preprocess((v) => (v === "" || v == null ? undefined : v), z.enum(["new", "qualified", "proposal_prep", "proposal_sent", "quote_sent", "negotiation"]).optional()),
  expectedVersion: z.coerce.number().int().optional(),
});
/** Reopens a Won or Lost opportunity. The closure stays in the history; a handover already prepared is left untouched. */
export async function reopenOpportunity(_prev: ActionState, formData: FormData): Promise<ActionState> {
  const p = reopenSchema.safeParse(Object.fromEntries(formData));
  if (!p.success) return { error: firstIssue(p.error) };
  const supabase = await createClient();
  const dueRes = await dueFor(supabase, { opportunityId: p.data.id }, p.data.nextDate, p.data.nextTime, "The new next action needs a valid date and time.");
  if ("error" in dueRes) return { error: dueRes.error };
  const due = dueRes.iso;
  { const stale = await staleMessage(supabase, p.data.id, p.data.expectedVersion); if (stale) return { error: stale }; }
  const { error } = await supabase.rpc("crm_reopen_opportunity", {
    p_id: p.data.id, p_reason: p.data.reason, p_next_title: p.data.nextTitle, p_next_due: due, p_next_kind: p.data.nextKind,
    p_to_stage: p.data.toStage ?? null, p_expected_version: p.data.expectedVersion ?? null,
  });
  if (error) return fail(error.message);
  refresh(p.data.id);
  return { error: null };
}

// ---------------------------------------------------------------------------------------------------------------
// Activities and follow-ups
// ---------------------------------------------------------------------------------------------------------------

const activitySchema = z.object({
  id: uuid, kind: z.enum(["call", "email", "meeting", "note", "client_response"]), body: z.string().trim().min(1, "Write what happened"), internal: z.string().optional(),
  // "Plan the next step" in the same dialog: a new follow-up, and optionally the open follow-up this update completes.
  planNext: z.string().optional(), nextTitle: optionalText, nextDate: optionalDate, nextTime: optionalText, nextKind: z.enum(["call", "email", "meeting", "proposal", "other"]).default("other"),
  completeFollowUpId: optionalUuid,
});
/**
 * Adds an update to the timeline and, in the same step, plans the next one. With `completeFollowUpId` the update is that follow-up's outcome (the
 * database function that completes it also creates the next follow-up and refuses to leave an active enquiry without one); otherwise the new follow-up
 * is created after the update is logged. Everything that can be checked is checked before anything is written. If the second write is refused after
 * the first succeeded, the first stays (it is true) and the answer says exactly which part was not saved.
 */
export async function addActivity(_prev: ActionState, formData: FormData): Promise<ActionState> {
  const p = activitySchema.safeParse(Object.fromEntries(formData));
  if (!p.success) return { error: firstIssue(p.error) };
  const d = p.data;
  const planNext = d.planNext === "on";
  let nextDue: string | null = null;
  if (planNext) {
    if (!d.nextTitle || !d.nextDate) return { error: "Say what the next step is and when, or turn off “Plan the next step”." };
  }
  const supabase = await createClient();
  if (planNext) {
    const dueRes = await dueFor(supabase, { opportunityId: d.id }, d.nextDate, d.nextTime, "The next step needs a valid date and time.");
    if ("error" in dueRes) return { error: dueRes.error };
    nextDue = dueRes.iso;
  }
  if (d.completeFollowUpId) {
    const done = await supabase.rpc("crm_complete_follow_up", {
      p_follow_up_id: d.completeFollowUpId, p_outcome: d.body, p_next_title: planNext ? (d.nextTitle ?? null) : null, p_next_due: nextDue, p_next_kind: d.nextKind,
      p_hold_reason: null, p_hold_review_date: null,
    });
    if (done.error) return fail(done.error.message);
    // The person's own update is always written, whatever its kind: only that row carries their Internal note choice, the kind of contact, and (for the
    // first call, email or meeting) the first-response time. Completing the follow-up also writes its own note with the same words; the two records are
    // kept, and the timeline shows that one completion once by matching them (timeline.ts, matchCompletions).
    const logged = await supabase.rpc("crm_add_activity", { p_id: d.id, p_kind: d.kind, p_body: d.body, p_internal: d.internal === "on" });
    refresh(d.id);
    if (logged.error) return { error: null, warning: `The follow-up was completed${planNext ? " and the next step planned" : ""}, but the update could not be added to the timeline: ${friendlyCrmError(logged.error.message)}` };
    return { error: null };
  }
  const logged = await supabase.rpc("crm_add_activity", { p_id: d.id, p_kind: d.kind, p_body: d.body, p_internal: d.internal === "on" });
  if (logged.error) return fail(logged.error.message);
  if (planNext) {
    const next = await supabase.rpc("crm_create_follow_up", { p_id: d.id, p_title: d.nextTitle!, p_due_at: nextDue!, p_kind: d.nextKind, p_assigned_to: null });
    if (next.error) {
      refresh(d.id);
      return { error: null, warning: `The update is on the timeline, but the next step was not saved: ${friendlyCrmError(next.error.message)} Add it from Follow-ups.` };
    }
  }
  refresh(d.id);
  return { error: null };
}

const followUpSchema = z.object({
  id: uuid, title: z.string().trim().min(1, "Say what to do"), date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/, "Choose a date"), time: optionalText,
  kind: z.enum(["call", "email", "meeting", "proposal", "other"]).default("other"), assignedTo: optionalUuid,
});
export async function createFollowUp(_prev: ActionState, formData: FormData): Promise<ActionState> {
  const p = followUpSchema.safeParse(Object.fromEntries(formData));
  if (!p.success) return { error: firstIssue(p.error) };
  const supabase = await createClient();
  const dueRes = await dueFor(supabase, { opportunityId: p.data.id }, p.data.date, p.data.time);
  if ("error" in dueRes) return { error: dueRes.error };
  const due = dueRes.iso;
  const { error } = await supabase.rpc("crm_create_follow_up", { p_id: p.data.id, p_title: p.data.title, p_due_at: due, p_kind: p.data.kind, p_assigned_to: p.data.assignedTo ?? null });
  if (error) return fail(error.message);
  refresh(p.data.id);
  return { error: null };
}

const completeSchema = z.object({
  followUpId: uuid, opportunityId: optionalUuid, outcome: z.string().trim().min(1, "Record what came of it"),
  next: z.enum(["follow_up", "hold", "none"]).default("none"),
  nextTitle: optionalText, nextDate: optionalDate, nextTime: optionalText, nextKind: z.enum(["call", "email", "meeting", "proposal", "other"]).default("other"),
  holdReason: optionalText, holdReview: optionalDate,
});
/** Completes a follow-up; the database insists on a next action (or a hold) when it was the last one. */
export async function completeFollowUp(_prev: ActionState, formData: FormData): Promise<ActionState> {
  const p = completeSchema.safeParse(Object.fromEntries(formData));
  if (!p.success) return { error: firstIssue(p.error) };
  const d = p.data;
  let nextDue: string | null = null;
  if (d.next === "follow_up") {
    if (!d.nextTitle || !d.nextDate) return { error: "Say what the next action is and when." };
  }
  if (d.next === "hold" && (!d.holdReason || !d.holdReview)) return { error: "Give a reason and a review date to put it on hold." };
  const supabase = await createClient();
  if (d.next === "follow_up") {
    // The next follow-up belongs to the same company as the one being completed: its clock.
    const dueRes = await dueFor(supabase, { followUpId: d.followUpId }, d.nextDate, d.nextTime, "The next action needs a valid date and time.");
    if ("error" in dueRes) return { error: dueRes.error };
    nextDue = dueRes.iso;
  }
  const { error } = await supabase.rpc("crm_complete_follow_up", {
    p_follow_up_id: d.followUpId, p_outcome: d.outcome,
    p_next_title: d.next === "follow_up" ? (d.nextTitle ?? null) : null, p_next_due: nextDue, p_next_kind: d.nextKind,
    p_hold_reason: d.next === "hold" ? (d.holdReason ?? null) : null, p_hold_review_date: d.next === "hold" ? (d.holdReview ?? null) : null,
  });
  if (error) return fail(error.message);
  refresh(d.opportunityId);
  return { error: null };
}

const rescheduleSchema = z.object({ followUpId: uuid, opportunityId: optionalUuid, date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/, "Choose a date"), time: optionalText });
export async function rescheduleFollowUp(_prev: ActionState, formData: FormData): Promise<ActionState> {
  const p = rescheduleSchema.safeParse(Object.fromEntries(formData));
  if (!p.success) return { error: firstIssue(p.error) };
  const supabase = await createClient();
  const dueRes = await dueFor(supabase, { followUpId: p.data.followUpId }, p.data.date, p.data.time);
  if ("error" in dueRes) return { error: dueRes.error };
  const due = dueRes.iso;
  const { error } = await supabase.rpc("crm_reschedule_follow_up", { p_follow_up_id: p.data.followUpId, p_due_at: due });
  if (error) return fail(error.message);
  refresh(p.data.opportunityId);
  return { error: null };
}

const cancelSchema = z.object({ followUpId: uuid, opportunityId: optionalUuid, reason: z.string().trim().min(1, "Say why it is being cancelled") });
export async function cancelFollowUp(_prev: ActionState, formData: FormData): Promise<ActionState> {
  const p = cancelSchema.safeParse(Object.fromEntries(formData));
  if (!p.success) return { error: firstIssue(p.error) };
  const supabase = await createClient();
  const { error } = await supabase.rpc("crm_cancel_follow_up", { p_follow_up_id: p.data.followUpId, p_reason: p.data.reason });
  if (error) return fail(error.message);
  refresh(p.data.opportunityId);
  return { error: null };
}

// ---------------------------------------------------------------------------------------------------------------
// Proposals, links, Zoho references
// ---------------------------------------------------------------------------------------------------------------

const proposalSchema = z.object({ id: uuid, note: optionalText, fileId: optionalUuid });
export async function addProposal(_prev: ActionState, formData: FormData): Promise<ActionState> {
  const p = proposalSchema.safeParse(Object.fromEntries(formData));
  if (!p.success) return { error: firstIssue(p.error) };
  const supabase = await createClient();
  const { error } = await supabase.rpc("crm_add_proposal", { p_opportunity_id: p.data.id, p_note: p.data.note ?? null, p_file_id: p.data.fileId ?? null });
  if (error) return fail(error.message);
  refresh(p.data.id);
  return { error: null };
}

const proposalStatusSchema = z.object({ proposalId: uuid, opportunityId: uuid, status: z.enum(["sent", "accepted", "superseded"]), sentOn: optionalDate });
export async function setProposalStatus(_prev: ActionState, formData: FormData): Promise<ActionState> {
  const p = proposalStatusSchema.safeParse(Object.fromEntries(formData));
  if (!p.success) return { error: firstIssue(p.error) };
  const supabase = await createClient();
  if (p.data.status === "sent") {
    // An estimate is a budgetary document, never an "official quotation sent" fact: recording it as sent would also replace the proposal really sent to the client
    // (the database supersedes the previously sent version) and could unlock the Proposal sent stage. Fail closed when the check itself cannot be made.
    const est = await (supabase as unknown as SupabaseClient).from("crm_quotations").select("proposal_id").eq("proposal_id", p.data.proposalId).maybeSingle();
    if (est.error) return { error: "Could not check whether this version is an estimate, so nothing was recorded. Try again." };
    if (est.data) return { error: "This version is an estimate, so it is not recorded here. On the Estimates tab use Record estimate as sent; here, record the proposal you actually sent to the client." };
  }
  const { error } = await supabase.rpc("crm_set_proposal_status", { p_proposal_id: p.data.proposalId, p_status: p.data.status, p_sent_on: p.data.sentOn ?? null });
  if (error) return fail(error.message);
  refresh(p.data.opportunityId);
  return { error: null };
}

const estimateSentSchema = z.object({
  proposalId: uuid, opportunityId: uuid, sentOn: z.string().regex(/^\d{4}-\d{2}-\d{2}$/, "Enter the date the estimate was sent"),
  version: z.preprocess((v) => (v === "" || v == null ? undefined : Number(v)), z.number().int().optional()),
});
/**
 * Records that a finalised estimate was sent to the client: a fact about something the person already did outside the app (nothing is sent from here, and
 * finalising or downloading an estimate never records it). The record holds the exact revision, the date it was sent and when and by whom it was recorded.
 * It NEVER moves the enquiry's stage: "Estimate sent" is no longer a pipeline stage (migration 20270111000200), so `p_move` is always sent as false (a database
 * that still has the earlier function then leaves the stage alone too). Owner or founder; the database (crm_record_estimate_sent) repeats every check.
 */
export async function recordEstimateSent(_prev: ActionState, formData: FormData): Promise<ActionState> {
  const p = estimateSentSchema.safeParse(Object.fromEntries(formData));
  if (!p.success) return { error: firstIssue(p.error) };
  const { error } = await (await createClient()).rpc("crm_record_estimate_sent", { p_proposal: p.data.proposalId, p_sent_on: p.data.sentOn, p_move: false, p_expected_version: p.data.version ?? null });
  if (error) {
    if (/could not find the function|schema cache/i.test(error.message)) return { error: "Recording an estimate as sent is not available yet: the database update for it has not been applied. Nothing was recorded." };
    return fail(error.message);
  }
  refresh(p.data.opportunityId);
  return { error: null };
}

const linkSchema = z.object({ id: uuid, url: z.string().trim().min(1, "Paste the link"), label: optionalText, purpose: z.enum(["proposal", "purchase_order", "authorised_email", "brief", "other"]).default("other") });
export async function addLink(_prev: ActionState, formData: FormData): Promise<ActionState> {
  const p = linkSchema.safeParse(Object.fromEntries(formData));
  if (!p.success) return { error: firstIssue(p.error) };
  const bad = validateCrmLink(p.data.url);
  if (bad) return { error: bad };
  const supabase = await createClient();
  const { error } = await supabase.rpc("crm_register_file", { p_opportunity_id: p.data.id, p_kind: "link", p_purpose: p.data.purpose, p_label: p.data.label ?? null, p_url: p.data.url });
  if (error) return fail(error.message);
  refresh(p.data.id);
  return { error: null };
}

const zohoSchema = z.object({ id: uuid });
const numberOrBlank = z.string().trim().refine((v) => v === "" || (Number.isFinite(Number(v)) && Number(v) >= 0), "Amount paid must be zero or more");
const dateOrBlank = z.string().trim().refine((v) => v === "" || /^\d{4}-\d{2}-\d{2}$/.test(v), "Use a valid date");

/**
 * Saves only what the person CHANGED (see `lib/crm/zoho-save.ts`): an untouched field is left out, an emptied field is an intentional clear, and the
 * value seen travels with each changed field so a stale edit of the same field is refused. The database merges under a row lock and decides what is allowed
 * (`crm_save_zoho_reference`: the stale-edit refusal, and that an existing quote reference is not cleared once the enquiry has reached Quote sent).
 * There is NO fallback: if that function is not installed the save is not attempted any other way, and the person is told plainly that saving is temporarily
 * unavailable (reading the references is unaffected).
 */
export async function saveZohoReference(_prev: ActionState, formData: FormData): Promise<ActionState> {
  const raw = Object.fromEntries(formData);
  const p = zohoSchema.safeParse(raw);
  if (!p.success) return { error: firstIssue(p.error) };
  for (const f of ZOHO_FIELDS) {
    const v = String(raw[ZOHO_FORM_NAMES[f]] ?? "");
    const check = (f === "paid_amount" ? numberOrBlank : f.endsWith("_on") ? dateOrBlank : z.string()).safeParse(v);
    if (!check.success) return { error: firstIssue(check.error) };
  }
  const change = diffZohoForm(raw);
  if (!change) return { error: null, warning: "Nothing was changed, so nothing was saved." };
  const supabase = await createClient();
  const { error } = await supabase.rpc("crm_save_zoho_reference", { p_opportunity_id: p.data.id, p_fields: change.fields, p_expected: change.expected });
  if (error && isMissingDatabaseFunction(error)) return { error: ZOHO_SAVE_UNAVAILABLE };
  if (error) return fail(error.message);
  refresh(p.data.id);
  return { error: null };
}

// ---------------------------------------------------------------------------------------------------------------
// Equipment availability, commercial approval, handover
// ---------------------------------------------------------------------------------------------------------------

export async function requestAvailability(id: string): Promise<ActionState> {
  if (!uuid.safeParse(id).success) return { error: "Missing opportunity." };
  const supabase = await createClient();
  const { error } = await supabase.rpc("crm_request_availability", { p_opportunity_id: id });
  if (error) return fail(error.message);
  refresh(id);
  return { error: null };
}

const availabilitySchema = z.object({ id: uuid, state: z.enum(["confirmed", "unavailable"]), notes: z.string().trim().min(1, "Add a note: what was checked, or the alternative") });
export async function confirmAvailability(_prev: ActionState, formData: FormData): Promise<ActionState> {
  const p = availabilitySchema.safeParse(Object.fromEntries(formData));
  if (!p.success) return { error: firstIssue(p.error) };
  const supabase = await createClient();
  const { error } = await supabase.rpc("crm_confirm_availability", { p_opportunity_id: p.data.id, p_state: p.data.state, p_notes: p.data.notes });
  if (error) return fail(error.message);
  refresh(p.data.id);
  return { error: null };
}

export async function requestApproval(opportunityId: string, proposalId?: string): Promise<ActionState> {
  if (!uuid.safeParse(opportunityId).success) return { error: "Missing opportunity." };
  const supabase = await createClient();
  const { error } = await supabase.rpc("crm_request_approval", { p_opportunity_id: opportunityId, p_proposal_id: proposalId ?? null });
  if (error) return fail(error.message);
  refresh(opportunityId);
  return { error: null };
}

const decideSchema = z.object({ approvalId: uuid, opportunityId: uuid, state: z.enum(["approved", "changes_requested"]), instruction: optionalText });
export async function decideApproval(_prev: ActionState, formData: FormData): Promise<ActionState> {
  const p = decideSchema.safeParse(Object.fromEntries(formData));
  if (!p.success) return { error: firstIssue(p.error) };
  const supabase = await createClient();
  const { error } = await supabase.rpc("crm_decide_approval", { p_approval_id: p.data.approvalId, p_state: p.data.state, p_instruction: p.data.instruction ?? null });
  if (error) return fail(error.message);
  refresh(p.data.opportunityId);
  return { error: null };
}

const handoverSchema = z.object({ id: uuid, status: z.enum(["draft", "ready", "handed_over"]), pmUserId: optionalUuid, notes: optionalText });
export async function updateHandover(_prev: ActionState, formData: FormData): Promise<ActionState> {
  const p = handoverSchema.safeParse(Object.fromEntries(formData));
  if (!p.success) return { error: firstIssue(p.error) };
  const supabase = await createClient();
  const { error } = await supabase.rpc("crm_update_handover", { p_opportunity_id: p.data.id, p_status: p.data.status, p_pm_user_id: p.data.pmUserId ?? null, p_notes: p.data.notes ?? null });
  if (error) return fail(error.message);
  refresh(p.data.id);
  return { error: null };
}

// ---------------------------------------------------------------------------------------------------------------
// Access, settings, reminders
// ---------------------------------------------------------------------------------------------------------------

const settingsSchema = z.object({
  companyId: uuid, referenceCode: z.string().trim().toUpperCase().regex(/^[A-Z]{2,5}$/, "Reference code: 2 to 5 capital letters"),
  currency: z.string().trim().toUpperCase().regex(/^[A-Z]{3}$/, "Currency: a 3-letter code such as AED"),
  responseTargetHours: optionalInt, duplicateWindowDays: z.coerce.number().int().min(1).max(1095).default(180),
  ownerEmailEnabled: z.string().optional(),
  approvalPolicy: z.preprocess((v) => (v === "" || v == null ? undefined : v), z.enum(["not_configured", "not_required", "required"]).optional()), approvalNote: optionalText,
  workdays: z.array(z.coerce.number().int().min(0).max(6)).default([]), workStart: optionalText, workEnd: optionalText, holidays: optionalText,
});
export async function saveCrmSettings(_prev: ActionState, formData: FormData): Promise<ActionState> {
  const p = settingsSchema.safeParse({ ...Object.fromEntries(formData), workdays: formData.getAll("workdays") });
  if (!p.success) return { error: firstIssue(p.error) };
  const d = p.data;
  // A calendar is stored only when every part is given; otherwise it stays "not configured".
  const holidays = (d.holidays ?? "").split(/[\s,]+/).filter(Boolean);
  if (holidays.some((h) => !/^\d{4}-\d{2}-\d{2}$/.test(h))) return { error: "Holidays must be dates like 2026-12-02, separated by commas or spaces." };
  const calendar = d.workdays.length > 0 && d.workStart && d.workEnd ? { workdays: d.workdays, start: d.workStart, end: d.workEnd, holidays } : null;
  if (calendar && calendar.end <= calendar.start) return { error: "Working hours must end after they start." };
  const supabase = await createClient();
  const { error } = await supabase.rpc("crm_upsert_settings", {
    p_company_id: d.companyId, p_reference_code: d.referenceCode, p_default_quote_currency: d.currency, p_response_target_hours: d.responseTargetHours ?? null,
    p_working_calendar: calendar, p_duplicate_window_days: d.duplicateWindowDays, p_owner_email_enabled: d.ownerEmailEnabled === "on",
    p_approval_policy: d.approvalPolicy ?? null, p_approval_note: d.approvalNote ?? null,
  });
  if (error) return fail(error.message);
  refresh();
  return { error: null };
}

const timeZoneSchema = z.object({ companyId: uuid, timeZone: z.string().trim().min(1, "Choose a time zone") });
/**
 * Sets the company's follow-up time zone (crm_set_follow_up_time_zone: only people who manage that company's Sales settings; a named zone only). It changes the
 * clock deadlines are typed and shown on; it moves no existing deadline.
 */
export async function setFollowUpTimeZone(_prev: ActionState, formData: FormData): Promise<ActionState> {
  const p = timeZoneSchema.safeParse(Object.fromEntries(formData));
  if (!p.success) return { error: firstIssue(p.error) };
  if (!isValidTimeZone(p.data.timeZone)) return { error: "Choose a time zone by its name, for example Asia/Dubai or Europe/Warsaw." };
  const supabase = await createClient();
  const { error } = await supabase.rpc("crm_set_follow_up_time_zone", { p_company_id: p.data.companyId, p_time_zone: p.data.timeZone });
  if (error) return isMissingDatabaseFunction(error) ? { error: "Choosing a follow-up time zone is not available in this environment yet. Nothing was changed." } : fail(error.message);
  refresh();
  revalidatePath("/");
  return { error: null };
}

export interface MarkRemindersReadResult { error: string | null; marked: number; failed: number }

/**
 * Marks reminders read. With no argument: all of the person's unread reminders (one call). With ids: those rows, one database call each, because
 * crm_mark_reminder_read takes a single id; the Follow-ups page shows one reminder per follow-up and passes every row behind it, so dismissing the one
 * shown never leaves its twin unread. The database only ever touches the caller's own rows. A refusal is reported, never swallowed: when some rows were
 * marked and some were not, the message says how many.
 */
export async function markRemindersRead(reminderIds?: string | readonly string[]): Promise<MarkRemindersReadResult> {
  const supabase = await createClient();
  // undefined means "all"; an empty list means nothing (it must never widen to "all").
  const ids: (string | null)[] = reminderIds === undefined ? [null] : [...new Set(typeof reminderIds === "string" ? [reminderIds] : reminderIds)].slice(0, 100);
  const results = await Promise.all(ids.map(async (id) => {
    try {
      const { data, error } = await supabase.rpc("crm_mark_reminder_read", { p_reminder_id: id });
      return error ? { ok: false, n: 0 } : { ok: true, n: typeof data === "number" ? data : 0 };
    } catch {
      return { ok: false, n: 0 };
    }
  }));
  const failed = results.filter((r) => !r.ok).length;
  const marked = results.reduce((n, r) => n + r.n, 0);
  revalidatePath("/sales", "layout");
  if (failed === 0) return { error: null, marked, failed };
  if (failed === ids.length) return { error: reminderIds === undefined ? "The reminders could not be marked read. Try again." : "The reminder could not be dismissed. Try again.", marked, failed };
  return { error: `Only partly dismissed: ${ids.length - failed} of ${ids.length} reminder records were marked read. Try again to clear the rest.`, marked, failed };
}
