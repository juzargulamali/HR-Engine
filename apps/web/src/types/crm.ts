/**
 * Row and argument types for Sales & CRM. Hand-written to match
 * supabase/migrations/20261115000000_crm_access_audit_settings.sql through 20261115000300_crm_proposals_files_reminders.sql
 * (see docs/09-extending-the-system.md). Every CRM table is read-only to clients (no INSERT/UPDATE/DELETE policy);
 * all writes are the crm_* functions typed in database.types.ts.
 */
import type { CrmCapability, CrmStageId } from "@enginious-hr/domain";

export type CrmCompanyGrantRow = {
  id: string;
  user_id: string;
  company_id: string;
  capabilities: CrmCapability[];
  granted_by: string | null;
  granted_at: string;
  revoked_at: string | null;
  revoked_by: string | null;
  note: string | null;
}

export type CrmAuditLogRow = {
  id: number;
  table_name: string;
  row_id: string | null;
  company_id: string | null;
  action: "insert" | "update" | "delete";
  actor_id: string | null;
  old_row: Record<string, unknown> | null;
  new_row: Record<string, unknown> | null;
  created_at: string;
}

export type CrmCompanySettingsRow = {
  company_id: string;
  reference_code: string;
  default_quote_currency: string;
  response_target_hours: number | null;
  working_calendar: Record<string, unknown> | null;
  duplicate_window_days: number;
  approval_policy: "not_configured" | "not_required" | "required";
  approval_note: string | null;
  owner_email_enabled: boolean;
  /** The IANA zone this company's follow-up deadlines are typed and shown in (absent on a database without migration 20270112000500: then Asia/Dubai). */
  follow_up_time_zone?: string | null;
  updated_by: string | null;
  created_at: string;
  updated_at: string;
}

export type CrmOrganisationKind = "agency" | "client" | "direct";
/** One organisation record can play several roles (migration 20261219000100). `kind` stays as the legacy single role. */
export type CrmOrganisationRole = "agency" | "direct" | "client" | "technology";

export type CrmOrganisationRow = {
  id: string;
  name: string;
  name_key: string;
  kind: CrmOrganisationKind;
  roles: CrmOrganisationRole[];
  country_code: string | null;
  website: string | null;
  website_domain: string | null;
  /** VAT registration number / TRN and trade licence number: text, leading zeros kept (migration 20261220000100). */
  vat_trn: string | null;
  trade_licence_no: string | null;
  place: string | null;
  note: string | null;
  /** The ONE shared outreach priority of the account, 1 to 5 (5 = highest); null = Unrated (migration 20261224000100). */
  outreach_priority: number | null;
  outreach_priority_by: string | null;
  outreach_priority_at: string | null;
  created_by: string | null;
  created_at: string;
  updated_at: string;
  archived_at: string | null;
}

export type CrmLeadSource = "agency_call" | "linkedin" | "direct_client" | "whatsapp" | "instagram" | "website" | "referral" | "other" | "exhibition";

export type CrmOutreachStatus = "not_started" | "in_progress" | "waiting_for_reply" | "meeting_booked" | "inquiry_raised" | "closed";
export type CrmOutreachKind = "call" | "email" | "meeting";
/** Every outcome that can be stored: the seven of the original single list (kept readable as they are) plus the five added with the per-kind lists. */
export type CrmOutreachOutcome = "no_answer" | "spoke" | "left_message" | "sent" | "replied" | "meeting_held" | "not_interested" | "call_back_requested" | "bounced" | "meeting_booked" | "rescheduled" | "no_show";

/** A salesperson's assigned outreach to an account (no inquiry needed). One open row per account and company. */
export type CrmOutreachRow = {
  id: string;
  organisation_id: string;
  company_id: string;
  assigned_to: string;
  assigned_by: string;
  assigned_at: string;
  target_date: string;
  objective: string | null;
  status: CrmOutreachStatus;
  closed_reason: string | null;
  closed_at: string | null;
  last_contact_on: string | null;
  last_contact_kind: CrmOutreachKind | null;
  last_outcome: CrmOutreachOutcome | null;
  next_action: string | null;
  next_due: string | null;
  opportunity_id: string | null;
  /** The account's contact this outreach is with (absent on a database without migration 20270112000300; null = none chosen). */
  contact_id?: string | null;
  created_at: string;
  updated_at: string;
}

/** The append-only history of one outreach. */
export type CrmOutreachEventRow = {
  id: string;
  outreach_id: string;
  company_id: string;
  organisation_id: string;
  kind: "assigned" | "reassigned" | CrmOutreachKind | "status" | "next_action" | "inquiry_linked";
  occurred_on: string;
  outcome: CrmOutreachOutcome | null;
  note: string | null;
  from_user: string | null;
  to_user: string | null;
  from_status: string | null;
  to_status: string | null;
  due_on: string | null;
  opportunity_id: string | null;
  created_by: string;
  created_at: string;
}

/** One Enginious company's profile of an organisation: account owner (null = Unassigned), lead source, exhibition. */
export type CrmAccountProfileRow = {
  id: string;
  organisation_id: string;
  company_id: string;
  owner_id: string | null;
  owner_assigned_by: string | null;
  owner_assigned_at: string | null;
  lead_source: CrmLeadSource | null;
  exhibition: string | null;
  created_at: string;
  updated_at: string;
}

export type CrmContactRow = {
  id: string;
  organisation_id: string | null;
  name: string;
  role_title: string | null;
  email: string | null;
  email_key: string | null;
  phone: string | null;
  created_by: string | null;
  created_at: string;
  updated_at: string;
  archived_at: string | null;
}

export type CrmTechnology = {
  name: string;
  qty: number;
}

export type CrmEventKind = "exhibition" | "conference" | "other";
/** A recurring event (migration 20261224000100). Shared by every company; editions hold the dates and the place. */
export type CrmEventRow = {
  id: string; name: string; name_key: string; kind: CrmEventKind; website: string | null; note: string | null;
  created_by: string | null; created_at: string; updated_at: string; archived_at: string | null;
}
export type CrmEventEditionRow = {
  id: string; event_id: string; start_date: string; end_date: string; city: string | null; country_code: string | null; venue: string | null; note: string | null;
  created_by: string | null; created_at: string; updated_at: string; archived_at: string | null;
}
export type CrmObservationKind = "exhibited" | "did_not_exhibit";
export type CrmAgencyRole = "stand_builder" | "stand_design" | "av_technology" | "fabrication" | "other";
export type CrmObservationRow = {
  id: string; edition_id: string; exhibitor_org_id: string; kind: CrmObservationKind; agency_org_id: string | null; agency_unknown: boolean;
  stand_no: string | null; agency_role: CrmAgencyRole | null; note: string | null; verification: "unverified" | "confirmed";
  created_by: string | null; created_at: string; updated_at: string;
}

export type CrmOpportunityRow = {
  id: string;
  company_id: string;
  /** The event edition this enquiry is linked to, or null (every enquiry made before the link existed is null). */
  event_edition_id: string | null;
  reference: string;
  title: string;
  brief: string | null;
  agency_org_id: string | null;
  client_org_id: string | null;
  source: string;
  owner_id: string;
  created_by: string;
  stage: CrmStageId;
  stage_changed_at: string;
  stage_before_hold: CrmStageId | null;
  stage_before_close: CrmStageId | null;
  waiting_on: "client" | "internal" | null;
  first_response_at: string | null;
  currency: string;
  value: number | string | null; // numeric(14,2) arrives as a string from PostgREST
  /** True when the commercial fields below were returned to this person (owner or a designated authority). False means RESTRICTED: show "Restricted", never "Value not set". Absent on rows that came from elsewhere. */
  commercial_visible?: boolean;
  budget_note: string | null;
  payment_terms: string | null;
  event_start: string | null;
  event_end: string | null;
  install_start: string | null;
  location: string | null;
  technologies: CrmTechnology[];
  scope: string | null;
  exclusions: string | null;
  risks: string[];
  hold_reason: string | null;
  hold_review_date: string | null;
  lost_reason: string | null;
  evidence_type: "purchase_order" | "authorised_email" | null;
  evidence_reference: string | null;
  evidence_date: string | null;
  closed_at: string | null;
  closed_by: string | null;
  availability_state: "unverified" | "awaiting" | "confirmed" | "unavailable";
  availability_by: string | null;
  availability_at: string | null;
  availability_notes: string | null;
  availability_requested_by: string | null;
  availability_requested_at: string | null;
  availability_covers: {
    install_start: string | null;
    event_start: string | null;
    event_end: string | null;
    technologies: CrmTechnology[];
  } | null;
  /**
   * Operations planning (20270102000100_ops_phase2b.sql section 2): the eight fields Sales owns on the enquiry. Optional here because a database that has not had
   * that migration returns none of them: absent reads as "not flagged", never as an error. Written only through crm_set_ops_planning.
   */
  ops_flagged_at?: string | null;
  ops_flagged_by?: string | null;
  ops_decision_date?: string | null;
  /** Database default true. The enquiry being won overrides it on screen: a won enquiry reads as confirmed whatever this says. */
  ops_dates_tentative?: boolean;
  ops_dismantle_date?: string | null;
  /** A subset of engineering, content, programming, installation, warehouse. */
  ops_teams?: string[];
  ops_to_confirm?: string | null;
  /** Written for Operations, who can read it. */
  ops_note?: string | null;
  version: number;
  created_at: string;
  updated_at: string;
}

export type CrmOpportunityContactRow = {
  opportunity_id: string;
  contact_id: string;
  company_id: string;
  role: string | null;
}

export type CrmOpportunityEventRow = {
  id: string;
  opportunity_id: string;
  company_id: string;
  kind: string;
  from_value: string | null;
  to_value: string | null;
  reason: string | null;
  actor_id: string | null;
  created_at: string;
}

export type CrmActivityRow = {
  id: string;
  opportunity_id: string;
  company_id: string;
  kind: "call" | "email" | "meeting" | "note" | "client_response";
  body: string;
  is_internal: boolean;
  occurred_at: string;
  created_by: string;
  created_at: string;
}

export type CrmFollowUpRow = {
  id: string;
  /** Null for a follow-up on an account that has no inquiry (then organisation_id is set). */
  opportunity_id: string | null;
  organisation_id: string | null;
  company_id: string;
  assigned_to: string;
  title: string;
  kind: "call" | "email" | "meeting" | "proposal" | "other";
  due_at: string;
  status: "open" | "done" | "cancelled";
  completed_at: string | null;
  completed_by: string | null;
  outcome: string | null;
  created_by: string;
  created_at: string;
  updated_at: string;
}

export type CrmFileRow = {
  id: string;
  opportunity_id: string;
  company_id: string;
  kind: "file" | "link";
  label: string | null;
  original_name: string | null;
  storage_path: string | null;
  mime_type: string | null;
  size_bytes: number | null;
  url: string | null;
  purpose: "proposal" | "purchase_order" | "authorised_email" | "brief" | "other";
  uploaded_by: string;
  created_at: string;
  deleted_at: string | null;
}

export type CrmProposalRow = {
  id: string;
  opportunity_id: string;
  company_id: string;
  version: number;
  status: "draft" | "sent" | "superseded" | "accepted";
  file_id: string | null;
  note: string | null;
  sent_on: string | null;
  created_by: string;
  created_at: string;
  updated_at: string;
}

export type CrmZohoReferenceRow = {
  opportunity_id: string;
  company_id: string;
  quote_ref: string | null;
  quote_sent_on: string | null;
  invoice_ref: string | null;
  invoice_issued_on: string | null;
  payment_received_on: string | null;
  paid_amount: number | string | null;
  updated_by: string | null;
  updated_at: string;
}

export type CrmApprovalRow = {
  id: string;
  opportunity_id: string;
  company_id: string;
  proposal_id: string | null;
  state: "pending" | "approved" | "changes_requested";
  requested_by: string;
  requested_at: string;
  decided_by: string | null;
  decided_at: string | null;
  instruction: string | null;
}

/** One "this estimate revision was sent to the client" record (migration 20261228000100). Written only by crm_record_estimate_sent. */
export type CrmEstimateSendRow = {
  id: string;
  proposal_id: string;
  opportunity_id: string;
  company_id: string;
  reference: string;
  revision: number;
  sent_on: string;
  recorded_by: string;
  recorded_at: string;
};

export type CrmClosureRow = {
  id: string;
  opportunity_id: string;
  company_id: string;
  outcome: "won" | "lost";
  closed_from_stage: string | null;
  closed_at: string;
  closed_by: string | null;
  value_at_close: number | string | null;
  currency: string | null;
  evidence_type: string | null;
  evidence_reference: string | null;
  evidence_date: string | null;
  lost_reason: string | null;
  reopened_at: string | null;
  reopened_by: string | null;
  reopen_reason: string | null;
};

export type CrmUploadIntent = {
  id: string;
  opportunity_id: string;
  company_id: string;
  original_name: string;
  mime_type: string;
  size_bytes: number;
  purpose: string;
  label: string | null;
  quarantine_path: string;
  final_path: string;
  status: "pending" | "validated" | "rejected" | "registered" | "expired";
  expires_at: string;
};

export type CrmHandoverRow = {
  opportunity_id: string;
  company_id: string;
  pm_user_id: string | null;
  status: "draft" | "ready" | "handed_over";
  notes: string | null;
  prepared_by: string | null;
  prepared_at: string | null;
  handed_over_at: string | null;
  updated_at: string;
}

export type CrmReminderRow = {
  id: string;
  user_id: string;
  company_id: string;
  opportunity_id: string;
  follow_up_id: string | null;
  kind: "follow_up_due" | "follow_up_overdue" | "hold_review_due" | "no_next_action";
  title: string;
  due_at: string | null;
  dedupe_key: string;
  created_at: string;
  read_at: string | null;
  email_status: "not_requested" | "pending" | "sent" | "failed" | "skipped";
  email_attempts: number;
  email_next_attempt_at: string | null;
  email_last_error: string | null;
  email_sent_at: string | null;
}

export type CrmDuplicateCandidateRow = {
  opportunity_id: string;
  company_id: string;
  reference: string;
  title: string;
  stage: string;
  owner_id: string;
  agency_org_id: string | null;
  client_org_id: string | null;
  event_start: string | null;
  event_end: string | null;
  install_start: string | null;
  location: string | null;
  technologies: CrmTechnology[];
  created_at: string;
}

export type CrmReminderEmailClaim = {
  reminder_id: string;
  recipient_email: string;
  recipient_name: string | null;
  title: string;
  kind: string;
  opportunity_reference: string;
  opportunity_title: string;
  due_at: string | null;
  attempt: number;
}

export type CrmReadOnlyTable<Row> = { Row: Row; Insert: Record<string, never>; Update: Record<string, never>; Relationships: [] };
