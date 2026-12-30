/**
 * Hand-written to match supabase/migrations/20260922000000_phase0_foundations.sql,
 * 20260924000000_phase1_contracts_compensation_identity.sql,
 * 20260925000000_phase2_country_policy_engine.sql, and
 * 20260926000000_phase3_leave_and_approvals.sql,
 * 20260927000000_phase4_reimbursements_projects_timesheets.sql, and
 * 20260928000000_phase5_performance_onboarding_documents_assets.sql, and
 * 20260929000000_phase6_letters_payroll_audit_ai_drafts.sql, and
 * 20261101000000_leave_policy_configuration.sql exactly. Once a real
 * Supabase project exists, regenerate this file with `npm run db:types`
 * (root package.json) instead of hand-editing it — see
 * docs/09-extending-the-system.md "adding a table" checklist, which ends
 * with this regeneration step for exactly that reason.
 *
 * `AppRole` also includes 'cto' ahead of schema.sql's migration for it
 * (schema.sql's `app_role` enum already has the value; the corresponding
 * `alter type app_role add value 'cto'` migration lands separately) — cto
 * is a full peer of ceo everywhere in this system.
 */

import type { PbxAuthorshipRow, PbxBudgetHeaderRow, PbxCompanyGrantRow, PbxJson, PbxReadOnlyTable } from "./budget";
import type {
  CrmActivityRow, CrmApprovalRow, CrmAuditLogRow, CrmCompanyGrantRow, CrmCompanySettingsRow, CrmContactRow,
  CrmDuplicateCandidateRow, CrmFileRow, CrmFollowUpRow, CrmHandoverRow, CrmOpportunityContactRow, CrmOpportunityEventRow,
  CrmAccountProfileRow, CrmEventEditionRow, CrmEventRow, CrmObservationRow, CrmOutreachEventRow, CrmOutreachRow, CrmOpportunityRow, CrmOrganisationRow, CrmProposalRow, CrmReadOnlyTable, CrmReminderEmailClaim, CrmReminderRow,
  CrmZohoReferenceRow, CrmClosureRow, CrmUploadIntent,
} from "./crm";
import type {
  InvAuditLogRow, InvAvailabilityCheckRow, InvBalanceRow, InvBinRow, InvCategoryRow, InvCompanyGrantRow, InvCompanySettingsRow, InvCostRow,
  InvCountLineRow, InvCountRow, InvImportLogRow, InvItemRow, InvKitContentRow, InvLabelPrintRow, InvLocationRow, InvMovementLineRow, InvMovementRow,
  InvOperatorLocationRow, InvReadOnlyTable, InvRentalRow, InvRequestLineRow, InvRequestRow, InvReservationRow, InvTechnologyComponentRow,
  InvTechnologyRow, InvTransferRow, InvUnitRow, InvCompanySharingRow, InvProjectNoteRow, InvProjectNoteEventRow, InvProjectNoteStatusRow, InvJson, InvMyEquipmentRow, InvOutstandingRow, InvLegacyAssetRow,
} from "./inventory";
import type {
  ProjAuditLogRow, ProjBookingConflictRow, ProjChangeLogRow, ProjCompanyCalendarRow, ProjCompanyGrantRow, ProjCompanySettingsRow, ProjCompletionReviewRow,
  ProjCompletionRow, ProjDeliverableRow, ProjDirectoryRow, ProjExternalDependencyRow, ProjFeedbackRow, ProjFileRow, ProjHandoverRow, ProjHandoverStatusRow,
  ProjIssuedPlanRow, ProjMemberRow, ProjMessageFeedRow, ProjMessageMentionRow, ProjMessageRow, ProjMessageTombstoneRow, ProjMilestoneProgressRow,
  ProjMilestoneRow, ProjMyCalendarRow, ProjNotificationRow, ProjPersonRow, ProjPlanItemRow, ProjProjectCalendarRow, ProjProjectDetailsRow, ProjProjectPersonRow,
  ProjProjectRow, ProjReadOnlyTable, ProjReadStateRow, ProjSalesLinkRow, ProjScopeChangeCommercialRow, ProjScopeChangeRow, ProjSiteBookingRow,
  ProjTaskAffectedRow, ProjTaskCollaboratorRow, ProjTaskCommentRow, ProjTaskDependencyRow, ProjTaskEventRow, ProjTaskRow, ProjScopeDecisionContextRow, ProjScopeDecisionWaitingRow, ProjTeamRow, ProjUnreadRow, ProjUploadIntent,
} from "./projects";

export type AppRole = "employee" | "line_manager" | "hr_admin" | "finance" | "ceo" | "cto" | "sys_admin";
export type AccountStatus = "invited" | "active" | "deactivated";
export type EmploymentStatus = "active" | "on_leave" | "suspended" | "terminated";
export type EmploymentType = "full_time" | "part_time" | "contractor" | "intern";
export type ContractType = "permanent" | "fixed_term" | "probation" | "contractor";
export type PolicyType =
  | "leave_rules"
  | "overtime_rules"
  | "notice_period"
  | "probation_rules"
  | "working_week"
  | "end_of_service_benefit";
export type PolicyStatus = "draft" | "active" | "superseded";
export type LeaveLedgerEntryType = "accrual" | "deduction" | "adjustment" | "carryover" | "encashment" | "reversal";
export type CompDayEntryType = "earned" | "redeemed" | "expired" | "adjustment" | "reversal";
export type RequestStatus = "draft" | "submitted" | "pending_approval" | "approved" | "rejected" | "cancelled";
export type ApprovalDecision = "pending" | "approved" | "rejected" | "skipped" | "cancelled";
export type ApprovableEntity =
  | "leave_request"
  | "reimbursement_claim"
  | "timesheet"
  | "generated_letter"
  | "onboarding_task"
  | "offboarding_task"
  | "payroll_export_run"
  | "recovery_credit"
  | "leave_change"; // a cancellation, change of dates or return of unused days of approved leave (leave_change_requests)
export type RecoveryCreditEventType = "standard" | "overnight" | "window" | "window_top_up" | "window_reduction";
export type RecoveryDayClassification = "normal_day" | "rest_day" | "public_holiday";
export type RecoveryWindowReviewFlag =
  | "business_travel"
  | "multiple_leads"
  | "forgotten_clock_out"
  | "hr_recorded"
  | "unusual_long_work"
  | "leave_conflict"
  | "manual_conflict";
export type RecoveryAlertType = "long_work" | "window_rollover";
export type RecoveryAlertStatus = "open" | "acknowledged" | "obsolete";
export interface RecoverySchedulerStatus {
  windows_policy_active: boolean;
  open_periods: number;
  open_failures: number;
  last_run: {
    started_at: string;
    finished_at: string | null;
    status: "running" | "succeeded" | "partial" | "failed";
    origin: string;
    employees_examined: number;
    employees_failed: number;
  } | null;
  last_success_at: string | null;
  seconds_since_last_success: number | null;
  stale: boolean;
  pg_cron_installed: boolean;
  pg_cron_job: { jobid: number; jobname: string; schedule: string; active: boolean } | null;
  expected_interval_minutes: number;
  /** First 8 characters of this database's fingerprint — compare with the Supabase SQL Editor to confirm which project the app is bound to. */
  database_fingerprint: string | null;
  /** Verified (not assumed): job exists and is active, and a recent run started by pg_cron succeeded. */
  scheduler_ready: { ready: boolean; reasons: string[]; last_pg_cron_success_at: string | null };
  /** What the processor still has to finish; the scheduler may only be retired when all are zero. */
  work_remaining: {
    open_periods: number;
    open_windowed_sessions: number;
    unresolved_failures: number;
    unrouted_window_requests: number;
  };
}

export interface RecoveryLiveSummary {
  linked: boolean;
  as_of?: string;
  timezone?: string;
  country_code?: string;
  clock_status?: "clocked_in" | "clocked_out" | "not_started";
  open_since?: string | null;
  work_mode?: AttendanceWorkMode | null;
  project_name?: string | null;
  windowed?: boolean;
  period?: {
    started_at: string;
    elapsed_seconds: number;
    recorded_seconds: number;
    rest_completes_at: string | null;
    rollover_count: number;
    long_work_warning: boolean;
    alert_work_hours: number;
    rest_gap_hours: number;
  } | null;
  window?: {
    index: number;
    started_at: string;
    ends_at: string;
    recorded_seconds: number;
    closed: boolean;
    classification: RecoveryDayClassification;
    entitlement_days: number;
    review_flags: RecoveryWindowReviewFlag[];
    request_status: RequestStatus | null;
  } | null;
}

export interface AttendanceRegisterRow {
  employee_id: string;
  employee_name: string;
  country_code: string;
  timezone: string;
  clock_status: "clocked_in" | "clocked_out" | "not_started";
  attendance_status: "not_recorded" | "present" | "absent" | "leave" | "partial_day";
  attendance_source: string | null;
  work_modes: AttendanceWorkMode[];
  first_clock_in: string | null;
  last_clock_out: string | null;
  recorded_seconds: string | number;
  is_provisional: boolean;
  open_since: string | null;
  session_count: number;
  recovery_summary: "none" | "awaiting_closure" | "awaiting_approval" | "approved" | "needs_review";
  review_flags: RecoveryWindowReviewFlag[];
  open_alert_count: number;
  presence_conflict: string | null;
  on_leave: boolean;
  hr_recorded: boolean;
  manual_hours: string | null;
}

export type RecoveryCreditApplicantRoute = "employee_lead_then_hr" | "manager_hr_direct" | "hr_admin_ceo_cto_queue" | "self_led_hr_direct";
export type AttendanceWorkMode = "office" | "wfh" | "site_work" | "client_meeting" | "business_travel";
export type AttendanceLocationEvent = "segment_start" | "segment_end";
export type AttendanceLocationPermissionStatus = "granted" | "denied" | "unavailable" | "timeout";
export type DocumentStatus = "valid" | "expiring_soon" | "expired";
export type AssetStatus = "in_stock" | "issued" | "under_repair" | "retired";
export type LetterStatus = "draft" | "pending_approval" | "issued" | "void";
export type AiDraftStatus = "draft" | "authorized" | "rejected" | "discarded";

/** Leave balance confirmation (20270123000900): hand-written, read-only for the API (the RPCs are the only writers). */
export type LeaveBalanceConfirmationRow = {
  id: string;
  employee_id: string;
  company_id: string;
  leave_kind: "annual" | "recovery";
  kind: "confirmation" | "correction";
  status: "current" | "superseded";
  outcome: "confirmed" | "needs_review";
  supersedes_id: string | null;
  confirmed_through: string;
  hr_figure: string;
  ledger_figure: string;
  posted_delta: string;
  resulting_balance: string;
  future_deducted_days: string;
  pending_request_days: string;
  mode: "fresh_start" | "imported_balance" | null;
  entitlement_covered: string | null;
  grant_due: string;
  basis: unknown;
  basis_missing_reason: string | null;
  breakdown: unknown;
  unclassified_days: string;
  reason: string | null;
  boundary_at: string;
  evidence_token: string;
  request_hash: string;
  idempotency_key: string;
  created_by: string;
  created_at: string;
}
/** Recovery credit classification (20270123001000). */
export type RecoveryCreditClassificationRow = {
  id: string;
  employee_id: string;
  company_id: string;
  credit_id: string;
  confirmation_id: string | null;
  classified_days: string;
  lapsing_days: string;
  breakdown: unknown;
  reversal_id: string;
  reason: string;
  boundary_at: string;
  created_by: string;
  created_at: string;
}
/** One row of hr_leave_balance_status (20270123001100). */
export type LeaveBalanceStatusRow = {
  employee_id: string;
  company_id: string;
  annual_status: "pending" | "confirmed" | "needs_review";
  annual_reason: string | null;
  recovery_status: "pending" | "confirmed" | "needs_review";
  recovery_reason: string | null;
  annual_confirmed_through: string | null;
  recovery_confirmed_through: string | null;
  hire_date: string;
  country_code: string;
}
/** What the browser/server action sends to hr_confirm_leave_balances for Annual Leave: ONLY the figure, the mode and the server-issued basis id. The entitlement figures live in leave_entitlement_bases (issued by lbc_issue_entitlement_basis, one use, 15 minutes); any other key is ignored by the database. */
export interface LeaveBalanceConfirmAnnualInput {
  figure: number;
  mode: "fresh_start" | "imported_balance";
  basis_id: string;
  /** @deprecated ignored by the database since the basis is server-issued; remove from callers. */
  entitlement_covered?: number | null;
  /** @deprecated ignored by the database. */
  grant_due?: number;
  /** @deprecated ignored by the database. */
  basis?: Record<string, unknown>;
  /** @deprecated ignored by the database. */
  basis_missing_reason?: string | null;
}
export interface LeaveBalanceConfirmRecoveryInput {
  figure: number;
  breakdown?: { days: number; earned_date?: string | null; expiry_date?: string | null; note?: string | null }[];
  acknowledge_unclassified?: boolean;
}

export interface Database {
  public: {
    Tables: {
      countries: {
        Row: {
          code: string;
          name: string;
          default_currency: string;
          week_start_day: number;
          working_weekdays: number[] | null;
          created_at: string;
        };
        Insert: {
          code: string;
          name: string;
          default_currency: string;
          week_start_day?: number;
          working_weekdays?: number[] | null;
        };
        Update: Partial<Database["public"]["Tables"]["countries"]["Insert"]>;
        Relationships: [];
      };
      companies: {
        Row: {
          id: string;
          legal_name: string;
          country_code: string;
          registration_no: string | null;
          default_currency: string;
          is_active: boolean;
          created_at: string;
          updated_at: string;
          deleted_at: string | null;
          deleted_by: string | null;
        };
        Insert: {
          id?: string;
          legal_name: string;
          country_code: string;
          registration_no?: string | null;
          default_currency: string;
          is_active?: boolean;
          deleted_at?: string | null;
          deleted_by?: string | null;
        };
        Update: Partial<Database["public"]["Tables"]["companies"]["Insert"]>;
        Relationships: [];
      };
      departments: {
        Row: {
          id: string;
          company_id: string;
          name: string;
          parent_department_id: string | null;
          created_at: string;
          updated_at: string;
          deleted_at: string | null;
        };
        Insert: {
          id?: string;
          company_id: string;
          name: string;
          parent_department_id?: string | null;
        };
        Update: Partial<Database["public"]["Tables"]["departments"]["Insert"]>;
        Relationships: [];
      };
      profiles: {
        Row: {
          id: string;
          email: string;
          full_name: string | null;
          locale: string;
          is_active: boolean;
          account_status: AccountStatus;
          status_reason: string | null;
          status_changed_by: string | null;
          status_changed_at: string | null;
          created_at: string;
          updated_at: string;
        };
        Insert: {
          id: string;
          email: string;
          full_name?: string | null;
          locale?: string;
          is_active?: boolean;
          account_status?: AccountStatus;
        };
        // status_reason/status_changed_by/status_changed_at are never set
        // directly by application code — only set_account_status() (a
        // SECURITY DEFINER RPC) writes them, same reasoning as audit_log's
        // Insert type below. They are not readable directly either (column
        // privileges, migration 20261216000400): a System Administrator reads
        // them through account_status_details(). Never `select *` on profiles.
        Update: Partial<Database["public"]["Tables"]["profiles"]["Insert"]>;
        Relationships: [];
      };
      user_roles: {
        Row: {
          id: string;
          user_id: string;
          role: AppRole;
          company_id: string | null;
          country_code: string | null;
          granted_by: string | null;
          granted_at: string;
          revoked_at: string | null;
        };
        Insert: {
          id?: string;
          user_id: string;
          role: AppRole;
          company_id?: string | null;
          country_code?: string | null;
          granted_by?: string | null;
        };
        Update: Partial<Database["public"]["Tables"]["user_roles"]["Insert"]> & { revoked_at?: string | null };
        Relationships: [];
      };
      employees: {
        Row: {
          id: string;
          user_id: string | null;
          employee_number: string;
          company_id: string;
          country_code: string;
          department_id: string | null;
          manager_id: string | null;
          first_name: string;
          last_name: string;
          personal_email: string | null;
          phone: string | null;
          date_of_birth: string | null;
          nationality: string | null;
          gender: string | null;
          hire_date: string;
          termination_date: string | null;
          employment_status: EmploymentStatus;
          employment_type: EmploymentType;
          job_title: string | null;
          cost_center: string | null;
          work_location: string | null;
          recognised_prior_service_years: number | null;
          is_first_ever_employment: boolean | null;
          created_at: string;
          created_by: string | null;
          updated_at: string;
          updated_by: string | null;
          deleted_at: string | null;
          deleted_by: string | null;
        };
        Insert: {
          id?: string;
          user_id?: string | null;
          employee_number?: string;
          company_id: string;
          country_code: string;
          department_id?: string | null;
          manager_id?: string | null;
          first_name: string;
          last_name: string;
          personal_email?: string | null;
          phone?: string | null;
          date_of_birth?: string | null;
          nationality?: string | null;
          gender?: string | null;
          hire_date: string;
          termination_date?: string | null;
          employment_status?: EmploymentStatus;
          employment_type?: EmploymentType;
          job_title?: string | null;
          cost_center?: string | null;
          work_location?: string | null;
          recognised_prior_service_years?: number | null;
          is_first_ever_employment?: boolean | null;
        };
        Update: Partial<Database["public"]["Tables"]["employees"]["Insert"]> & {
          deleted_at?: string | null;
          deleted_by?: string | null;
        };
        Relationships: [];
      };
      employment_contracts: {
        Row: {
          id: string;
          employee_id: string;
          contract_type: ContractType;
          start_date: string;
          end_date: string | null;
          notice_period_days: number;
          probation_choice: string | null;
          notice_confirmed: boolean;
          probation_end_date: string | null;
          document_file_path: string | null;
          is_current: boolean;
          superseded_by: string | null;
          version_no: number;
          fte_fraction: number;
          created_at: string;
          created_by: string;
        };
        Insert: {
          id?: string;
          employee_id: string;
          contract_type: ContractType;
          start_date: string;
          end_date?: string | null;
          notice_period_days?: number;
          probation_choice?: string | null;
          notice_confirmed?: boolean;
          probation_end_date?: string | null;
          document_file_path?: string | null;
          is_current?: boolean;
          superseded_by?: string | null;
          version_no: number;
          fte_fraction?: number;
          created_by: string;
        };
        Update: Partial<Database["public"]["Tables"]["employment_contracts"]["Insert"]>;
        Relationships: [];
      };
      compensation_details: {
        Row: {
          id: string;
          employee_id: string;
          effective_from: string;
          effective_to: string | null;
          base_salary: string;
          currency: string;
          allowances: Record<string, unknown>;
          payment_method: string | null;
          bank_name: string | null;
          bank_iban: string | null;
          bank_swift: string | null;
          is_current: boolean;
          superseded_by: string | null;
          created_at: string;
          created_by: string;
        };
        Insert: {
          id?: string;
          employee_id: string;
          effective_from: string;
          effective_to?: string | null;
          base_salary: number;
          currency: string;
          allowances?: Record<string, unknown>;
          payment_method?: string | null;
          bank_name?: string | null;
          bank_iban?: string | null;
          bank_swift?: string | null;
          is_current?: boolean;
          superseded_by?: string | null;
          created_by: string;
        };
        Update: Partial<Database["public"]["Tables"]["compensation_details"]["Insert"]>;
        Relationships: [];
      };
      compensation_corrections: {
        Row: {
          id: string;
          company_id: string;
          employee_id: string;
          compensation_id: string;
          request_key: string;
          previous_effective_from: string;
          previous_base_salary: string;
          previous_allowances: Record<string, unknown>;
          new_effective_from: string;
          new_base_salary: string;
          new_allowances: Record<string, unknown>;
          currency: string;
          reason: string;
          corrected_by: string;
          corrected_at: string;
          /** payroll_runs, final_settlement, pending_changes, in_force_today_before and in_force_today_after, as they were when the correction was saved. */
          impact: Record<string, unknown>;
        };
        Insert: Record<string, never>;
        Update: Record<string, never>;
        Relationships: [];
      };
      employee_career_events: {
        Row: {
          id: string;
          employee_id: string;
          event_type: "promotion" | "title_change" | "salary_change";
          effective_date: string;
          previous_job_title: string | null;
          new_job_title: string | null;
          previous_base_salary: string | null;
          new_base_salary: string | null;
          previous_allowances: Record<string, unknown> | null;
          new_allowances: Record<string, unknown> | null;
          currency: string | null;
          note: string | null;
          created_at: string;
          created_by: string;
          /** Null = scheduled (a change dated in the future, not yet in force); a time = applied. */
          applied_at: string | null;
          /** The pay version that was current when a pay change was recorded; a scheduled change is applied only while it still is. */
          base_compensation_id: string | null;
          /** Set when the daily job held the change back because pay moved on; null otherwise. */
          conflict_reason: string | null;
          conflict_at: string | null;
          /** Set when HR cancelled a scheduled change. */
          dismissed_at: string | null;
          dismissed_by: string | null;
        };
        Insert: {
          id?: string;
          employee_id: string;
          event_type: "promotion" | "title_change" | "salary_change";
          effective_date: string;
          previous_job_title?: string | null;
          new_job_title?: string | null;
          previous_base_salary?: number | null;
          new_base_salary?: number | null;
          previous_allowances?: Record<string, unknown> | null;
          new_allowances?: Record<string, unknown> | null;
          currency?: string | null;
          note?: string | null;
          created_by: string;
          applied_at?: string | null;
          base_compensation_id?: string | null;
          conflict_reason?: string | null;
          conflict_at?: string | null;
          dismissed_at?: string | null;
          dismissed_by?: string | null;
        };
        Update: Partial<Database["public"]["Tables"]["employee_career_events"]["Insert"]>;
        Relationships: [];
      };
      employee_loans: {
        Row: {
          id: string;
          employee_id: string;
          loan_type: "loan" | "cash_advance";
          amount: string;
          currency: string;
          issued_date: string;
          note: string | null;
          created_at: string;
          created_by: string;
        };
        Insert: {
          id?: string;
          employee_id: string;
          loan_type: "loan" | "cash_advance";
          amount: number;
          currency: string;
          issued_date: string;
          note?: string | null;
          created_by: string;
        };
        Update: Partial<Database["public"]["Tables"]["employee_loans"]["Insert"]>;
        Relationships: [];
      };
      identity_documents: {
        Row: {
          id: string;
          employee_id: string;
          document_type: string;
          document_number: string;
          issuing_country: string | null;
          issue_date: string | null;
          expiry_date: string | null;
          file_path: string | null;
          is_current: boolean;
          created_at: string;
          created_by: string;
        };
        Insert: {
          id?: string;
          employee_id: string;
          document_type: string;
          document_number: string;
          issuing_country?: string | null;
          issue_date?: string | null;
          expiry_date?: string | null;
          file_path?: string | null;
          is_current?: boolean;
          created_by: string;
        };
        Update: Partial<Database["public"]["Tables"]["identity_documents"]["Insert"]>;
        Relationships: [];
      };
      employee_insurance_policies: {
        Row: {
          id: string;
          employee_id: string;
          insurance_name: string;
          policy_number: string;
          expiry_date: string | null;
          file_path: string | null;
          created_at: string;
          created_by: string;
        };
        Insert: {
          id?: string;
          employee_id: string;
          insurance_name: string;
          policy_number: string;
          expiry_date?: string | null;
          file_path?: string | null;
          created_by: string;
        };
        Update: Partial<Database["public"]["Tables"]["employee_insurance_policies"]["Insert"]>;
        Relationships: [];
      };
      policy_versions: {
        Row: {
          id: string;
          country_code: string;
          policy_type: PolicyType;
          version_no: number;
          effective_from: string;
          effective_to: string | null;
          status: PolicyStatus;
          payload: Record<string, unknown>;
          created_by: string;
          approved_by: string | null;
          approved_at: string | null;
          created_at: string;
          updated_at: string;
          activation_record: Record<string, unknown> | null;
        };
        Insert: {
          id?: string;
          country_code: string;
          policy_type: PolicyType;
          version_no: number;
          effective_from: string;
          effective_to?: string | null;
          status?: PolicyStatus;
          payload: Record<string, unknown>;
          created_by: string;
        };
        Update: {
          status?: PolicyStatus;
          payload?: Record<string, unknown>;
          /** Editable on a DRAFT by an HR Admin only (RLS + guard_policy_version_update). */
          effective_from?: string;
          effective_to?: string | null;
          approved_by?: string | null;
          approved_at?: string | null;
        };
        Relationships: [];
      };
      policy_leave_types: {
        Row: {
          id: string;
          policy_version_id: string;
          leave_type_code: string;
          name: string;
          accrual_method: string;
          accrual_rate_per_period: string | null;
          max_balance_days: string | null;
          carryover_max_days: string | null;
          carryover_expiry_months: number | null;
          min_service_days_to_accrue: number | null;
          requires_medical_cert_after_days: number | null;
          approval_levels_required: number;
          gender_restricted: string | null;
          updated_at: string;
        };
        Insert: {
          id?: string;
          policy_version_id: string;
          leave_type_code: string;
          name: string;
          accrual_method: string;
          accrual_rate_per_period?: number | null;
          max_balance_days?: number | null;
          carryover_max_days?: number | null;
          carryover_expiry_months?: number | null;
          min_service_days_to_accrue?: number | null;
          requires_medical_cert_after_days?: number | null;
          approval_levels_required?: number;
          gender_restricted?: string | null;
        };
        Update: Partial<Database["public"]["Tables"]["policy_leave_types"]["Insert"]>;
        Relationships: [];
      };
      public_holidays: {
        Row: {
          id: string;
          country_code: string;
          holiday_date: string;
          name: string;
          is_paid: boolean;
          updated_at: string;
        };
        Insert: {
          id?: string;
          country_code: string;
          holiday_date: string;
          name: string;
          is_paid?: boolean;
        };
        Update: Partial<Database["public"]["Tables"]["public_holidays"]["Insert"]>;
        Relationships: [];
      };
      leave_day_work_confirmations: {
        Row: {
          id: string;
          leave_request_id: string;
          local_date: string;
          employee_id: string;
          company_id: string;
          confirmed_days: number;
          note: string;
          confirmed_by: string;
          confirmed_at: string;
        };
        Insert: Record<string, never>; // written only by manager_confirm_leave_day_work
        Update: Record<string, never>;
        Relationships: [];
      };
      leave_requests: {
        Row: {
          id: string;
          employee_id: string;
          leave_type_code: string;
          start_date: string;
          end_date: string;
          employment_ended_on: string | null;
          returned_last_day: string | null;
          returned_half: boolean;
          half_day_start: boolean;
          half_day_end: boolean;
          total_days: string;
          reason: string | null;
          status: RequestStatus;
          submitted_at: string;
          decided_at: string | null;
          created_at: string;
          deleted_at: string | null;
        };
        Insert: {
          id?: string;
          employee_id: string;
          leave_type_code: string;
          start_date: string;
          end_date: string;
          half_day_start?: boolean;
          half_day_end?: boolean;
          total_days: number;
          reason?: string | null;
        };
        Update: { status?: RequestStatus; decided_at?: string | null };
        Relationships: [];
      };
      leave_ledger: {
        Row: {
          id: string;
          employee_id: string;
          leave_type_code: string;
          txn_date: string;
          entry_type: LeaveLedgerEntryType;
          amount_days: string;
          reference_type: string | null;
          reference_id: string | null;
          reversal_of_id: string | null;
          note: string | null;
          created_by: string;
          created_at: string;
          idempotency_key: string | null;
        };
        Insert: {
          id?: string;
          employee_id: string;
          leave_type_code: string;
          txn_date: string;
          entry_type: LeaveLedgerEntryType;
          amount_days: number;
          reference_type?: string | null;
          reference_id?: string | null;
          reversal_of_id?: string | null;
          note?: string | null;
          created_by: string;
          idempotency_key?: string | null;
        };
        Update: Record<string, never>; // append-only — no UPDATE policy exists
        Relationships: [];
      };
      comp_day_ledger: {
        Row: {
          id: string;
          employee_id: string;
          txn_date: string;
          entry_type: CompDayEntryType;
          days: string;
          source: string | null;
          expiry_date: string | null;
          reference_type: string | null;
          reference_id: string | null;
          reversal_of_id: string | null;
          created_by: string;
          created_at: string;
          idempotency_key: string | null;
          note: string | null;
        };
        Insert: {
          id?: string;
          employee_id: string;
          txn_date: string;
          entry_type: CompDayEntryType;
          days: number;
          source?: string | null;
          expiry_date?: string | null;
          reference_type?: string | null;
          reference_id?: string | null;
          reversal_of_id?: string | null;
          created_by: string;
          idempotency_key?: string | null;
          note?: string | null;
        };
        Update: Record<string, never>; // append-only — no UPDATE policy exists
        Relationships: [];
      };
      deduction_priority_rules: {
        Row: {
          id: string;
          company_id: string | null;
          country_code: string | null;
          leave_type_code: string;
          source_ledger: "comp_day" | "leave_ledger";
          priority_order: number;
          effective_from: string;
        };
        Insert: {
          id?: string;
          company_id?: string | null;
          country_code?: string | null;
          leave_type_code: string;
          source_ledger: "comp_day" | "leave_ledger";
          priority_order: number;
          effective_from?: string;
        };
        Update: Partial<Database["public"]["Tables"]["deduction_priority_rules"]["Insert"]>;
        Relationships: [];
      };
      approval_workflows: {
        Row: {
          id: string;
          company_id: string | null;
          country_code: string | null;
          entity_type: ApprovableEntity;
          name: string;
          is_active: boolean;
          created_at: string;
        };
        Insert: {
          id?: string;
          company_id?: string | null;
          country_code?: string | null;
          entity_type: ApprovableEntity;
          name: string;
          is_active?: boolean;
        };
        Update: Partial<Database["public"]["Tables"]["approval_workflows"]["Insert"]>;
        Relationships: [];
      };
      approval_workflow_steps: {
        Row: {
          id: string;
          workflow_id: string;
          step_order: number;
          approver_type: string;
          condition: Record<string, unknown> | null;
        };
        Insert: {
          id?: string;
          workflow_id: string;
          step_order: number;
          approver_type: string;
          condition?: Record<string, unknown> | null;
        };
        Update: Partial<Database["public"]["Tables"]["approval_workflow_steps"]["Insert"]>;
        Relationships: [];
      };
      approvals: {
        Row: {
          id: string;
          entity_type: ApprovableEntity;
          entity_id: string;
          workflow_id: string | null;
          step_order: number;
          approver_id: string | null;
          queue_roles: AppRole[] | null;
          decision: ApprovalDecision;
          decided_at: string | null;
          comments: string | null;
          created_at: string;
        };
        Insert: {
          id?: string;
          entity_type: ApprovableEntity;
          entity_id: string;
          workflow_id?: string | null;
          step_order: number;
          approver_id?: string | null;
          queue_roles?: AppRole[] | null;
          decision?: ApprovalDecision;
          comments?: string | null;
        };
        Update: Record<string, never>; // no UPDATE policy — only decide_leave_approval() writes decisions
        Relationships: [];
      };
      projects: {
        Row: {
          id: string;
          company_id: string;
          code: string;
          name: string;
          client_name: string | null;
          is_billable: boolean;
          is_active: boolean;
          deleted_at: string | null;
        };
        Insert: {
          id?: string;
          company_id: string;
          code: string;
          name: string;
          client_name?: string | null;
          is_billable?: boolean;
          is_active?: boolean;
        };
        Update: Partial<Database["public"]["Tables"]["projects"]["Insert"]>;
        Relationships: [];
      };
      project_allocations: {
        Row: {
          id: string;
          employee_id: string;
          project_id: string;
          allocation_percent: string;
          start_date: string;
          end_date: string | null;
        };
        Insert: {
          id?: string;
          employee_id: string;
          project_id: string;
          allocation_percent: number;
          start_date: string;
          end_date?: string | null;
        };
        Update: Partial<Database["public"]["Tables"]["project_allocations"]["Insert"]>;
        Relationships: [];
      };
      reimbursement_claims: {
        Row: {
          id: string;
          employee_id: string;
          claim_date: string;
          currency: string;
          total_amount: string;
          status: RequestStatus;
          submitted_at: string | null;
          decided_at: string | null;
          created_at: string;
          deleted_at: string | null;
        };
        Insert: {
          id?: string;
          employee_id: string;
          claim_date?: string;
          currency: string;
        };
        Update: { status?: RequestStatus; submitted_at?: string | null; decided_at?: string | null };
        Relationships: [];
      };
      reimbursement_claim_lines: {
        Row: {
          id: string;
          claim_id: string;
          line_no: number;
          expense_date: string;
          category: string;
          amount: string;
          description: string | null;
          project_id: string | null;
          cost_center: string | null;
          receipt_file_path: string | null;
        };
        Insert: {
          id?: string;
          claim_id: string;
          line_no: number;
          expense_date: string;
          category: string;
          amount: number;
          description?: string | null;
          project_id?: string | null;
          cost_center?: string | null;
          receipt_file_path?: string | null;
        };
        Update: Partial<Database["public"]["Tables"]["reimbursement_claim_lines"]["Insert"]>;
        Relationships: [];
      };
      timesheets: {
        Row: {
          id: string;
          employee_id: string;
          period_start: string;
          period_end: string;
          status: RequestStatus;
          submitted_at: string | null;
          decided_at: string | null;
        };
        Insert: {
          id?: string;
          employee_id: string;
          period_start: string;
          period_end: string;
        };
        Update: { status?: RequestStatus; submitted_at?: string | null; decided_at?: string | null };
        Relationships: [];
      };
      timesheet_entries: {
        Row: {
          id: string;
          timesheet_id: string;
          work_date: string;
          project_id: string | null;
          task_description: string | null;
          hours: string;
          is_billable: boolean;
        };
        Insert: {
          id?: string;
          timesheet_id: string;
          work_date: string;
          project_id?: string | null;
          task_description?: string | null;
          hours: number;
          is_billable?: boolean;
        };
        Update: Partial<Database["public"]["Tables"]["timesheet_entries"]["Insert"]>;
        Relationships: [];
      };
      attendance_records: {
        Row: {
          id: string;
          employee_id: string;
          work_date: string;
          clock_in: string | null;
          clock_out: string | null;
          hours_worked: string | null;
          status: string;
          work_mode: string | null;
          source: string;
          completed_normal_scheduled_day: boolean | null;
          active_hours_after_midnight: string | null;
          presence_conflict: string | null;
        };
        Insert: {
          id?: string;
          employee_id: string;
          work_date: string;
          clock_in?: string | null;
          clock_out?: string | null;
          hours_worked?: number | null;
          status?: string;
          work_mode?: string | null;
          source?: string;
          completed_normal_scheduled_day?: boolean | null;
          active_hours_after_midnight?: number | null;
          presence_conflict?: string | null;
        };
        Update: Partial<Database["public"]["Tables"]["attendance_records"]["Insert"]>;
        Relationships: [];
      };
      attendance_sessions: {
        Row: {
          id: string;
          employee_id: string;
          clock_in_at: string;
          clock_out_at: string | null;
          status: "open" | "closed";
          hr_closed_by: string | null;
          hr_closed_at: string | null;
          hr_closed_reason: string | null;
          created_at: string;
          recovery_model: "legacy" | "windowed";
          recorded_by_hr: boolean;
          recorded_by_hr_by: string | null;
          recorded_by_hr_at: string | null;
          recorded_by_hr_reason: string | null;
        };
        Insert: {
          id?: string;
          employee_id: string;
        };
        Update: Record<string, never>; // no UPDATE policy — clock_out()/hr_close_attendance_session() (both SECURITY DEFINER) are the only mutators
        Relationships: [];
      };
      attendance_segments: {
        Row: {
          id: string;
          session_id: string;
          employee_id: string;
          work_mode: AttendanceWorkMode;
          project_name: string | null;
          project_lead_employee_id: string | null;
          segment_start: string;
          segment_end: string | null;
          created_at: string;
        };
        Insert: {
          id?: string;
          session_id: string;
          employee_id: string;
          work_mode: AttendanceWorkMode;
          project_name?: string | null;
          project_lead_employee_id?: string | null;
          segment_start?: string;
        };
        Update: Record<string, never>; // no UPDATE policy — clock_in()/switch_work_segment()/clock_out()/hr_close_attendance_session() are the only mutators
        Relationships: [];
      };
      attendance_locations: {
        Row: {
          id: string;
          segment_id: string;
          event: AttendanceLocationEvent;
          latitude: string | null;
          longitude: string | null;
          accuracy_meters: string | null;
          permission_status: AttendanceLocationPermissionStatus;
          captured_at: string;
        };
        Insert: {
          id?: string;
          segment_id: string;
          event: AttendanceLocationEvent;
          latitude?: number | null;
          longitude?: number | null;
          accuracy_meters?: number | null;
          permission_status: AttendanceLocationPermissionStatus;
        };
        Update: Record<string, never>; // no UPDATE policy — record_attendance_location() (SECURITY DEFINER) is the only mutator
        Relationships: [];
      };
      recovery_credit_requests: {
        Row: {
          id: string;
          employee_id: string;
          attendance_record_id: string | null;
          segment_id: string | null;
          work_date: string;
          event_type: RecoveryCreditEventType;
          proposed_days: string;
          status: RequestStatus;
          submitted_at: string;
          decided_at: string | null;
          created_by: string;
          comp_day_ledger_id: string | null;
          created_at: string;
          correction_reason: string | null;
          checked_with: string | null;
          corrected_by: string | null;
          corrected_at: string | null;
          work_mode: string | null;
          project_name: string | null;
          project_lead_employee_id: string | null;
          applicant_route: RecoveryCreditApplicantRoute | null;
          awaiting_project_lead: boolean;
          needs_policy_review: boolean;
          routing_issue: string | null;
          recovery_window_id: string | null;
          window_revision_no: number | null;
          adjusts_request_id: string | null;
          consumption_ack_by: string | null;
          consumption_ack_at: string | null;
          consumption_ack_note: string | null;
        };
        Insert: {
          id?: string;
          employee_id: string;
          attendance_record_id?: string | null;
          segment_id?: string | null;
          work_date: string;
          event_type: RecoveryCreditEventType;
          proposed_days: number;
          status?: RequestStatus;
          created_by: string;
          work_mode?: string | null;
          project_name?: string | null;
          project_lead_employee_id?: string | null;
          applicant_route?: RecoveryCreditApplicantRoute | null;
          awaiting_project_lead?: boolean;
          needs_policy_review?: boolean;
          routing_issue?: string | null;
        };
        Update: Partial<Database["public"]["Tables"]["recovery_credit_requests"]["Insert"]> & {
          decided_at?: string | null;
          comp_day_ledger_id?: string | null;
          correction_reason?: string | null;
          checked_with?: string | null;
          corrected_by?: string | null;
          corrected_at?: string | null;
        };
        Relationships: [];
      };
      // ---- Recovery Leave windows redesign (migration 20261108000000). Read-only
      // for every signed-in user: all writes are SECURITY DEFINER functions.
      recovery_periods: {
        Row: {
          id: string;
          employee_id: string;
          company_id: string;
          country_code: string;
          timezone: string;
          policy_version_id: string;
          rules: Record<string, unknown>;
          started_at: string;
          last_work_end_at: string;
          has_open_session: boolean;
          rest_completes_at: string | null;
          status: "open" | "ended" | "superseded";
          ended_at: string | null;
          recorded_seconds: string;
          elapsed_seconds: string;
          created_at: string;
          updated_at: string;
        };
        Insert: Record<string, never>;
        Update: Record<string, never>;
        Relationships: [];
      };
      recovery_windows: {
        Row: {
          id: string;
          period_id: string;
          employee_id: string;
          company_id: string;
          window_index: number;
          window_start: string;
          window_end: string;
          recorded_seconds: string;
          status: "open" | "closed";
          closed_at: string | null;
          closed_reason: "elapsed_window" | "rest" | null;
          starting_local_date: string;
          country_code: string;
          timezone: string;
          classification: RecoveryDayClassification;
          holiday_name: string | null;
          policy_version_id: string;
          entitlement_days: string;
          band: "none" | "half" | "full";
          review_flags: RecoveryWindowReviewFlag[];
          hr_verification_required: boolean;
          hr_verified_by: string | null;
          hr_verified_at: string | null;
          hr_verification_note: string | null;
          revision_no: number;
          created_at: string;
          updated_at: string;
        };
        Insert: Record<string, never>;
        Update: Record<string, never>;
        Relationships: [];
      };
      recovery_window_allocations: {
        Row: {
          id: string;
          window_id: string;
          employee_id: string;
          session_id: string;
          segment_id: string;
          work_mode: AttendanceWorkMode;
          project_name: string | null;
          project_lead_employee_id: string | null;
          alloc_start: string;
          alloc_end: string;
          seconds: string;
        };
        Insert: Record<string, never>;
        Update: Record<string, never>;
        Relationships: [];
      };
      recovery_window_revisions: {
        Row: {
          id: string;
          window_id: string;
          revision_no: number;
          recorded_seconds: string;
          entitlement_days: string;
          classification: RecoveryDayClassification;
          starting_local_date: string;
          review_flags: RecoveryWindowReviewFlag[];
          reason: string;
          actor_id: string | null;
          origin: string;
          previous_facts: Record<string, unknown> | null;
          created_at: string;
        };
        Insert: Record<string, never>;
        Update: Record<string, never>;
        Relationships: [];
      };
      hr_queue_acknowledgements: {
        Row: {
          id: string;
          company_id: string;
          employee_id: string;
          kind: "contract_end" | "probation" | "employee_document" | "identity_document" | "attendance";
          source_id: string;
          source_date: string;
          note: string | null;
          acknowledged_by: string;
          acknowledged_at: string;
        };
        Insert: Record<string, never>;
        Update: Record<string, never>;
        Relationships: [];
      };
      employee_onboarding_plans: {
        Row: {
          id: string;
          employee_id: string;
          company_id: string;
          invite_email: string | null;
          hr_roles: { role: string; companyId: string }[];
          module_grants: { module: string; companyId: string; capabilities: string[]; note?: string | null }[];
          prepared_by: string;
          prepared_at: string;
          updated_by: string | null;
          updated_at: string;
          reviewed_by: string | null;
          reviewed_at: string | null;
        };
        Insert: {
          employee_id: string;
          company_id: string;
          invite_email?: string | null;
          hr_roles?: { role: string; companyId: string }[];
          module_grants?: { module: string; companyId: string; capabilities: string[]; note?: string | null }[];
          prepared_by: string;
          updated_by?: string | null;
          updated_at?: string;
          reviewed_by?: string | null;
          reviewed_at?: string | null;
        };
        Update: {
          invite_email?: string | null;
          hr_roles?: { role: string; companyId: string }[];
          module_grants?: { module: string; companyId: string; capabilities: string[]; note?: string | null }[];
          updated_by?: string | null;
          updated_at?: string;
          reviewed_by?: string | null;
          reviewed_at?: string | null;
        };
        Relationships: [];
      };
      recovery_alerts: {
        Row: {
          id: string;
          company_id: string;
          employee_id: string;
          period_id: string;
          alert_type: RecoveryAlertType;
          dedup_key: string;
          triggered_at: string;
          detected_at: string;
          period_started_at: string;
          recorded_seconds: string;
          elapsed_seconds: string;
          details: Record<string, unknown>;
          status: RecoveryAlertStatus;
          acknowledged_by: string | null;
          acknowledged_at: string | null;
          acknowledgement_note: string | null;
        };
        Insert: Record<string, never>;
        Update: Record<string, never>;
        Relationships: [];
      };
      attendance_session_corrections: {
        Row: {
          id: string;
          session_id: string;
          employee_id: string;
          kind: "correct_times" | "add_missing";
          original_clock_in_at: string | null;
          original_clock_out_at: string | null;
          corrected_clock_in_at: string;
          corrected_clock_out_at: string;
          reason: string;
          actor_id: string;
          created_at: string;
        };
        Insert: Record<string, never>;
        Update: Record<string, never>;
        Relationships: [];
      };
      termination_settlement_inputs: {
        Row: {
          employee_id: string;
          leave_encashment_daily_rate: string;
          entered_by: string;
          entered_at: string;
        };
        Insert: {
          employee_id: string;
          leave_encashment_daily_rate: number;
        };
        Update: Partial<Database["public"]["Tables"]["termination_settlement_inputs"]["Insert"]>;
        Relationships: [];
      };
      poland_termination_leave_reconciliations: {
        Row: {
          employee_id: string;
          termination_date: string;
          raw_delta_days: string;
          applied_days: string;
          excess_requiring_review_days: string;
          excess_reviewed_at: string | null;
          excess_reviewed_by: string | null;
          note: string | null;
          created_by: string;
          created_at: string;
        };
        Insert: {
          employee_id: string;
          termination_date: string;
          raw_delta_days: number;
          applied_days: number;
          excess_requiring_review_days?: number;
          note?: string | null;
          created_by: string;
        };
        Update: Partial<Database["public"]["Tables"]["poland_termination_leave_reconciliations"]["Insert"]>;
        Relationships: [];
      };
      // HR Batch 1, row 93 (migration 20270126000500). Read-only to the app: every write goes through the hr_* functions, so Insert and Update are never.
      employment_exits: {
        Row: {
          id: string; employee_id: string; company_id: string; last_day: string; access_cutoff_at: string; time_zone: string; reason: string;
          status: "scheduled" | "effective" | "cancelled"; origin: "end_employment" | "earlier_form"; scheduled_by: string; scheduled_at: string;
          effect_applied_at: string | null; effect_applied_by: string | null; forfeited_recovery_days: number | null;
          access_applied_at: string | null; access_applied_by: string | null; access_outcome: "deactivated" | "no_account" | "already_inactive" | null;
          access_user_id: string | null; access_blocker: string | null; access_checked_at: string | null;
          cancelled_at: string | null; cancelled_by: string | null; cancel_reason: string | null; closed_by_rehire_at: string | null;
        };
        Insert: never;
        Update: never;
        Relationships: [];
      };
      employment_exit_corrections: {
        Row: {
          id: string; employee_id: string; company_id: string; exit_id: string | null; original_last_day: string; proposed_last_day: string; reason: string;
          status: "pending" | "approved" | "rejected" | "withdrawn"; prepared_by: string; prepared_at: string; decided_by: string | null; decided_at: string | null; decision_note: string | null;
        };
        Insert: never;
        Update: never;
        Relationships: [];
      };
      leave_late_pay_reviews: {
        Row: {
          id: string; employee_id: string; company_id: string; period_year: number; period_month: number; source: string; source_id: string; run_status: string;
          status: "open" | "recorded"; outcome: string | null; note: string | null; recorded_by: string | null; recorded_at: string | null; created_at: string; run_id: string | null; leave_request_id: string | null; change_note: string | null; finding_id: string | null;
        };
        Insert: never;
        Update: never;
        Relationships: [{ foreignKeyName: "leave_late_pay_reviews_employee_id_fkey"; columns: ["employee_id"]; referencedRelation: "employees"; referencedColumns: ["id"]; isOneToOne: false }];
      };
      employment_periods: {
        Row: {
          id: string; employee_id: string; company_id: string; period_no: number; start_date: string; end_date: string; exit_id: string | null; exit_reason: string | null;
          rehire_start_date: string; rehire_reason: string; rehired_by: string; rehired_at: string;
          annual_balance_at_rehire: number; recovery_balance_at_rehire: number; recovery_forfeited_days: number | null;
          annual_balance_status: "none" | "payment_not_tracked" | "reconciled"; annual_reconciled_at: string | null; annual_reconciled_by: string | null;
          annual_reconciliation_note: string | null; annual_reconciliation_confirmation_id: string | null;
          linked_user_id: string | null; access_review_required: boolean; access_reviewed_at: string | null; access_reviewed_by: string | null;
          access_review_note: string | null; access_review_snapshot: unknown;
        };
        Insert: never;
        Update: never;
        Relationships: [];
      };
      performance_cycles: {
        Row: { id: string; company_id: string; name: string; period_start: string; period_end: string; status: string };
        Insert: { id?: string; company_id: string; name: string; period_start: string; period_end: string; status?: string };
        Update: Partial<Database["public"]["Tables"]["performance_cycles"]["Insert"]>;
        Relationships: [];
      };
      goals: {
        Row: {
          id: string;
          employee_id: string;
          cycle_id: string;
          title: string;
          description: string | null;
          weight_percent: string | null;
          target_date: string | null;
          status: string;
          self_rating: number | null;
          manager_rating: number | null;
          created_at: string;
        };
        Insert: {
          id?: string;
          employee_id: string;
          cycle_id: string;
          title: string;
          description?: string | null;
          weight_percent?: number | null;
          target_date?: string | null;
          status?: string;
          self_rating?: number | null;
          manager_rating?: number | null;
        };
        Update: Partial<Database["public"]["Tables"]["goals"]["Insert"]>;
        Relationships: [];
      };
      appraisals: {
        Row: {
          id: string;
          employee_id: string;
          cycle_id: string;
          appraiser_id: string;
          // Fully derived by a DB trigger from the five competency ratings
          // below (rounded average, skipping nulls). Still settable in
          // Insert/Update for type-shape convenience — the trigger silently
          // overwrites whatever a client sends, so it's effectively
          // ignore-on-write, never a real client-owned value.
          overall_rating: number | null;
          quality_of_work_rating: number | null;
          productivity_rating: number | null;
          initiative_rating: number | null;
          teamwork_rating: number | null;
          punctuality_rating: number | null;
          strengths: string | null;
          areas_for_improvement: string | null;
          status: string;
          submitted_at: string | null;
          acknowledged_at: string | null;
          created_at: string;
        };
        Insert: {
          id?: string;
          employee_id: string;
          cycle_id: string;
          appraiser_id: string;
          overall_rating?: number | null;
          quality_of_work_rating?: number | null;
          productivity_rating?: number | null;
          initiative_rating?: number | null;
          teamwork_rating?: number | null;
          punctuality_rating?: number | null;
          strengths?: string | null;
          areas_for_improvement?: string | null;
          status?: string;
          submitted_at?: string | null;
        };
        Update: {
          overall_rating?: number | null;
          quality_of_work_rating?: number | null;
          productivity_rating?: number | null;
          initiative_rating?: number | null;
          teamwork_rating?: number | null;
          punctuality_rating?: number | null;
          strengths?: string | null;
          areas_for_improvement?: string | null;
          status?: string;
          submitted_at?: string | null;
          acknowledged_at?: string | null;
        };
        Relationships: [];
      };
      checklist_templates: {
        Row: { id: string; company_id: string | null; country_code: string | null; kind: string; name: string; is_active: boolean };
        Insert: { id?: string; company_id?: string | null; country_code?: string | null; kind: string; name: string; is_active?: boolean };
        Update: Partial<Database["public"]["Tables"]["checklist_templates"]["Insert"]>;
        Relationships: [];
      };
      checklist_template_items: {
        Row: { id: string; template_id: string; step_order: number; task_name: string; assignee_role: AppRole; due_offset_days: number };
        Insert: { id?: string; template_id: string; step_order: number; task_name: string; assignee_role: AppRole; due_offset_days?: number };
        Update: Partial<Database["public"]["Tables"]["checklist_template_items"]["Insert"]>;
        Relationships: [];
      };
      employee_checklist_items: {
        Row: {
          id: string;
          employee_id: string;
          template_item_id: string;
          kind: string;
          due_date: string | null;
          status: string;
          completed_by: string | null;
          completed_at: string | null;
        };
        Insert: { id?: string; employee_id: string; template_item_id: string; kind: string; due_date?: string | null };
        Update: { status?: string; completed_by?: string | null; completed_at?: string | null };
        Relationships: [];
      };
      employee_documents: {
        Row: {
          id: string;
          employee_id: string;
          document_type: string;
          file_path: string;
          expiry_date: string | null;
          status: DocumentStatus;
          created_at: string;
          deleted_at: string | null;
        };
        Insert: { id?: string; employee_id: string; document_type: string; file_path: string; expiry_date?: string | null };
        Update: { status?: DocumentStatus; deleted_at?: string | null };
        Relationships: [];
      };
      document_expiry_reminder_rules: {
        Row: { id: string; company_id: string | null; country_code: string | null; document_type: string; lead_days: number };
        Insert: { id?: string; company_id?: string | null; country_code?: string | null; document_type: string; lead_days: number };
        Update: Partial<Database["public"]["Tables"]["document_expiry_reminder_rules"]["Insert"]>;
        Relationships: [];
      };
      document_expiry_reminders_sent: {
        Row: { id: string; employee_document_id: string; lead_days: number; sent_at: string };
        Insert: { id?: string; employee_document_id: string; lead_days: number };
        Update: Record<string, never>;
        Relationships: [];
      };
      notifications: {
        Row: { id: string; user_id: string; type: string; payload: Record<string, unknown>; read_at: string | null; created_at: string };
        Insert: { id?: string; user_id: string; type: string; payload?: Record<string, unknown> };
        Update: { read_at?: string | null };
        Relationships: [];
      };
      assets: {
        Row: {
          id: string;
          company_id: string;
          asset_tag: string;
          category: string;
          description: string | null;
          purchase_date: string | null;
          value: string | null;
          status: AssetStatus;
          deleted_at: string | null;
        };
        Insert: {
          id?: string;
          company_id: string;
          asset_tag: string;
          category: string;
          description?: string | null;
          purchase_date?: string | null;
          value?: number | null;
          status?: AssetStatus;
        };
        Update: Partial<Database["public"]["Tables"]["assets"]["Insert"]> & { deleted_at?: string | null };
        Relationships: [];
      };
      asset_assignments: {
        Row: {
          id: string;
          asset_id: string;
          employee_id: string;
          issued_date: string;
          returned_date: string | null;
          condition_on_issue: string | null;
          condition_on_return: string | null;
          issued_by: string;
        };
        Insert: {
          id?: string;
          asset_id: string;
          employee_id: string;
          issued_date?: string;
          condition_on_issue?: string | null;
          issued_by: string;
        };
        Update: { returned_date?: string | null; condition_on_return?: string | null };
        Relationships: [];
      };
      letter_templates: {
        Row: {
          id: string;
          company_id: string;
          country_code: string | null;
          template_type: string;
          name: string;
          body_template: string;
          requires_approval: boolean;
          deleted_at: string | null;
        };
        Insert: {
          id?: string;
          company_id: string;
          country_code?: string | null;
          template_type: string;
          name: string;
          body_template: string;
          requires_approval?: boolean;
        };
        Update: Partial<Database["public"]["Tables"]["letter_templates"]["Insert"]> & { deleted_at?: string | null };
        Relationships: [];
      };
      generated_letters: {
        Row: {
          id: string;
          employee_id: string;
          template_id: string;
          generated_by: string;
          generated_at: string;
          file_path: string | null;
          status: LetterStatus;
        };
        Insert: {
          id?: string;
          employee_id: string;
          template_id: string;
          generated_by: string;
          file_path?: string | null;
          status?: LetterStatus;
        };
        Update: { status?: LetterStatus; file_path?: string | null };
        Relationships: [];
      };
      payroll_export_runs: {
        Row: {
          id: string;
          company_id: string;
          period_month: number;
          period_year: number;
          status: RequestStatus;
          generated_by: string;
          generated_at: string;
          authorized_by: string | null;
          authorized_at: string | null;
          sent_at: string | null;
          file_path: string | null;
          /** When the lines were last successfully checked (20270126000800). Empty: never checked, so it cannot be submitted. Written by the re-check only. */
          lines_checked_at: string | null;
          lines_checked_by: string | null;
          /** The rejected run of the same company and period that this run replaces (20270126000800). Written by payroll_replace_rejected_run only. */
          replaces_run_id: string | null;
          /** Payroll roles (20270126000800, B10): the people of each step, written by the database only. */
          submitted_by: string | null;
          submitted_at: string | null;
          finance_checked_by: string | null;
          finance_checked_at: string | null;
          checked_version: string | null;
          sent_by: string | null;
        };
        Insert: {
          id?: string;
          company_id: string;
          period_month: number;
          period_year: number;
          generated_by: string;
        };
        Update: { status?: RequestStatus; sent_at?: string | null; file_path?: string | null };
        Relationships: [];
      };
      payroll_export_lines: {
        Row: {
          id: string;
          run_id: string;
          employee_id: string;
          component_code: "basic_salary" | "other_allowance" | "reimbursement" | "leave_encashment" | "deduction" | "bonus";
          amount: string;
          currency: string;
          source_reference_type: string | null;
          source_reference_id: string | null;
          label: string | null;
          is_manual: boolean;
          created_by: string;
        };
        Insert: {
          id?: string;
          run_id: string;
          employee_id: string;
          component_code: "basic_salary" | "other_allowance" | "reimbursement" | "leave_encashment" | "deduction" | "bonus";
          amount: number;
          currency: string;
          source_reference_type?: string | null;
          source_reference_id?: string | null;
          label?: string | null;
          is_manual?: boolean;
          created_by: string;
        };
        Update: { amount?: number; is_manual?: boolean };
        Relationships: [];
      };
      payroll_run_inclusions: {
        Row: {
          run_id: string;
          employee_id: string;
          employee_number: string | null;
          employee_name: string | null;
          outcome: "included" | "excluded" | "needs_review";
          reason_codes: string[];
          notes: string[];
          basis: Record<string, unknown>;
          compensation_id: string | null;
          salary_amount: string | null;
          allowance_other: string | null;
          currency: string | null;
          computed_at: string;
          computed_by: string | null;
          decision: "pay_amount" | "no_salary_line" | null;
          decision_amount: string | null;
          decision_reason: string | null;
          decision_line_id: string | null;
          decided_by: string | null;
          decided_at: string | null;
          decision_history: unknown[];
          period_facts: Record<string, unknown>;
        };
        Insert: Record<string, never>;
        Update: Record<string, never>;
        Relationships: [];
      };
      payroll_run_exports: {
        Row: {
          id: string;
          run_id: string;
          company_id: string;
          version: number;
          file_format: string;
          run_state: "approved" | "sent";
          line_count: number;
          exclusion_count: number;
          exported_by: string;
          exported_at: string;
        };
        Insert: Record<string, never>;
        Update: Record<string, never>;
        Relationships: [];
      };
      audit_log: {
        Row: {
          id: string;
          table_name: string;
          record_id: string | null;
          action: string;
          actor_id: string | null;
          actor_role: AppRole | null;
          actor_roles: AppRole[] | null;
          company_id: string | null;
          before_data: Record<string, unknown> | null;
          after_data: Record<string, unknown> | null;
          is_ai_generated: boolean;
          ai_context: Record<string, unknown> | null;
          occurred_at: string;
          origin: "user" | "system" | "processor" | null;
        };
        Insert: Record<string, never>; // written only by write_audit_log() (SECURITY DEFINER)
        Update: Record<string, never>;
        Relationships: [];
      };
      ai_drafts: {
        Row: {
          id: string;
          entity_type: string;
          entity_id: string | null;
          proposed_action: string;
          proposed_payload: Record<string, unknown>;
          rationale: string | null;
          created_by_agent: string;
          status: AiDraftStatus;
          authorized_by: string | null;
          authorized_at: string | null;
          reference_id: string | null;
          created_at: string;
        };
        // No RLS insert policy grants this to any authenticated role — only the AI
        // service's own service-role credential (which bypasses RLS) can actually
        // write one; the shape below just describes what that one caller sends.
        Insert: {
          id?: string;
          entity_type: string;
          entity_id?: string | null;
          proposed_action: string;
          proposed_payload: Record<string, unknown>;
          rationale?: string | null;
          created_by_agent: string;
          status?: AiDraftStatus;
        };
        Update: { status?: AiDraftStatus; authorized_by?: string | null; authorized_at?: string | null; reference_id?: string | null };
        Relationships: [];
      };
      // Inventory (20261201000000-200): read-only to clients; every write is an inv_* function below.
      inv_company_grants: InvReadOnlyTable<InvCompanyGrantRow>;
      pbx_company_grants: PbxReadOnlyTable<PbxCompanyGrantRow>;
      pbx_budgets: PbxReadOnlyTable<PbxBudgetHeaderRow>;
      pbx_budget_versions: PbxReadOnlyTable<PbxAuthorshipRow>;
      pbx_actual_submissions: PbxReadOnlyTable<PbxAuthorshipRow>;
      inv_audit_log: InvReadOnlyTable<InvAuditLogRow>;
      inv_company_settings: InvReadOnlyTable<InvCompanySettingsRow>;
      inv_locations: InvReadOnlyTable<InvLocationRow>;
      inv_bins: InvReadOnlyTable<InvBinRow>;
      inv_operator_locations: InvReadOnlyTable<InvOperatorLocationRow>;
      inv_categories: InvReadOnlyTable<InvCategoryRow>;
      inv_items: InvReadOnlyTable<InvItemRow>;
      inv_rentals: InvReadOnlyTable<InvRentalRow>;
      inv_transfers: InvReadOnlyTable<InvTransferRow>;
      inv_units: InvReadOnlyTable<InvUnitRow>;
      inv_balances: InvReadOnlyTable<InvBalanceRow>;
      inv_kit_contents: InvReadOnlyTable<InvKitContentRow>;
      inv_movements: InvReadOnlyTable<InvMovementRow>;
      inv_movement_lines: InvReadOnlyTable<InvMovementLineRow>;
      inv_costs: InvReadOnlyTable<InvCostRow>;
      inv_label_prints: InvReadOnlyTable<InvLabelPrintRow>;
      inv_technologies: InvReadOnlyTable<InvTechnologyRow>;
      inv_technology_components: InvReadOnlyTable<InvTechnologyComponentRow>;
      inv_requests: InvReadOnlyTable<InvRequestRow>;
      inv_request_lines: InvReadOnlyTable<InvRequestLineRow>;
      inv_reservations: InvReadOnlyTable<InvReservationRow>;
      inv_availability_checks: InvReadOnlyTable<InvAvailabilityCheckRow>;
      inv_counts: InvReadOnlyTable<InvCountRow>;
      inv_count_lines: InvReadOnlyTable<InvCountLineRow>;
      inv_import_log: InvReadOnlyTable<InvImportLogRow>;
      inv_company_sharing: InvReadOnlyTable<InvCompanySharingRow>;
      inv_project_notes: InvReadOnlyTable<InvProjectNoteRow>;
      inv_project_note_events: InvReadOnlyTable<InvProjectNoteEventRow>;
      // Projects & Tasks (20261120000000-500): read-only to clients; every write is a proj_* function below.
      proj_closeout_reports: ProjReadOnlyTable<{ id: string; project_id: string; version_no: number; status: string; snapshot: unknown; snapshot_at: string; selection: unknown; payload_hash: string; generation: string; provider_kind: string | null; sections: unknown; source_refs: unknown; created_by: string; created_at: string; updated_by: string | null; updated_at: string; approved_by: string | null; approved_at: string | null; version: number }>;
      proj_task_output_versions: ProjReadOnlyTable<{ id: string; project_id: string; task_id: string; version_no: number; file_id: string; snapshot_file_id: string | null; mutable_link: boolean; item_count: number; note: string | null; submitted_by: string; attached_at: string; status: string; decided_by: string | null; decided_at: string | null; decision_note: string | null; approved_by: string | null; approved_at: string | null; client_key: string | null; review_route: string; reviewer_id: string | null; reviewer_assigned_at: string | null; reviewer_assigned_by: string | null }>;
      proj_company_grants: ProjReadOnlyTable<ProjCompanyGrantRow>;
      proj_audit_log: ProjReadOnlyTable<ProjAuditLogRow>;
      proj_company_settings: ProjReadOnlyTable<ProjCompanySettingsRow>;
      proj_projects: ProjReadOnlyTable<ProjProjectRow>;
      proj_project_details: ProjReadOnlyTable<ProjProjectDetailsRow>;
      proj_teams: ProjReadOnlyTable<ProjTeamRow>;
      proj_project_members: ProjReadOnlyTable<ProjMemberRow>;
      proj_sales_links: ProjReadOnlyTable<ProjSalesLinkRow>;
      proj_handovers: ProjReadOnlyTable<ProjHandoverRow>;
      proj_equipment_reviews: ProjReadOnlyTable<{ id: string; project_id: string; request_id: string; field: string; old_date: string | null; new_date: string | null; changed_by: string | null; changed_at: string; resolved_at: string | null; resolved_by: string | null; resolution_note: string | null }>;
      proj_milestones: ProjReadOnlyTable<ProjMilestoneRow>;
      proj_deliverables: ProjReadOnlyTable<ProjDeliverableRow>;
      proj_tasks: ProjReadOnlyTable<ProjTaskRow>;
      proj_dp_items: ProjReadOnlyTable<{ id: string; project_id: string; item_key: string; zone: string; title: string; qty: number | null; removed_at: string | null }>;
      proj_dp_lines: ProjReadOnlyTable<{ id: string; project_id: string; item_id: string; line_key: string; section: string; description: string; task_id: string | null; request_line_id: string | null; removed_at: string | null }>;
      proj_task_collaborators: ProjReadOnlyTable<ProjTaskCollaboratorRow>;
      proj_task_dependencies: ProjReadOnlyTable<ProjTaskDependencyRow>;
      proj_task_events: ProjReadOnlyTable<ProjTaskEventRow>;
      proj_task_comments: ProjReadOnlyTable<ProjTaskCommentRow>;
      proj_change_log: ProjReadOnlyTable<ProjChangeLogRow>;
      proj_plan_items: ProjReadOnlyTable<ProjPlanItemRow>;
      proj_external_dependencies: ProjReadOnlyTable<ProjExternalDependencyRow>;
      proj_site_bookings: ProjReadOnlyTable<ProjSiteBookingRow>;
      proj_messages: ProjReadOnlyTable<ProjMessageRow>;
      proj_message_mentions: ProjReadOnlyTable<ProjMessageMentionRow>;
      proj_message_tombstones: ProjReadOnlyTable<ProjMessageTombstoneRow>;
      proj_read_state: ProjReadOnlyTable<ProjReadStateRow>;
      proj_files: ProjReadOnlyTable<ProjFileRow>;
      proj_feedback: ProjReadOnlyTable<ProjFeedbackRow>;
      proj_scope_changes: ProjReadOnlyTable<ProjScopeChangeRow>;
      proj_scope_change_commercial: ProjReadOnlyTable<ProjScopeChangeCommercialRow>;
      proj_issued_plans: ProjReadOnlyTable<ProjIssuedPlanRow>;
      // 20270113000100: the tasks a manager chose for the next client timeline (readable by the project's managers only; written through proj_set_client_timeline_tasks).
      proj_client_timeline_tasks: ProjReadOnlyTable<{ task_id: string; project_id: string; client_title: string; selected_by: string; selected_at: string; updated_at: string }>;
      proj_completions: ProjReadOnlyTable<ProjCompletionRow>;
      // Sales & CRM (20261115000000-300): read-only to clients; every write is a crm_* function below.
      crm_company_grants: CrmReadOnlyTable<CrmCompanyGrantRow>;
      crm_audit_log: CrmReadOnlyTable<CrmAuditLogRow>;
      crm_company_settings: CrmReadOnlyTable<CrmCompanySettingsRow>;
      crm_organisations: CrmReadOnlyTable<CrmOrganisationRow>;
      crm_account_profiles: CrmReadOnlyTable<CrmAccountProfileRow>;
      crm_events: CrmReadOnlyTable<CrmEventRow>;
      crm_event_editions: CrmReadOnlyTable<CrmEventEditionRow>;
      crm_event_observations: CrmReadOnlyTable<CrmObservationRow>;
      crm_outreach: CrmReadOnlyTable<CrmOutreachRow>;
      crm_outreach_events: CrmReadOnlyTable<CrmOutreachEventRow>;
      crm_contacts: CrmReadOnlyTable<CrmContactRow>;
      crm_opportunities: CrmReadOnlyTable<CrmOpportunityRow>;
      crm_opportunity_contacts: CrmReadOnlyTable<CrmOpportunityContactRow>;
      crm_opportunity_events: CrmReadOnlyTable<CrmOpportunityEventRow>;
      crm_activities: CrmReadOnlyTable<CrmActivityRow>;
      crm_follow_ups: CrmReadOnlyTable<CrmFollowUpRow>;
      crm_files: CrmReadOnlyTable<CrmFileRow>;
      crm_proposals: CrmReadOnlyTable<CrmProposalRow>;
      crm_zoho_references: CrmReadOnlyTable<CrmZohoReferenceRow>;
      crm_approvals: CrmReadOnlyTable<CrmApprovalRow>;
      crm_handovers: CrmReadOnlyTable<CrmHandoverRow>;
      crm_reminders: CrmReadOnlyTable<CrmReminderRow>;
      crm_closures: CrmReadOnlyTable<CrmClosureRow>;
      leave_entitlement_bases: { Row: Record<string, unknown>; Insert: Record<string, never>; Update: Record<string, never>; Relationships: [] };
      leave_balance_confirmations: { Row: LeaveBalanceConfirmationRow; Insert: Record<string, never>; Update: Record<string, never>; Relationships: [] };
      recovery_credit_classifications: { Row: RecoveryCreditClassificationRow; Insert: Record<string, never>; Update: Record<string, never>; Relationships: [] };
    };
    Views: {
      leave_balances: {
        Row: { employee_id: string; leave_type_code: string; balance_days: string };
        Relationships: [];
      };
      comp_day_balances: {
        Row: { employee_id: string; balance_days: string };
        Relationships: [];
      };
      inv_project_note_status: { Row: InvProjectNoteStatusRow; Relationships: [] };
    };
    Functions: {
      comp_day_spendable: { Args: { p_employee_id: string; p_as_of?: string | null }; Returns: number | null };
      comp_day_spendable_many: { Args: { p_employee_ids: string[] }; Returns: { employee_id: string; spendable: number | null; review_needed: number }[] };
      employee_set_date_of_birth: { Args: { p_employee_id: string; p_expected: string | null; p_new: string | null }; Returns: string };
      employee_private_fields: { Args: { p_employee_id: string }; Returns: { personal_email: string | null; phone: string | null; date_of_birth: string | null }[] };
      birthdays_today: { Args: Record<string, never>; Returns: { kind: string; display_name: string; given_name: string | null; country_code: string }[] };
      birthdays_upcoming: { Args: Record<string, never>; Returns: { employee_id: string; display_name: string; country_code: string; days_until: number }[] };
      crm_has_access: { Args: { p_company_id: string }; Returns: boolean };
      crm_has_capability: { Args: { p_company_id: string; p_capability: string }; Returns: boolean };
      crm_grant_access: { Args: { p_user_id: string; p_company_id: string; p_capabilities?: string[]; p_note?: string | null }; Returns: string };
      crm_revoke_access: { Args: { p_user_id: string; p_company_id: string }; Returns: undefined };
      crm_upsert_settings: {
        Args: {
          p_company_id: string; p_reference_code: string; p_default_quote_currency: string;
          p_response_target_hours?: number | null; p_working_calendar?: Record<string, unknown> | null;
          p_duplicate_window_days?: number; p_owner_email_enabled?: boolean;
          p_approval_policy?: string | null; p_approval_note?: string | null;
        };
        Returns: undefined;
      };
      crm_create_organisation: { Args: { p_name: string; p_kind: string; p_place?: string | null; p_note?: string | null }; Returns: string };
      crm_create_contact: {
        Args: { p_organisation_id: string | null; p_name: string; p_role_title?: string | null; p_email?: string | null; p_phone?: string | null };
        Returns: string;
      };
      crm_find_similar_organisations: { Args: { p_name: string }; Returns: { id: string; name: string; kind: string; place: string | null }[] };
      crm_find_duplicate_candidates: {
        Args: { p_agency_org_id?: string | null; p_client_org_id?: string | null; p_event_start?: string | null; p_install_start?: string | null; p_location?: string | null };
        Returns: CrmDuplicateCandidateRow[];
      };
      crm_create_opportunity: {
        Args: {
          p_company_id: string; p_title: string; p_source: string; p_next_title: string; p_next_due: string;
          p_agency_org_id?: string | null; p_client_org_id?: string | null; p_owner_id?: string | null;
          p_currency?: string | null; p_value?: number | null; p_budget_note?: string | null; p_brief?: string | null;
          p_event_start?: string | null; p_event_end?: string | null; p_install_start?: string | null;
          p_location?: string | null; p_technologies?: Record<string, unknown>[]; p_scope?: string | null;
          p_waiting_on?: string | null; p_contacts?: Record<string, unknown>[]; p_next_kind?: string;
        };
        Returns: string;
      };
      crm_update_opportunity: { Args: { p_id: string; p_expected_version: number | null; p_patch: Record<string, unknown> }; Returns: number };
      crm_record_estimate_sent: { Args: { p_proposal: string; p_sent_on: string; p_move?: boolean; p_expected_version?: number | null }; Returns: unknown };
      crm_move_stage: { Args: { p_id: string; p_to: string; p_expected_version?: number | null }; Returns: number };
      crm_hold_opportunity: { Args: { p_id: string; p_reason: string; p_review_date: string; p_expected_version?: number | null }; Returns: number };
      crm_resume_opportunity: { Args: { p_id: string; p_next_title: string; p_next_due: string; p_next_kind?: string; p_expected_version?: number | null }; Returns: number };
      crm_mark_won: {
        Args: { p_id: string; p_evidence_type: string; p_evidence_reference: string; p_evidence_date: string; p_note?: string | null; p_expected_version?: number | null };
        Returns: number;
      };
      crm_mark_lost: { Args: { p_id: string; p_reason: string; p_expected_version?: number | null }; Returns: number };
      crm_assign_owner: { Args: { p_id: string; p_new_owner: string; p_reason?: string | null }; Returns: undefined };
      crm_add_activity: { Args: { p_id: string; p_kind: string; p_body: string; p_occurred_at?: string; p_internal?: boolean }; Returns: string };
      crm_create_follow_up: { Args: { p_id: string; p_title: string; p_due_at: string; p_kind?: string; p_assigned_to?: string | null }; Returns: string };
      crm_complete_follow_up: {
        Args: {
          p_follow_up_id: string; p_outcome: string; p_next_title?: string | null; p_next_due?: string | null;
          p_next_kind?: string; p_hold_reason?: string | null; p_hold_review_date?: string | null;
        };
        Returns: undefined;
      };
      crm_reschedule_follow_up: { Args: { p_follow_up_id: string; p_due_at: string }; Returns: undefined };
      crm_cancel_follow_up: { Args: { p_follow_up_id: string; p_reason: string }; Returns: undefined };
      crm_register_file: {
        Args: {
          p_opportunity_id: string; p_kind: string; p_purpose?: string; p_label?: string | null; p_storage_path?: string | null;
          p_original_name?: string | null; p_mime_type?: string | null; p_size_bytes?: number | null; p_url?: string | null;
        };
        Returns: string;
      };
      crm_remove_file: { Args: { p_file_id: string }; Returns: string | null };
      crm_add_proposal: { Args: { p_opportunity_id: string; p_note?: string | null; p_file_id?: string | null }; Returns: string };
      crm_set_proposal_status: { Args: { p_proposal_id: string; p_status: string; p_sent_on?: string | null }; Returns: undefined };
      crm_save_zoho_reference: { Args: { p_opportunity_id: string; p_fields: Record<string, unknown>; p_expected?: Record<string, unknown> | null }; Returns: undefined };
      crm_upsert_zoho_reference: {
        Args: {
          p_opportunity_id: string; p_quote_ref?: string | null; p_quote_sent_on?: string | null; p_invoice_ref?: string | null;
          p_invoice_issued_on?: string | null; p_payment_received_on?: string | null; p_paid_amount?: number | null;
        };
        Returns: undefined;
      };
      crm_request_availability: { Args: { p_opportunity_id: string }; Returns: undefined };
      crm_confirm_availability: { Args: { p_opportunity_id: string; p_state: string; p_notes: string }; Returns: undefined };
      crm_request_approval: { Args: { p_opportunity_id: string; p_proposal_id?: string | null }; Returns: string };
      crm_decide_approval: { Args: { p_approval_id: string; p_state: string; p_instruction?: string | null }; Returns: undefined };
      crm_update_handover: { Args: { p_opportunity_id: string; p_status: string; p_pm_user_id?: string | null; p_notes?: string | null }; Returns: undefined };
      crm_mark_reminder_read: { Args: { p_reminder_id?: string | null }; Returns: number };
      // Scheduled-job functions: service role only (never callable from a browser session).
      crm_generate_reminders: { Args: { p_now?: string }; Returns: number };
      crm_claim_reminder_emails: { Args: { p_limit?: number; p_now?: string }; Returns: CrmReminderEmailClaim[] };
      crm_finish_reminder_email: { Args: { p_reminder_id: string; p_ok: boolean; p_error?: string | null }; Returns: undefined };
      crm_set_outreach_priority: { Args: { p_org: string; p_priority: number | null }; Returns: undefined };
      crm_save_event: { Args: { p_id: string | null; p_name: string; p_kind?: string; p_website?: string | null; p_note?: string | null }; Returns: string };
      crm_add_event_with_edition: { Args: { p_name: string; p_kind: string; p_start: string; p_end: string; p_city?: string | null; p_country?: string | null; p_venue?: string | null; p_website?: string | null; p_event_note?: string | null; p_edition_note?: string | null }; Returns: unknown };
      crm_save_edition: { Args: { p_id: string | null; p_event: string | null; p_start: string; p_end: string; p_city?: string | null; p_country?: string | null; p_venue?: string | null; p_note?: string | null }; Returns: string };
      chat_my_groups: { Args: Record<string, never>; Returns: { gid: string; gkey: string; gname: string; unread: number; mentions: number; last_at: string | null; last_sender: string | null; last_preview: string | null; gkind?: string | null; project_id?: string | null; read_only?: boolean | null; project_status?: string | null; via_operations?: boolean | null }[] };
      chat_project_group: { Args: { p_project: string }; Returns: string };
      chat_group_members: { Args: { p_group: string }; Returns: { user_id: string; name: string }[] };
      chat_messages: { Args: { p_group: string; p_before?: number | null; p_after?: number | null; p_limit?: number }; Returns: unknown };
      chat_post: { Args: { p_group: string; p_body: string; p_mentions?: string[]; p_ref_type?: string | null; p_ref_id?: string | null; p_client_key?: string | null }; Returns: unknown };
      chat_mark_read: { Args: { p_group: string; p_seq: number }; Returns: undefined };
      crm_archive_edition: { Args: { p_id: string }; Returns: string };
      crm_archive_event: { Args: { p_id: string }; Returns: string };
      crm_import_events: { Args: { p_rows: unknown; p_apply?: boolean; p_expect?: number | null }; Returns: unknown };
      crm_record_observation: { Args: { p_edition: string; p_exhibitor: string; p_kind?: string; p_agency?: string | null; p_agency_unknown?: boolean; p_stand?: string | null; p_role?: string | null; p_note?: string | null; p_verification?: string }; Returns: string };
      crm_update_observation: { Args: { p_id: string; p_kind: string; p_agency?: string | null; p_agency_unknown?: boolean; p_stand?: string | null; p_role?: string | null; p_note?: string | null; p_verification?: string }; Returns: undefined };
      crm_remove_observation: { Args: { p_id: string }; Returns: undefined };
      crm_set_opportunity_edition: { Args: { p_id: string; p_edition: string | null; p_expected_version?: number | null }; Returns: number };
      crm_set_ops_planning: { Args: { p_id: string; p_flag: boolean | null; p_fields?: Record<string, unknown>; p_expected_version?: number | null }; Returns: number };
      crm_ops_planning: { Args: { p_opportunity_id: string }; Returns: unknown };
      crm_people: { Args: Record<string, never>; Returns: { user_id: string; full_name: string | null; email: string | null; company_ids: string[] }[] };
      crm_staff_directory: { Args: Record<string, never>; Returns: { user_id: string; full_name: string | null; email: string | null }[] };
      crm_reopen_opportunity: {
        Args: { p_id: string; p_reason: string; p_next_title: string; p_next_due: string; p_next_kind?: string; p_to_stage?: string | null; p_expected_version?: number | null };
        Returns: number;
      };
      crm_link_contact: { Args: { p_opportunity_id: string; p_contact_id: string; p_role?: string | null }; Returns: undefined };
      crm_unlink_contact: { Args: { p_opportunity_id: string; p_contact_id: string }; Returns: undefined };
      crm_create_organisation_profile: {
        Args: {
          p_name: string; p_roles?: string[]; p_country_code?: string | null; p_website?: string | null; p_place?: string | null; p_note?: string | null;
          p_company_id?: string | null; p_lead_source?: string | null; p_exhibition?: string | null; p_owner_id?: string | null;
          p_contacts?: { name: string; role_title?: string | null; email?: string | null; phone?: string | null }[];
        };
        Returns: string;
      };
      crm_update_organisation: { Args: { p_org: string; p_patch: Record<string, unknown> }; Returns: undefined };
      crm_save_account_profile: { Args: { p_org: string; p_company: string; p_patch: Record<string, unknown> }; Returns: undefined };
      crm_assign_account_owner: { Args: { p_org: string; p_company: string; p_new_owner: string | null; p_reason?: string | null }; Returns: undefined };
      crm_assign_outreach: { Args: { p_company: string; p_orgs: string[]; p_assignee: string; p_target: string; p_objective?: string | null }; Returns: { organisation_id: string; result: string }[] };
      crm_outreach_log: { Args: { p_outreach: string; p_kind: string; p_on: string; p_outcome: string; p_note?: string | null; p_next_action?: string | null; p_next_due?: string | null }; Returns: undefined };
      crm_outreach_set_next: { Args: { p_outreach: string; p_text: string; p_due: string }; Returns: undefined };
      crm_outreach_set_status: { Args: { p_outreach: string; p_status: string; p_reason?: string | null }; Returns: undefined };
      crm_outreach_link_inquiry: { Args: { p_outreach: string; p_opportunity: string }; Returns: undefined };
      crm_outreach_set_contact: { Args: { p_outreach: string; p_contact: string | null }; Returns: undefined };
      crm_set_follow_up_time_zone: { Args: { p_company_id: string; p_time_zone: string }; Returns: undefined };
      crm_create_enquiry: { Args: { p_fields: Record<string, unknown>; p_submission_key?: string | null; p_outreach_id?: string | null }; Returns: unknown };
      crm_create_enquiry_from_outreach: { Args: { p_outreach: string; p_fields: Record<string, unknown> }; Returns: unknown };
      crm_reassign_follow_up: { Args: { p_follow_up_id: string; p_new_assignee: string }; Returns: undefined };
      crm_import_fingerprints: { Args: { p_company: string; p_items: Record<string, unknown>[] }; Returns: Record<string, string> };
      crm_import_apply: { Args: { p_company: string; p_batch_key: string; p_items: Record<string, unknown>[] }; Returns: Record<string, unknown> };
      crm_create_account_follow_up: { Args: { p_org: string; p_company: string; p_title: string; p_due_at: string; p_kind?: string; p_assigned_to?: string | null }; Returns: string };
      crm_can_edit_organisation: { Args: { p_org: string; p_company?: string | null }; Returns: boolean };
      crm_update_contact: { Args: { p_contact_id: string; p_patch: Record<string, unknown> }; Returns: undefined };
      crm_can_edit_contact: { Args: { p_contact_id: string }; Returns: boolean };
      crm_create_upload_intent: {
        Args: { p_opportunity_id: string; p_original_name: string; p_mime_type: string; p_size_bytes: number; p_safe_name: string; p_purpose?: string; p_label?: string | null };
        Returns: { intent_id: string; quarantine_path: string }[];
      };
      crm_get_upload_intent: { Args: { p_intent_id: string }; Returns: CrmUploadIntent[] };
      crm_register_uploaded_file: { Args: { p_intent_id: string }; Returns: string };
      // Service role only (never callable from a browser session):
      crm_mark_upload_intent: { Args: { p_intent_id: string; p_status: string; p_reason?: string | null }; Returns: undefined };
      crm_expire_upload_intents: { Args: Record<string, never>; Returns: { quarantine_path: string; final_path: string; orphaned_validated: boolean }[] };
      crm_availability_needs_recheck: { Args: { p_opportunity_id: string }; Returns: boolean };
      // Inventory functions (20261201000000-500). Writes are only these; the database enforces who may call what.
      inv_has_access: { Args: { p_company_id: string }; Returns: boolean };
      inv_has_capability: { Args: { p_company_id: string; p_capability: string }; Returns: boolean };
      inv_grant_access: { Args: { p_user_id: string; p_company_id: string; p_capabilities?: string[]; p_note?: string | null }; Returns: string };
      inv_revoke_access: { Args: { p_user_id: string; p_company_id: string }; Returns: undefined };
      inv_set_company_code: { Args: { p_company_id: string; p_reference_code: string }; Returns: undefined };
      inv_set_enabled: { Args: { p_company_id: string; p_enabled: boolean }; Returns: undefined };
      inv_staff_directory: { Args: Record<string, never>; Returns: { user_id: string; full_name: string | null; email: string | null }[] };
      inv_save_technology: { Args: { p_company_id: string; p_technology_id: string | null; p_name: string; p_description?: string | null; p_expected_version?: number | null }; Returns: string };
      inv_save_technology_components: { Args: { p_technology_id: string; p_components: InvJson; p_expected_version?: number | null }; Returns: number };
      inv_set_technology_status: { Args: { p_technology_id: string; p_status: string; p_expected_version?: number | null }; Returns: undefined };
      inv_create_request: { Args: { p_kind: string; p_project_id?: string | null; p_employee_id?: string | null; p_title?: string | null; p_plan?: InvJson | null; p_timezone?: string | null; p_destination?: string | null; p_pickup_location_id?: string | null; p_note?: string | null }; Returns: string };
      inv_save_request_plan: { Args: { p_request_id: string; p_plan: InvJson; p_timezone?: string | null; p_expected_version?: number | null }; Returns: InvJson };
      inv_add_request_line: { Args: { p_request_id: string; p_item_id: string; p_qty: number; p_note?: string | null; p_expected_version?: number | null }; Returns: string };
      inv_expand_technology: { Args: { p_request_id: string; p_technology_id: string; p_multiplier?: number; p_choices?: InvJson }; Returns: InvJson };
      inv_update_request_line: { Args: { p_line_id: string; p_qty?: number | null; p_note?: string | null; p_expected_version?: number | null }; Returns: undefined };
      inv_cancel_request_line: { Args: { p_line_id: string; p_reason?: string | null }; Returns: InvJson };
      inv_submit_request: { Args: { p_request_id: string; p_expected_version?: number | null }; Returns: undefined };
      inv_cancel_request: { Args: { p_request_id: string; p_reason?: string | null }; Returns: InvJson };
      inv_propose_substitution: { Args: { p_line_id: string; p_item_id: string; p_note?: string | null; p_expected_version?: number | null }; Returns: undefined };
      inv_decide_substitution: { Args: { p_line_id: string; p_accept: boolean; p_note?: string | null }; Returns: InvJson };
      inv_set_shortage_action: { Args: { p_line_id: string; p_action: string; p_note?: string | null; p_rental_reference?: string | null }; Returns: undefined };
      inv_reserve: { Args: { p_line_id: string; p_location_id: string; p_unit_ids?: string[] | null; p_qty?: number | null; p_shortage_action?: string | null; p_rental_reference?: string | null }; Returns: InvJson };
      inv_release_reservation: { Args: { p_reservation_id: string; p_reason?: string | null }; Returns: InvJson };
      inv_change_request_window: { Args: { p_request_id: string; p_plan: InvJson; p_timezone?: string | null; p_expected_version?: number | null }; Returns: InvJson };
      inv_availability: { Args: { p_item_id: string; p_location_id: string; p_from: string; p_until: string }; Returns: InvJson };
      inv_technology_availability: { Args: { p_technology_id: string; p_qty: number; p_location_id: string; p_from: string; p_until: string }; Returns: InvJson };
      inv_request_opportunity_check: { Args: { p_opportunity_id: string; p_location_id?: string | null }; Returns: string };
      inv_record_opportunity_check: { Args: { p_opportunity_id: string; p_location_id?: string | null; p_note?: string | null }; Returns: string };
      inv_opportunity_availability: { Args: { p_opportunity_id: string }; Returns: InvJson };
      inv_project_equipment: { Args: { p_project_id: string }; Returns: InvJson };
      inv_import_handover_requirements: { Args: { p_project_id: string }; Returns: string };
      inv_ack_project_note: { Args: { p_note_id: string; p_action: string; p_lines?: InvJson; p_comment?: string | null; p_reason?: string | null; p_key?: string | null }; Returns: InvJson };
      inv_resolve_note_difference: { Args: { p_note_id: string; p_resolution: string; p_comment: string; p_linked_movement_id?: string | null; p_key?: string | null }; Returns: InvJson };
      inv_notes_waiting_for_me: { Args: Record<string, never>; Returns: { note_id: string; note_no: string; kind: string; project_id: string; project_ref: string; project_name: string; waiting_since: string }[] };
      pbx_project_access: { Args: { p_project_id: string }; Returns: PbxJson };
      pbx_budget_view: { Args: { p_project_id: string }; Returns: PbxJson };
      pbx_inbox: { Args: Record<string, never>; Returns: PbxJson };
      pbx_decisions_waiting_count: { Args: Record<string, never>; Returns: number };
      module_access_managers: { Args: { p_module: string }; Returns: { user_id: string; display_name: string }[] };
      pbx_create_budget: { Args: { p_project_id: string; p_currency: string }; Returns: string };
      pbx_save_budget_draft: { Args: { p_version_id: string; p_expected: number; p_header: PbxJson; p_rows: PbxJson }; Returns: number };
      pbx_submit_budget: { Args: { p_version_id: string; p_expected: number; p_request_id: string }; Returns: string };
      pbx_decide_budget: { Args: { p_version_id: string; p_decision: string; p_note?: string | null }; Returns: string };
      pbx_revise_budget: { Args: { p_version_id: string }; Returns: string };
      pbx_request_addition: { Args: { p_budget_id: string }; Returns: string };
      pbx_discard_draft: { Args: { p_version_id: string }; Returns: undefined };
      pbx_record_funding: { Args: { p_budget_id: string; p_recipient: string; p_funded_on: string; p_amount: number; p_method: string; p_is_advance: boolean | null; p_reference: string | null; p_note: string | null; p_request_id: string }; Returns: string };
      pbx_reverse_funding: { Args: { p_funding_id: string; p_reason: string }; Returns: undefined };
      pbx_start_actuals: { Args: { p_budget_id: string }; Returns: string };
      pbx_revise_actuals: { Args: { p_submission_id: string }; Returns: string };
      pbx_save_actuals_draft: { Args: { p_submission_id: string; p_expected: number; p_header: PbxJson; p_rows: PbxJson }; Returns: number };
      pbx_submit_actuals: { Args: { p_submission_id: string; p_expected: number; p_request_id: string }; Returns: string };
      pbx_decide_actuals: { Args: { p_submission_id: string; p_decision: string; p_note?: string | null }; Returns: string };
      pbx_return_approved_actuals: { Args: { p_submission_id: string; p_reason: string }; Returns: undefined };
      pbx_record_receipts: { Args: { p_budget_id: string; p_status: string; p_received_on?: string | null; p_exception_reason?: string | null }; Returns: undefined };
      pbx_record_payment: { Args: { p_budget_id: string; p_kind: string; p_person: string; p_amount: number; p_paid_on: string; p_method: string; p_reference: string | null; p_note: string | null; p_request_id: string }; Returns: string };
      pbx_confirm_receipts: { Args: { p_budget_id: string }; Returns: undefined };
      pbx_reverse_payment: { Args: { p_payment_id: string; p_reason: string }; Returns: undefined };
      pbx_close_settlement: { Args: { p_budget_id: string; p_note?: string | null }; Returns: undefined };
      pbx_reopen_settlement: { Args: { p_budget_id: string; p_reason: string }; Returns: undefined };
      pbx_settlement_summary: { Args: { p_budget_id: string }; Returns: PbxJson };
      pbx_set_rate: { Args: { p_company_id: string; p_currency: string; p_rate_key: string; p_amount: number; p_note?: string | null }; Returns: string };
      pbx_add_category: { Args: { p_company_id: string; p_label: string }; Returns: string };
      pbx_grant_access: { Args: { p_user_id: string; p_company_id: string; p_capabilities?: string[]; p_note?: string | null }; Returns: string };
      pbx_revoke_access: { Args: { p_user_id: string; p_company_id: string }; Returns: undefined };
      inv_employee_lookup: { Args: { p_company_id: string; p_query: string }; Returns: { employee_id: string; display_name: string; employee_number: string; department_name: string | null }[] };
      inv_my_equipment: { Args: Record<string, never>; Returns: InvMyEquipmentRow[] };
      inv_pending_sales_checks: { Args: Record<string, never>; Returns: InvJson };
      inv_employee_outstanding: { Args: { p_company_id: string; p_employee_id?: string | null; p_include_inactive?: boolean }; Returns: InvOutstandingRow[] };
      inv_reassign_unit: { Args: { p_unit_id: string; p_to: string; p_employee_id: string | null; p_reason: string; p_key: string }; Returns: InvJson };
      inv_preview_legacy_assets: { Args: { p_company_id: string }; Returns: InvLegacyAssetRow[] };
      inv_import_legacy_assets: { Args: { p_company_id: string; p_rows: InvJson }; Returns: InvJson };
      // Inventory stock functions (20261201000300). Every movement takes an idempotency key (p_key, 8-120 characters).
      inv_save_location: { Args: { p_company_id: string; p_location_id: string | null; p_code: string; p_name: string; p_timezone: string; p_kind?: string; p_address?: string | null; p_is_active?: boolean }; Returns: string };
      inv_save_bin: { Args: { p_location_id: string; p_bin_id: string | null; p_code: string; p_label?: string | null; p_is_active?: boolean }; Returns: string };
      inv_set_operator_locations: { Args: { p_company_id: string; p_user_id: string; p_location_ids: string[] }; Returns: number };
      inv_save_category: { Args: { p_company_id: string; p_category_id: string | null; p_name: string; p_parent_id?: string | null; p_sort_order?: number; p_is_active?: boolean }; Returns: string };
      inv_save_item: { Args: { p_company_id: string; p_item_id: string | null; p_fields: InvJson }; Returns: string };
      inv_replace_item: { Args: { p_item_id: string; p_fields: InvJson; p_reason: string }; Returns: string };
      inv_set_company_sharing: { Args: { p_owner_company_id: string; p_use_company_id: string; p_enabled: boolean; p_note?: string | null }; Returns: string };
      inv_register_unit: { Args: { p_company_id: string; p_item_id: string; p_serial_number?: string | null; p_location_id?: string | null; p_bin_id?: string | null; p_condition?: string; p_holder?: InvJson | null; p_cost?: InvJson | null; p_notes?: string | null; p_key?: string | null }; Returns: InvJson };
      inv_ensure_bin_label: { Args: { p_company_id: string; p_item_id: string; p_location_id: string; p_bin_id?: string | null }; Returns: InvJson };
      inv_record_label_print: { Args: { p_company_id: string; p_unit_id?: string | null; p_balance_id?: string | null }; Returns: string };
      inv_start_count: { Args: { p_company_id: string; p_location_id: string; p_kind: string; p_note?: string | null }; Returns: InvJson };
      inv_save_count_line: { Args: { p_count_id: string; p_counted_qty: number; p_unit_id?: string | null; p_item_id?: string | null; p_bin_id?: string | null; p_condition?: string | null; p_reason?: string | null; p_note?: string | null; p_balance_id?: string | null }; Returns: string };
      inv_confirm_count: { Args: { p_company_id: string; p_count_id: string; p_key: string; p_note?: string | null }; Returns: InvJson };
      inv_cancel_count: { Args: { p_company_id: string; p_count_id: string; p_reason: string }; Returns: undefined };
      inv_confirm_opening_custody: { Args: { p_company_id: string; p_key: string; p_lines: InvJson; p_note?: string | null }; Returns: InvJson };
      inv_receive_stock: { Args: { p_company_id: string; p_location_id: string; p_key: string; p_lines: InvJson; p_rental?: InvJson | null; p_note?: string | null }; Returns: InvJson };
      inv_issue_to_employee: { Args: { p_company_id: string; p_location_id: string; p_employee_id: string; p_key: string; p_lines: InvJson; p_expected_return_at?: string | null; p_note?: string | null; p_request_id?: string | null }; Returns: InvJson };
      inv_return_from_employee: { Args: { p_company_id: string; p_location_id: string; p_employee_id: string; p_key: string; p_lines: InvJson; p_note?: string | null }; Returns: InvJson };
      inv_dispatch_to_project: { Args: { p_company_id: string; p_location_id: string; p_project_id: string; p_key: string; p_lines: InvJson; p_request_id?: string | null; p_expected_return_at?: string | null; p_note?: string | null }; Returns: InvJson };
      inv_return_from_project: { Args: { p_company_id: string; p_location_id: string; p_project_id: string; p_key: string; p_lines: InvJson; p_note?: string | null }; Returns: InvJson };
      inv_transfer_between_projects: { Args: { p_company_id: string; p_from_project_id: string; p_to_project_id: string; p_key: string; p_lines: InvJson; p_request_id: string; p_expected_return_at?: string | null; p_note?: string | null }; Returns: InvJson };
      inv_transfer_dispatch: { Args: { p_company_id: string; p_from_location_id: string; p_to_location_id: string; p_key: string; p_lines: InvJson; p_expected_at?: string | null; p_carrier?: string | null; p_reference?: string | null; p_note?: string | null }; Returns: InvJson };
      inv_transfer_receive: { Args: { p_company_id: string; p_transfer_id: string; p_key: string; p_lines?: InvJson | null; p_note?: string | null }; Returns: InvJson };
      inv_consume: { Args: { p_company_id: string; p_location_id: string; p_key: string; p_lines: InvJson; p_employee_id?: string | null; p_project_id?: string | null; p_request_id?: string | null; p_note?: string | null }; Returns: InvJson };
      inv_return_unused: { Args: { p_company_id: string; p_location_id: string; p_key: string; p_lines: InvJson; p_employee_id?: string | null; p_project_id?: string | null; p_note?: string | null }; Returns: InvJson };
      inv_repair_out: { Args: { p_company_id: string; p_location_id: string; p_key: string; p_lines: InvJson; p_repair_reference: string; p_expected_return_at?: string | null; p_note?: string | null }; Returns: InvJson };
      inv_repair_in: { Args: { p_company_id: string; p_location_id: string; p_key: string; p_lines: InvJson; p_note?: string | null }; Returns: InvJson };
      inv_pack_kit: { Args: { p_company_id: string; p_location_id: string; p_key: string; p_kit_unit_id: string; p_lines: InvJson; p_note?: string | null }; Returns: InvJson };
      inv_unpack_kit: { Args: { p_company_id: string; p_location_id: string; p_key: string; p_kit_unit_id: string; p_lines?: InvJson | null; p_note?: string | null }; Returns: InvJson };
      inv_set_kit_line: { Args: { p_company_id: string; p_kit_unit_id: string; p_item_id: string; p_expected_qty?: number | null; p_is_required?: boolean | null; p_note?: string | null; p_remove?: boolean }; Returns: string };
      inv_check_condition: { Args: { p_company_id: string; p_location_id: string; p_key: string; p_lines: InvJson; p_note?: string | null }; Returns: InvJson };
      inv_adjust_stock: { Args: { p_company_id: string; p_location_id: string; p_key: string; p_action: string; p_lines: InvJson; p_reason: string }; Returns: InvJson };
      inv_correct_movement: { Args: { p_company_id: string; p_movement_id: string; p_key: string; p_reason: string; p_lines: InvJson }; Returns: InvJson };
      inv_return_rental: { Args: { p_company_id: string; p_location_id: string; p_key: string; p_rental_id: string; p_lines?: InvJson | null; p_note?: string | null }; Returns: InvJson };
      inv_transaction_status: { Args: { p_company_id: string; p_key: string }; Returns: InvJson };
      inv_ledger_problems: { Args: Record<string, never>; Returns: { problem: string; company_id: string | null; subject_id: string | null; detail: string }[] };
      // Projects & Tasks functions (20261120000000-500). Writes are only these; the database enforces who may call what.
      proj_has_access: { Args: { p_company_id: string }; Returns: boolean };
      proj_has_capability: { Args: { p_company_id: string; p_capability: string }; Returns: boolean };
      proj_grant_access: { Args: { p_user_id: string; p_company_id: string; p_capabilities?: string[]; p_note?: string | null }; Returns: string };
      proj_revoke_access: { Args: { p_user_id: string; p_company_id: string }; Returns: undefined };
      proj_set_company_code: { Args: { p_company_id: string; p_reference_code: string }; Returns: undefined };
      proj_people: { Args: Record<string, never>; Returns: ProjPersonRow[] };
      proj_staff_directory: { Args: Record<string, never>; Returns: { user_id: string; full_name: string | null; email: string | null }[] };
      proj_directory: { Args: Record<string, never>; Returns: ProjDirectoryRow[] };
      proj_handover_for_opportunity: { Args: { p_opportunity_id: string }; Returns: ProjHandoverStatusRow[] };
      proj_set_handover_site_contact: { Args: { p_handover_id: string; p_contact_id: string | null }; Returns: undefined };
      proj_handover_parties: { Args: { p_handover_id: string }; Returns: unknown };
      proj_project_handover: { Args: { p_project_id: string }; Returns: unknown };
      proj_save_handover: { Args: { p_opportunity_id: string; p_fields?: Record<string, unknown>; p_expected_version?: number | null }; Returns: string };
      proj_submit_handover: { Args: { p_handover_id: string }; Returns: undefined };
      proj_assign_handover_pm: { Args: { p_handover_id: string; p_pm_user_id: string }; Returns: undefined };
      proj_request_handover_clarification: { Args: { p_handover_id: string; p_note: string }; Returns: undefined };
      proj_withdraw_handover: { Args: { p_handover_id: string; p_reason: string }; Returns: undefined };
      proj_accept_handover: { Args: { p_handover_id: string }; Returns: string };
      proj_create_internal_project: {
        Args: { p_company_id: string; p_name: string; p_owner_user_id: string; p_is_ongoing?: boolean; p_priority?: string; p_start_date?: string | null; p_end_date?: string | null; p_summary?: string | null; p_site_timezone?: string };
        Returns: string;
      };
      proj_assign_pm: { Args: { p_project_id: string; p_pm_user_id: string; p_reason?: string | null }; Returns: undefined };
      proj_set_acting_pm: { Args: { p_project_id: string; p_user_id: string; p_until: string }; Returns: undefined };
      proj_end_acting_pm: { Args: { p_project_id: string; p_user_id: string }; Returns: undefined };
      proj_update_project: { Args: { p_project_id: string; p_patch: Record<string, unknown>; p_expected_version?: number | null }; Returns: undefined };
      proj_set_status: { Args: { p_project_id: string; p_to: string; p_reason?: string | null; p_review_date?: string | null; p_expected_version?: number | null }; Returns: undefined };
      proj_add_member: { Args: { p_project_id: string; p_user_id: string; p_team_id?: string | null }; Returns: undefined };
      proj_set_member_team: { Args: { p_project_id: string; p_user_id: string; p_team_id: string | null }; Returns: undefined };
      proj_remove_member: { Args: { p_project_id: string; p_user_id: string; p_reason?: string | null; p_reassign_to?: string | null }; Returns: undefined };
      proj_save_team: { Args: { p_project_id: string; p_team_id: string | null; p_name: string; p_head_user_id: string; p_department_id?: string | null }; Returns: string };
      proj_remove_team: { Args: { p_project_id: string; p_team_id: string }; Returns: undefined };
      proj_set_sales_link: { Args: { p_project_id: string; p_user_id: string; p_linked: boolean }; Returns: undefined };
      proj_project_people: { Args: { p_project_id: string }; Returns: ProjProjectPersonRow[] };
      proj_milestone_progress: { Args: { p_project_id: string }; Returns: ProjMilestoneProgressRow[] };
      proj_save_milestone: { Args: { p_project_id: string; p_milestone_id: string | null; p_fields: Record<string, unknown> }; Returns: string };
      proj_set_milestone_status: { Args: { p_milestone_id: string; p_to: string; p_note?: string | null }; Returns: undefined };
      proj_save_deliverable: { Args: { p_project_id: string; p_deliverable_id: string | null; p_fields: Record<string, unknown> }; Returns: string };
      proj_set_deliverable_status: { Args: { p_deliverable_id: string; p_to: string; p_note?: string | null }; Returns: undefined };
      proj_create_task: { Args: { p_project_id: string; p_fields: Record<string, unknown> }; Returns: string };
      proj_update_task: { Args: { p_task_id: string; p_fields: Record<string, unknown>; p_expected_version?: number | null }; Returns: number };
      proj_reassign_task: { Args: { p_task_id: string; p_assignee_id: string; p_note?: string | null }; Returns: undefined };
      proj_set_task_status: { Args: { p_task_id: string; p_to: string; p_note?: string | null; p_expected_version?: number | null }; Returns: undefined };
      proj_block_task: { Args: { p_task_id: string; p_reason: string; p_unblock_owner?: string | null; p_unblock_action?: string | null }; Returns: undefined };
      proj_unblock_task: { Args: { p_task_id: string; p_note?: string | null }; Returns: undefined };
      proj_comment_task: { Args: { p_task_id: string; p_body: string }; Returns: string };
      proj_edit_task_comment: { Args: { p_comment_id: string; p_body: string }; Returns: undefined };
      proj_task_affected: { Args: { p_task_id: string; p_new_due?: string | null }; Returns: ProjTaskAffectedRow[] };
      proj_save_plan_item: { Args: { p_project_id: string; p_item_id: string | null; p_fields: Record<string, unknown> }; Returns: string };
      proj_delete_plan_item: { Args: { p_item_id: string }; Returns: undefined };
      proj_apply_plan_template: { Args: { p_project_id: string; p_plan: string; p_items: Record<string, unknown>[]; p_base_date?: string | null }; Returns: number };
      proj_save_external_dependency: { Args: { p_project_id: string; p_dependency_id: string | null; p_fields: Record<string, unknown> }; Returns: string };
      proj_delete_external_dependency: { Args: { p_dependency_id: string }; Returns: undefined };
      proj_save_booking: { Args: { p_project_id: string; p_booking_id: string | null; p_fields: Record<string, unknown> }; Returns: string };
      proj_booking_conflicts: { Args: { p_booking_id: string }; Returns: ProjBookingConflictRow[] };
      proj_confirm_booking: { Args: { p_booking_id: string; p_override_reason?: string | null }; Returns: { confirmed: boolean; conflicts: number; overridden: boolean } };
      proj_cancel_booking: { Args: { p_booking_id: string; p_reason?: string | null }; Returns: undefined };
      proj_my_calendar: { Args: { p_from: string; p_to: string; p_view_tz?: string }; Returns: ProjMyCalendarRow[] };
      proj_company_calendar: { Args: { p_company_id: string; p_from: string; p_to: string }; Returns: ProjCompanyCalendarRow[] };
      proj_project_calendar: { Args: { p_project_id: string; p_from: string; p_to: string; p_view_tz?: string }; Returns: ProjProjectCalendarRow[] };
      proj_post_message: { Args: { p_project_id: string; p_body: string; p_parent_id?: string | null; p_nonce?: string | null; p_mentions?: string[] }; Returns: string };
      proj_edit_message: { Args: { p_message_id: string; p_body: string }; Returns: undefined };
      proj_delete_message: { Args: { p_message_id: string; p_reason?: string | null }; Returns: undefined };
      proj_messages_since: { Args: { p_project_id: string; p_after_seq?: number; p_changed_since?: string | null; p_limit?: number }; Returns: ProjMessageFeedRow[] };
      proj_messages_before: { Args: { p_project_id: string; p_before_seq?: number | null; p_limit?: number }; Returns: ProjMessageFeedRow[] };
      proj_company_labels: { Args: Record<string, never>; Returns: { company_id: string; name: string }[] };
      proj_mark_read: { Args: { p_project_id: string }; Returns: undefined };
      proj_unread_counts: { Args: Record<string, never>; Returns: ProjUnreadRow[] };
      proj_scope_decisions_waiting: { Args: Record<string, never>; Returns: ProjScopeDecisionWaitingRow[] };
      proj_scope_decision_context: { Args: { p_scope_change_id: string }; Returns: ProjScopeDecisionContextRow[] };
      proj_my_notifications: { Args: { p_limit?: number; p_only_unread?: boolean }; Returns: ProjNotificationRow[] };
      proj_mark_notifications_read: { Args: { p_ids?: string[] | null }; Returns: number };
      proj_create_upload_intent: {
        Args: { p_project_id: string; p_original_name: string; p_mime_type: string; p_size_bytes: number; p_safe_name: string; p_purpose?: string; p_label?: string | null; p_restricted?: boolean };
        Returns: { intent_id: string; quarantine_path: string }[];
      };
      proj_get_upload_intent: { Args: { p_intent_id: string }; Returns: ProjUploadIntent[] };
      proj_register_uploaded_file: { Args: { p_intent_id: string }; Returns: string };
      proj_add_link: { Args: { p_project_id: string; p_label: string; p_url: string; p_purpose?: string; p_restricted?: boolean }; Returns: string };
      proj_remove_file: { Args: { p_file_id: string }; Returns: string | null };
      // Service role only (never callable from a browser session):
      proj_mark_upload_intent: { Args: { p_intent_id: string; p_status: string; p_reason?: string | null }; Returns: undefined };
      proj_expire_upload_intents: { Args: Record<string, never>; Returns: { quarantine_path: string; final_path: string; orphaned_validated: boolean }[] };
      proj_abandoned_upload_objects: {
        Args: { p_grace?: string };
        Returns: { bucket: string; object_name: string; size_bytes: number; uploaded_at: string; reason: string; safe_to_delete: boolean; intent_id: string | null; intent_status: string | null }[];
      };
      proj_record_feedback: { Args: { p_project_id: string; p_fields: Record<string, unknown> }; Returns: string };
      proj_update_feedback: { Args: { p_feedback_id: string; p_fields: Record<string, unknown> }; Returns: undefined };
      proj_propose_scope_change: { Args: { p_project_id: string; p_fields: Record<string, unknown> }; Returns: string };
      proj_set_scope_change_commercial: { Args: { p_scope_change_id: string; p_currency: string | null; p_amount: number | null; p_note: string | null }; Returns: undefined };
      proj_withdraw_scope_change: { Args: { p_scope_change_id: string }; Returns: undefined };
      proj_decide_scope_change: { Args: { p_scope_change_id: string; p_decision: string; p_note?: string | null }; Returns: undefined };
      proj_current_plan_payload: { Args: { p_project_id: string }; Returns: Record<string, unknown> | null };
      proj_issue_plan: { Args: { p_project_id: string; p_client_reference?: string | null; p_note?: string | null }; Returns: string };
      proj_plan_outdated: { Args: { p_project_id: string }; Returns: boolean | null };
      proj_plan_preview: { Args: { p_project_id: string }; Returns: { payload: Record<string, unknown>; hash: string } | null };
      proj_issue_plan_checked: { Args: { p_project_id: string; p_expected_hash: string; p_client_reference?: string | null; p_note?: string | null }; Returns: string };
      proj_set_client_timeline_tasks: { Args: { p_project_id: string; p_rows: { task_id: string; client_title: string }[] }; Returns: unknown };
      ops_crew_overlaps: { Args: { p_company_id: string }; Returns: unknown };
      ops_overview: { Args: { p_company_id: string }; Returns: unknown };
      ops_upcoming_work: { Args: { p_company_id: string | null }; Returns: unknown };
      record_employment_change: { Args: { p_employee_id: string; p_effective_date: string; p_job_title: string | null; p_basic: number | null; p_other: number | null; p_note: string | null }; Returns: unknown };
      dismiss_employment_change: { Args: { p_event_id: string }; Returns: unknown };
      correct_pay_record: { Args: { p_compensation_id: string; p_effective_from: string | null; p_basic: number | null; p_allowances: unknown; p_reason: string; p_request_key: string }; Returns: unknown };
      apply_due_employment_changes: { Args: { p_at?: string }; Returns: unknown };
      hr_business_today: { Args: { p_country_code: string }; Returns: string };
      can_request_personal_correction: { Args: Record<string, never>; Returns: boolean };
      decide_pay_change: { Args: { p_approval_id: string; p_decision: string; p_note: string | null }; Returns: unknown };
      decide_personal_correction: { Args: { p_request_id: string; p_decision: string; p_note: string | null }; Returns: unknown };
      list_pay_change_approvals: { Args: { p_employee_id?: string | null }; Returns: unknown };
      list_personal_corrections: { Args: Record<string, never>; Returns: unknown };
      list_personal_correction_links: { Args: { p_request_id: string }; Returns: unknown };
      mark_personal_correction_applied: { Args: { p_request_id: string; p_change_kind: string; p_change_id: string }; Returns: unknown };
      reassign_personal_correction: { Args: { p_request_id: string; p_reviewer_employee_id: string; p_note: string }; Returns: unknown };
      request_personal_correction: { Args: { p_category: string; p_subject: string; p_current_value: string; p_proposed_value: string; p_difference: string | null; p_effective_date: string; p_reason: string; p_request_key: string }; Returns: unknown };
      resolve_approver_for_company_excluding: { Args: { p_approver_type: string; p_company_id: string; p_exclude_user: string | null }; Returns: string | null };
      withdraw_pay_change: { Args: { p_approval_id: string }; Returns: unknown };
      withdraw_personal_correction: { Args: { p_request_id: string }; Returns: unknown };
      // HR Batch 1, row 93 (migration 20270126000500): end of employment, access cutoff, correction of a recorded last day, rehire.
      hr_exit_impact: { Args: { p_employee_id: string; p_last_day: string | null }; Returns: unknown };
      hr_schedule_exit: { Args: { p_employee_id: string; p_last_day: string; p_access_cutoff_at: string | null; p_reason: string }; Returns: unknown };
      hr_cancel_exit: { Args: { p_exit_id: string; p_reason: string }; Returns: unknown };
      hr_apply_exit_now: { Args: { p_exit_id: string }; Returns: unknown };
      hr_process_due_exits: { Args: { p_at?: string }; Returns: unknown };
      session_employment_check: { Args: Record<string, never>; Returns: unknown };
      hr_exit_correction_impact: { Args: { p_employee_id: string; p_new_last_day: string }; Returns: unknown };
      hr_request_exit_correction: { Args: { p_employee_id: string; p_new_last_day: string; p_reason: string }; Returns: unknown };
      hr_withdraw_exit_correction: { Args: { p_correction_id: string }; Returns: unknown };
      hr_decide_exit_correction: { Args: { p_correction_id: string; p_approve: boolean; p_note: string | null }; Returns: unknown };
      leave_hr_final_waiting: { Args: Record<string, never>; Returns: unknown };
      hr_correction_notices_list: { Args: Record<string, never>; Returns: unknown };
      hr_correction_respond: { Args: { p_notice_id: string; p_revision: number; p_response: string; p_note: string | null; p_suggestion: string | null; p_evidence: string | null }; Returns: unknown };
      hr_correction_resolve: { Args: { p_notice_id: string; p_revision: number; p_action: string; p_note: string }; Returns: unknown };
      pay_change_progress: { Args: Record<string, never>; Returns: unknown };
      pay_change_authorise: { Args: { p_approval_id: string; p_note: string | null }; Returns: unknown };
      hr_rehire_employee: { Args: { p_employee_id: string; p_start_date: string; p_reason: string }; Returns: unknown };
      hr_reconcile_period_balance: { Args: { p_period_id: string; p_note: string }; Returns: unknown };
      account_rehire_review_state: { Args: { p_user_id: string }; Returns: unknown };
      record_rehire_access_review: { Args: { p_user_id: string; p_note: string }; Returns: unknown };
      ops_tv_board: { Args: { p_company_id: string }; Returns: unknown };
      ops_tv_my_display: { Args: Record<string, never>; Returns: unknown };
      ops_tv_register_display: { Args: { p_user_id: string; p_company_id: string; p_label: string; p_office_tz?: string | null }; Returns: unknown };
      ops_tv_revoke_display: { Args: { p_display_id: string }; Returns: unknown };
      ops_tv_list_displays: { Args: { p_company_id: string }; Returns: unknown };
      ops_set_enquiry_planning: { Args: { p_opportunity_id: string; p_patch: unknown }; Returns: undefined };
      proj_closeout_claim: { Args: { p_project_id: string; p_payload_hash: string; p_limit: number }; Returns: unknown };
      proj_closeout_finish: { Args: { p_project_id: string; p_payload_hash: string; p_ok: boolean; p_provider_kind: string | null; p_answer: unknown }; Returns: undefined };
      proj_closeout_evidence: { Args: { p_project_id: string }; Returns: unknown };
      proj_closeout_save_draft: { Args: { p_project_id: string; p_snapshot: unknown; p_selection: unknown; p_payload_hash: string; p_generation: string; p_provider_kind: string | null; p_sections: unknown; p_source_refs: unknown }; Returns: unknown };
      proj_closeout_save_edits: { Args: { p_report_id: string; p_sections: unknown; p_expected_version: number | null }; Returns: number };
      proj_closeout_approve: { Args: { p_report_id: string; p_expected_version: number | null }; Returns: undefined };
      proj_closeout_discard_draft: { Args: { p_report_id: string }; Returns: undefined };
      proj_dp_plan: { Args: { p_project_id: string }; Returns: unknown };
      proj_equipment_readiness: { Args: { p_project_id: string }; Returns: unknown };
      proj_resolve_equipment_review: { Args: { p_review_id: string; p_note?: string | null }; Returns: undefined };
      proj_project_editions: { Args: Record<string, never>; Returns: { project_id: string; edition_id: string; label: string | null; start_date: string | null; end_date: string | null }[] };
      proj_projects_for_edition: { Args: { p_edition_id: string }; Returns: { project_id: string; reference: string; name: string; status: string }[] };
      proj_dp_save_item: { Args: { p_project_id: string; p_item_id: string | null; p_fields: Record<string, unknown>; p_expected_version?: number | null; p_source?: string }; Returns: unknown };
      proj_dp_remove_item: { Args: { p_item_id: string }; Returns: undefined };
      proj_dp_save_line: { Args: { p_item_id: string; p_line_id: string | null; p_fields: Record<string, unknown>; p_expected_version?: number | null; p_source?: string }; Returns: unknown };
      proj_dp_remove_line: { Args: { p_line_id: string }; Returns: undefined };
      proj_dp_delegate: { Args: { p_project_id: string; p_section: string; p_user: string | null }; Returns: undefined };
      proj_dp_release: { Args: { p_project_id: string; p_item_ids?: string[] | null }; Returns: unknown };
      proj_dp_declare_same: { Args: { p_line_id: string; p_request_line_id: string; p_expect: Record<string, unknown> }; Returns: unknown };
      inv_add_request_line_once: { Args: { p_client_key: string; p_request_id: string; p_item_id: string; p_qty: number; p_note?: string | null; p_expected_version?: number | null }; Returns: string };
      is_global_founder: { Args: Record<string, never>; Returns: boolean };
      is_protected_founder: { Args: { p_user: string }; Returns: boolean };
      account_deactivation_blockers: { Args: { p_user_id: string }; Returns: string[] };
      account_unlink_employees: { Args: { p_user: string; p_ids: string[]; p_token: string }; Returns: string[] };
      account_unlinked_by: { Args: { p_token: string }; Returns: string[] };
      account_relink_employees: { Args: { p_user: string; p_token: string }; Returns: string[] };
      account_unlink_forget: { Args: { p_token: string }; Returns: undefined };
      inv_create_request_once: { Args: { p_client_key: string; p_kind: string; p_project_id?: string | null; p_employee_id?: string | null; p_title?: string | null; p_plan?: unknown; p_timezone?: string | null; p_destination?: string | null; p_pickup_location_id?: string | null; p_note?: string | null }; Returns: string };
      proj_dp_raise_correction: { Args: { p_project_id: string; p_target_type: string; p_target_id: string | null; p_body: string }; Returns: string };
      proj_dp_decide_correction: { Args: { p_correction_id: string; p_decision: string; p_note?: string | null }; Returns: undefined };
      proj_dp_decide_change: { Args: { p_change_id: string; p_decision: string; p_note?: string | null }; Returns: undefined };
      proj_dp_add_sequence: { Args: { p_item_id: string; p_section: string; p_steps: Record<string, unknown>[] }; Returns: unknown };
      proj_dp_add_lines: { Args: { p_item_id: string; p_section: string; p_rows: Record<string, unknown>[]; p_chain?: boolean }; Returns: unknown };
      proj_dp_reorder_lines: { Args: { p_item_id: string; p_line_ids: string[] }; Returns: unknown };
      proj_set_task_output: { Args: { p_task_id: string; p_label: string | null; p_qty?: number | null; p_required?: boolean; p_expected_version?: number | null }; Returns: unknown };
      proj_submit_task_output: { Args: { p_task_id: string; p_file_id: string; p_snapshot_file_id?: string | null; p_item_count?: number; p_note?: string | null; p_mutable_link?: boolean; p_client_key?: string | null; p_expected_current?: number | null }; Returns: unknown };
      proj_decide_task_output: { Args: { p_version_id: string; p_decision: string; p_note?: string | null }; Returns: unknown };
      proj_link_feedback_output: { Args: { p_feedback_id: string; p_version_id?: string | null; p_activation_id?: string | null }; Returns: undefined };
      proj_deliverables_register: { Args: { p_project_id: string; p_task_id?: string | null }; Returns: unknown };
      proj_save_site_activity: { Args: { p_project_id: string; p_item_id: string | null; p_fields: Record<string, unknown> }; Returns: unknown };
      proj_add_site_activities: { Args: { p_project_id: string; p_rows: Record<string, unknown>[] }; Returns: unknown };
      proj_set_site_crew: { Args: { p_item_id: string; p_rows: Record<string, unknown>[]; p_override_reason?: string | null }; Returns: unknown };
      proj_setup_teams: { Args: { p_project_id: string; p_teams: Record<string, unknown>[]; p_confirm_access?: boolean }; Returns: unknown };
      proj_set_activity_readiness: { Args: { p_item_id: string; p_fields: Record<string, unknown> }; Returns: unknown };
      proj_site_technician_candidates: { Args: { p_project_id: string }; Returns: { user_id: string; name: string; is_member: boolean }[] };
      proj_my_site_assignments: { Args: Record<string, never>; Returns: unknown };
      proj_assign_output_reviewer: { Args: { p_version_id: string; p_reviewer: string | null }; Returns: unknown };
      proj_reroute_output_review: { Args: { p_version_id: string }; Returns: unknown };
      proj_site_briefing: { Args: { p_project_id: string }; Returns: unknown };
      proj_apply_project_dates: { Args: { p_item_id: string }; Returns: unknown };
      proj_record_site_start: { Args: { p_item_id: string; p_started_at?: string | null; p_note?: string | null }; Returns: unknown };
      proj_clear_site_start: { Args: { p_item_id: string }; Returns: unknown };
      proj_preview_site_assignment: { Args: { p_item_id: string; p_user_id: string }; Returns: unknown };
      proj_site_activities_read: { Args: { p_company_id: string; p_project_id?: string | null; p_limit?: number }; Returns: unknown };
      proj_save_shipment: { Args: { p_project_id: string; p_shipment_id: string | null; p_fields: Record<string, unknown> }; Returns: unknown };
      proj_remove_shipment: { Args: { p_shipment_id: string }; Returns: undefined };
      proj_site_schedule: { Args: { p_project_id: string }; Returns: unknown };
      proj_work_overview: { Args: { p_project_id: string }; Returns: unknown };
      proj_dp_seed_scope: { Args: { p_project_id: string }; Returns: unknown };
      proj_dp_reconcile_task: { Args: { p_line_id: string; p_action: string }; Returns: unknown };
      proj_dp_apply_import: { Args: { p_project_id: string; p_expected_rev: number; p_items: Record<string, unknown>[]; p_lines: Record<string, unknown>[] }; Returns: unknown };
      proj_record_plan_sent: { Args: { p_plan_id: string; p_note: string }; Returns: undefined };
      proj_record_plan_accepted: { Args: { p_plan_id: string; p_accepted_on: string; p_contact: string; p_note?: string | null }; Returns: undefined };
      proj_completion_review: { Args: { p_project_id: string }; Returns: ProjCompletionReviewRow[] };
      proj_complete_project: { Args: { p_project_id: string; p_fields: Record<string, unknown>; p_resolutions?: Record<string, unknown>[] }; Returns: string };
      proj_reopen_project: { Args: { p_project_id: string; p_reason: string }; Returns: undefined };
      get_contract_as_of: {
        Args: { p_employee_id: string; p_as_of: string };
        Returns: Database["public"]["Tables"]["employment_contracts"]["Row"][];
      };
      resolve_policy: {
        Args: { p_country_code: string; p_policy_type: PolicyType; p_as_of: string };
        Returns: Record<string, unknown> | null;
      };
      resolve_approver: {
        Args: { p_approver_type: string; p_employee_id: string };
        Returns: string | null;
      };
      get_employee_manager_name: {
        Args: { p_employee_id: string };
        Returns: string | null;
      };
      hr_attendance_gap_report: { Args: { p_work_date: string; p_from: string; p_to: string; p_work_mode: string; p_project_id: string | null; p_facts: string }; Returns: unknown };
      hr_attendance_gap_respond: { Args: { p_id: string; p_confirm: boolean; p_note: string | null }; Returns: string };
      hr_attendance_gap_resolve: { Args: { p_id: string; p_record: boolean; p_note: string }; Returns: string };
      hr_attendance_gap_list: { Args: never; Returns: unknown };
      hr_attendance_gap_projects: { Args: never; Returns: { id: string; name: string }[] };
      hr_record_attendance_register_reviewed: { Args: { p_work_date: string; p_rows: unknown }; Returns: { attendance_employee_id: string; held: boolean; credited: boolean; reversed: boolean; needs_policy_review: boolean; unchanged: boolean }[] };
      hr_remove_attendance_reviewed: { Args: { p_record_id: string; p_reason: string }; Returns: string };
      hr_correct_attendance_reviewed: { Args: { p_session_id: string; p_clock_in_at: string; p_clock_out_at: string; p_reason: string }; Returns: string };
      hr_attendance_change_apply: { Args: { p_change_id: string; p_notice_id: string; p_revision: number }; Returns: string };
      hr_attendance_change_withdraw: { Args: { p_change_id: string; p_notice_id: string; p_revision: number }; Returns: string };
      hr_correction_add_facts: { Args: { p_notice_id: string; p_revision: number; p_note: string }; Returns: undefined };
      payroll_first_salary_split: {
        Args: { p_run_id: string; p_employee_id: string; p_split_key: string; p_earlier_basic: number; p_earlier_allowance: number; p_note: string }
        Returns: undefined
      }
      payroll_first_salary_list: { Args: { p_run_id: string }; Returns: unknown };
      payroll_prior_pay_confirm: { Args: { p_run_id: string; p_employee_id: string; p_terms_key: string; p_period_start: string; p_evidence_ref: string }; Returns: undefined };
      payroll_first_salary_check: { Args: { p_run_id: string; p_employee_id: string; p_terms_key: string; p_base_salary: number; p_currency: string; p_effective_from: string; p_evidence_ref: string; p_proration_reason: string | null }; Returns: undefined };
      hr_run_reminders: { Args: { p_now?: string }; Returns: unknown };
      hr_attention_items: { Args: Record<string, never>; Returns: unknown };
      attendance_lead_candidates: {
        Args: Record<string, never>;
        Returns: { employee_id: string; display_name: string }[];
      };
      recovery_decider_inbox: {
        Args: { p_request_ids?: string[] | null };
        Returns: {
          approval_id: string;
          step_order: number;
          workflow_id: string | null;
          approver_id: string | null;
          queue_roles: string[] | null;
          approval_created_at: string;
          id: string;
          employee_id: string;
          employee_name: string;
          company_id: string;
          country_code: string;
          work_date: string;
          event_type: string;
          proposed_days: number;
          attendance_record_id: string | null;
          corrected_at: string | null;
          work_mode: string | null;
          project_name: string | null;
          project_lead_employee_id: string | null;
          applicant_route: string | null;
          needs_policy_review: boolean;
          routing_issue: string | null;
          recovery_window_id: string | null;
          consumption_ack_at: string | null;
        }[];
      };
      account_holdings: {
        Args: { p_user_id: string };
        Returns: Record<string, unknown>;
      };
      account_status_details: {
        Args: { p_user_id: string };
        Returns: Record<string, unknown> | null;
      };
      i_am_c_level: {
        Args: { p_company_id: string };
        Returns: boolean;
      };
      employee_is_c_level: {
        Args: { p_employee_id: string };
        Returns: boolean;
      };
      decide_leave_approval: {
        Args: { p_approval_id: string; p_decision: ApprovalDecision; p_comments?: string | null };
        Returns: undefined;
      };
      create_initial_approval: {
        Args: { p_entity_type: ApprovableEntity; p_entity_id: string };
        Returns: string;
      };
      record_overnight_recovery_credit: {
        Args: {
          p_employee_id: string;
          p_work_date: string;
          p_completed_normal_scheduled_day: boolean;
          p_active_hours_after_midnight: number;
        };
        Returns: { credited: boolean; credit_days: number }[];
      };
      recovery_credit_days_for_hours: {
        Args: { p_hours: number | null };
        Returns: number;
      };
      is_recovery_eligible_day: {
        Args: { p_country_code: string; p_work_date: string };
        Returns: { is_recovery_day: boolean; holiday_name: string | null }[];
      };
      country_timezone: {
        Args: { p_country_code: string | null };
        Returns: string;
      };
      hr_verify_recovery_window: {
        Args: { p_window_id: string; p_note: string };
        Returns: undefined;
      };
      hr_acknowledge_recovery_reduction: {
        Args: { p_request_id: string; p_note: string };
        Returns: undefined;
      };
      onboarding_access_snapshot: {
        Args: { p_employee_id: string };
        Returns: unknown;
      };
      acknowledge_hr_queue_item: {
        Args: { p_kind: string; p_source_id: string; p_source_date: string; p_note?: string | null };
        Returns: undefined;
      };
      acknowledge_recovery_alert: {
        Args: { p_alert_id: string; p_note?: string | null };
        Returns: undefined;
      };
      get_recovery_request_blocker: {
        Args: { p_request_id: string };
        Returns: string | null;
      };
      hr_correct_attendance_session: {
        Args: { p_session_id: string; p_clock_in_at: string; p_clock_out_at: string; p_reason: string };
        Returns: undefined;
      };
      hr_add_missing_attendance: {
        Args: {
          p_employee_id: string;
          p_clock_in_at: string;
          p_clock_out_at: string;
          p_work_mode: AttendanceWorkMode;
          p_project_name?: string | null;
          p_project_lead_employee_id?: string | null;
          p_reason: string;
        };
        Returns: string;
      };
      seed_recovery_windows_policy_drafts: {
        Args: Record<string, never>;
        Returns: { country_code: string; policy_type: string; version_no: number | null; action: string }[];
      };
      activate_recovery_windows_policy: {
        Args: { p_policy_version_id: string; p_effective_from?: string | null };
        Returns: undefined;
      };
      deactivate_recovery_windows_policy: {
        Args: { p_policy_version_id: string; p_last_effective_date: string };
        Returns: undefined;
      };
      recovery_scheduler_status: {
        Args: Record<string, never>;
        Returns: RecoverySchedulerStatus;
      };
      recovery_live_summary: {
        Args: { p_employee_id: string };
        Returns: RecoveryLiveSummary;
      };
      attendance_register_for_date: {
        Args: { p_company_id: string; p_date: string };
        Returns: AttendanceRegisterRow[];
      };
      // Service-role only (never granted to signed-in users): the background processor.
      recovery_process_due: {
        Args: { p_origin?: string; p_as_of?: string | null; p_limit?: number };
        Returns: { status: string; run_id?: string; examined?: number; failed?: number; as_of?: string };
      };
      adjust_recovery_credit_request: {
        Args: {
          p_request_id: string;
          p_corrected_work_date: string;
          p_corrected_hours: number;
          p_correction_reason?: string | null;
          p_checked_with?: string | null;
        };
        Returns: undefined;
      };
      decide_recovery_credit_request: {
        Args: {
          p_request_id: string;
          p_decision: ApprovalDecision;
          p_checked_with?: string | null;
          p_comments?: string | null;
        };
        Returns: undefined;
      };
      resolve_recovery_credit_project_lead: {
        Args: { p_request_id: string; p_project_lead_employee_id: string };
        Returns: string;
      };
      clock_in: {
        Args: {
          p_work_mode: AttendanceWorkMode;
          p_project_name?: string | null;
          p_project_lead_employee_id?: string | null;
          p_location?: {
            latitude?: number | null;
            longitude?: number | null;
            accuracy_meters?: number | null;
            permission_status: AttendanceLocationPermissionStatus;
          } | null;
        };
        Returns: string;
      };
      switch_work_segment: {
        Args: {
          p_work_mode: AttendanceWorkMode;
          p_project_name?: string | null;
          p_project_lead_employee_id?: string | null;
          p_closing_location?: {
            latitude?: number | null;
            longitude?: number | null;
            accuracy_meters?: number | null;
            permission_status: AttendanceLocationPermissionStatus;
          } | null;
          p_opening_location?: {
            latitude?: number | null;
            longitude?: number | null;
            accuracy_meters?: number | null;
            permission_status: AttendanceLocationPermissionStatus;
          } | null;
        };
        Returns: string;
      };
      clock_out: {
        Args: {
          p_location?: {
            latitude?: number | null;
            longitude?: number | null;
            accuracy_meters?: number | null;
            permission_status: AttendanceLocationPermissionStatus;
          } | null;
        };
        Returns: string;
      };
      hr_close_attendance_session: {
        Args: { p_session_id: string; p_corrected_clock_out_at: string; p_reason: string };
        Returns: undefined;
      };
      hr_get_leave_day_review: { Args: { p_request_id: string; p_local_date: string }; Returns: unknown };
      hr_decide_leave_day_review: { Args: { p_request_id: string; p_local_date: string; p_decision: string; p_reason: string; p_evidence_token?: string }; Returns: unknown };
      confirm_leave_advance: { Args: { p_request_id: string; p_days: number }; Returns: unknown };
      hr_confirm_leave_calendar: { Args: { p_country_code: string; p_year: number; p_note: string | null }; Returns: unknown };
      hr_decide_leave_advance: { Args: { p_request_id: string; p_decision: string; p_note: string }; Returns: unknown };
      /** Remaining corrections (Q11, Q12; 20270126000600): the second review of a leave request, decided by HR Admin (Finance for a closed period). */
      /** (Q12; 20270126000600) The decision is bound to p_basis_key, the key of the months and payroll facts the reviewer was shown. */
      leave_decide_request_review: { Args: { p_request_id: string; p_kind: string; p_decision: string; p_note: string; p_basis_key: string; p_reconciliation?: unknown }; Returns: unknown };
      leave_payroll_adjustment_withdraw: { Args: { p_id: string; p_reason: string }; Returns: unknown };
      /** (late leave payroll corrections; 20270126000600) Finance settles a leave pay finding; HR confirms the leave record; the work list of both. */
      leave_pay_finding_resolve: { Args: { p_finding_id: string; p_resolution: unknown }; Returns: unknown };
      leave_pay_finding_hr_confirm: { Args: { p_finding_id: string; p_decision: string; p_note?: string | null }; Returns: unknown };
      leave_pay_findings_to_act: { Args: Record<string, never>; Returns: unknown }; // a JSON array of findings
      leave_request_reviews_to_decide: { Args: Record<string, never>; Returns: unknown }; // a JSON array of reviews the caller may decide
      /** (Q15; 20270126000600) Names of the active HR Admins of the signed-in person's own company and country. Names only. */
      leave_my_hr_contacts: { Args: Record<string, never>; Returns: unknown }; // a JSON array of names
      hr_leave_advance_rechecks: { Args: Record<string, never>; Returns: unknown }; // a JSON array of requests
      leave_calendar_status: { Args: Record<string, never>; Returns: unknown }; // a JSON array, one entry per country and year
      hr_decide_recovery_limit_exception: { Args: { p_request_id: string; p_decision: string; p_note: string }; Returns: unknown };
      hr_extend_recovery_credit: { Args: { p_credit_id: string; p_new_expiry_date: string; p_reason: string; p_idempotency_key: string }; Returns: unknown };
      hr_hold_recovery_credit: { Args: { p_credit_id: string; p_reason: string }; Returns: unknown };
      hr_leave_requests_waiting_on_hr: { Args: Record<string, never>; Returns: unknown }; // a JSON array of requests
      hr_reassign_leave_approval: { Args: { p_approval_id: string; p_reviewer_employee_id: string; p_reason: string }; Returns: unknown };
      hr_release_recovery_credit_hold: { Args: { p_hold_id: string; p_resolution: string }; Returns: unknown };
      hr_release_recovery_credit_hold_for_credit: { Args: { p_credit_id: string; p_resolution: string }; Returns: unknown };
      manager_confirm_leave_day_work: { Args: { p_request_id: string; p_local_date: string; p_confirmed_days: number; p_note: string }; Returns: unknown };
      manager_leave_day_work_list: { Args: Record<string, never>; Returns: unknown }; // a JSON array of rows
      recovery_credit_lots: {
        Args: { p_employee_id?: string | null };
        Returns: { credit_id: string; earned_date: string; days_remaining: number; expiry_date: string | null; final_usable_date: string | null; state: string; source: string | null; hold_reason: string | null; extended_from: string | null; needs_review: boolean }[];
      };
      recovery_credit_summary: { Args: { p_employee_id?: string | null }; Returns: unknown };
      hr_recovery_credits_waiting: {
        Args: Record<string, never>;
        Returns: { employee_id: string; employee_name: string; company_id: string; on_hold_days: number; undated_days: number; oldest_hold_at: string | null; hold_reasons: string | null }[];
      };
      recovery_limit_for_request: { Args: { p_request_id: string }; Returns: unknown };
      recovery_limit_preview: { Args: { p_start_date: string; p_end_date: string; p_half_day_start?: boolean; p_half_day_end?: boolean; p_leave_type_code?: string }; Returns: unknown };
      hr_list_leave_work_overlaps: { Args: { p_company_id: string; p_from: string; p_to: string }; Returns: unknown };
      final_settlement_approve: { Args: { p_statement_id: string }; Returns: unknown };
      final_settlement_finance_check: { Args: { p_statement_id: string; p_note: string | null }; Returns: unknown };
      final_settlement_reopen: { Args: { p_statement_id: string; p_reason: string }; Returns: unknown };
      final_settlement_save: { Args: { p_employee_id: string; p_expected_fingerprint: string; p_note: string | null }; Returns: unknown };
      final_settlement_view: { Args: { p_employee_id: string }; Returns: unknown };
      exit_leave_view: { Args: { p_employee_id: string }; Returns: unknown };
      exit_leave_record: { Args: { p_employee_id: string; p_request_id: string; p_days_taken: number; p_reason: string; p_expected_last_day: string; p_expected_charged: number; p_expected_record: string | null; p_expected_state: string; p_restore_recovery?: number }; Returns: unknown };
      lc_cases: { Args: { p_employee_id?: string | null }; Returns: unknown };
      lc_return_queue: { Args: Record<string, never>; Returns: unknown };
      lc_pay_review_list: { Args: { p_company_id: string }; Returns: unknown };
      exit_leave_finance_check: { Args: { p_record_id: string; p_note: string | null }; Returns: unknown };
      my_annual_leave_hold: { Args: Record<string, never>; Returns: boolean };
      record_attendance_register: {
        Args: { p_work_date: string; p_rows: { employee_id: string; status: string; work_mode: string | null; hours_worked: number | null; reason?: string | null }[] };
        Returns: { attendance_employee_id: string; credited: boolean; reversed: boolean; needs_policy_review: boolean; unchanged: boolean }[];
      };
      settlement_method_validation_record: {
        Args: { p_company_id: string; p_country_code: string; p_component: string; p_applies: boolean; p_rule_version: string; p_regime: string; p_pay_basis: string; p_daily_rate_divisor: number | null; p_effective_from: string; p_worked_example_ref: string; p_local_reviewer_name: string; p_validated_on: string };
        Returns: unknown;
      };
      settlement_method_validation_withdraw: { Args: { p_id: string; p_reason: string }; Returns: unknown };
      hr_leave_balance_facts: { Args: { p_employee_id: string; p_confirmed_through?: string | null }; Returns: unknown };
      hr_confirm_leave_balances: {
        Args: { p_employee_id: string; p_confirmed_through: string; p_annual: LeaveBalanceConfirmAnnualInput | null; p_recovery: LeaveBalanceConfirmRecoveryInput | null; p_reason: string | null; p_evidence_token: string; p_idempotency_key: string };
        Returns: unknown;
      };
      lbc_issue_entitlement_basis: { Args: { p_actor: string | null; p_employee_id: string; p_confirmed_through: string; p_mode: string; p_entitlement_covered: number | null; p_grant_due: number; p_basis: unknown; p_missing_reason: string | null }; Returns: { basis_id: string; expires_at: string } };
      hr_classify_recovery_credit: { Args: { p_employee_id: string; p_credit_id: string; p_breakdown: unknown; p_reason: string; p_evidence_token: string; p_idempotency_key: string }; Returns: unknown };
      hr_preview_recovery_breakdown: { Args: { p_employee_id: string; p_confirmed_through: string; p_breakdown: unknown }; Returns: unknown };
      hr_replay_receipt: { Args: { p_employee_id: string; p_kind: string; p_idempotency_key: string; p_request: unknown }; Returns: unknown };
      hr_preview_recovery_classification: { Args: { p_employee_id: string; p_credit_id: string; p_breakdown: unknown }; Returns: unknown };
      hr_leave_balance_status: { Args: { p_company_id?: string | null }; Returns: LeaveBalanceStatusRow[] };
      hr_leave_automation_status: { Args: Record<string, never>; Returns: unknown };
      hr_leave_balance_change_reviews: { Args: { p_employee_id: string }; Returns: unknown };
      hr_prepare_leave_balance_change: { Args: { p_employee_id: string; p_confirmed_through: string; p_annual: unknown; p_recovery: unknown; p_reason: string; p_reference: string; p_evidence_token: string; p_idempotency_key: string }; Returns: unknown };
      hr_prepare_leave_adjustment: { Args: { p_employee_id: string; p_leave_type_code: string; p_amount_days: number; p_reason: string; p_reference: string; p_leave_request_id: string | null; p_idempotency_key: string }; Returns: unknown };
      hr_decide_leave_balance_change: { Args: { p_review_id: string; p_decision: string; p_note: string | null }; Returns: unknown };
      leave_change_send_to_manager: { Args: { p_change_id: string }; Returns: unknown };
      leave_changes_to_act_on: { Args: Record<string, never>; Returns: unknown };
      leave_request_change_state: { Args: { p_request_id: string }; Returns: unknown };
      leave_request_impact: { Args: { p_request_id: string }; Returns: unknown };
      leave_request_waiting_state: { Args: { p_request_id: string }; Returns: unknown };
      my_leave_change_states: { Args: Record<string, never>; Returns: unknown }; // a JSON array of states
      my_leave_executive_route: { Args: Record<string, never>; Returns: unknown };
      request_leave_change: { Args: { p_request_id: string; p_kind: string; p_reason?: string | null; p_new_start_date?: string | null; p_new_end_date?: string | null; p_new_half_day_start?: boolean | null; p_new_half_day_end?: boolean | null; p_unused_days?: number | null }; Returns: unknown };
      withdraw_leave_change: { Args: { p_change_id: string }; Returns: unknown };
      my_leave_waiting_states: { Args: Record<string, never>; Returns: unknown }; // a JSON array of states
      leave_request_preview: { Args: { p_leave_type_code: string; p_start_date: string; p_end_date: string; p_half_day_start: boolean; p_half_day_end: boolean }; Returns: unknown };
      automation_job_enabled: { Args: { p_job: string }; Returns: boolean | null };
      automation_record_run: { Args: { p_job: string; p_outcome: string; p_reason: string | null; p_counts: unknown }; Returns: string };
      leave_accrual_post_batch: { Args: { p_run_id: string; p_rows: unknown }; Returns: unknown };
      comp_expiry_post_batch: { Args: { p_run_id: string; p_rows: unknown }; Returns: unknown };
      terminate_employee: {
        Args: { p_employee_id: string; p_termination_date?: string };
        Returns: undefined;
      };
      forfeit_recovery_leave_on_termination: {
        Args: { p_employee_id: string };
        Returns: { forfeited_days: number }[];
      };
      post_poland_termination_leave_adjustment: {
        Args: { p_employee_id: string; p_amount_days: number; p_note?: string | null };
        Returns: { applied_days: number; excess_requiring_review: number; already_posted: boolean }[];
      };
      acknowledge_poland_termination_leave_excess: {
        Args: { p_employee_id: string };
        Returns: undefined;
      };
      confirm_poland_termination_leave_manually_reconciled: {
        Args: { p_employee_id: string; p_note?: string | null };
        Returns: undefined;
      };
      seed_phase2b_policy_drafts: {
        Args: Record<string, never>;
        Returns: { country_code: string; policy_type: string; version_no: number | null; action: string }[];
      };
      preflight_phase2b_v2_policy_status: {
        Args: Record<string, never>;
        Returns: {
          country_code: string;
          policy_type: string;
          version_no: number | null;
          status: string;
          effective_from: string | null;
          critical_values: Record<string, unknown> | null;
          runtime_can_resolve_unambiguously: boolean;
        }[];
      };
      preflight_country_schedule_config: {
        Args: Record<string, never>;
        Returns: {
          country_code: string;
          week_start_day: number;
          working_weekdays: number[] | null;
          effective_working_days: number[];
          requested_convention: string | null;
          conflicts_with_requested_convention: boolean | null;
        }[];
      };
      generate_checklist_items: {
        Args: { p_employee_id: string; p_template_id: string; p_anchor_date: string };
        Returns: Database["public"]["Tables"]["employee_checklist_items"]["Row"][];
      };
      generate_payroll_export_lines: {
        Args: { p_run_id: string };
        Returns: Database["public"]["Tables"]["payroll_export_lines"]["Row"][];
      };
      resolve_approver_for_company: {
        Args: { p_approver_type: string; p_company_id: string };
        Returns: string | null;
      };
      resolve_role_holders: {
        Args: { p_role: AppRole; p_company_id: string };
        Returns: string[];
      };
      get_career_summary_for_appraisal: {
        Args: { p_employee_id: string };
        Returns: { last_promotion_date: string | null; last_title_change_date: string | null; last_salary_change_date: string | null }[];
      };
      permanently_delete_employee: {
        Args: { p_employee_id: string };
        Returns: undefined;
      };
      cancel_leave_request: {
        Args: { p_request_id: string };
        Returns: undefined;
      };
      payroll_run_has_approval_step: {
        Args: { p_run_id: string; p_pending_only?: boolean };
        Returns: boolean;
      };
      submit_payroll_run: {
        Args: { p_run_id: string };
        Returns: string;
      };
      payroll_record_review_decision: {
        Args: { p_run_id: string; p_employee_id: string; p_decision: string; p_amount: number | null; p_reason: string };
        Returns: string;
      };
      payroll_reconciliation_export: {
        Args: { p_run_id: string };
        Returns: unknown;
      };
      /** One linked replacement draft for a REJECTED run (20270126000800). Answers { run_id, created }: the same draft on a retry, with created false. Finance of the run's company only. */
      /** Payroll roles (20270126000800, block B10). The person states the step, the decision and the version of the figures on screen. */
      payroll_decide_prepare: {
        Args: { p_run_id: string; p_stage: string; p_decision: string; p_reason: string | null; p_version: string };
        Returns: unknown;
      };
      /** Where a run stands and what the reader may do on it (parsed by lib/payroll/run-state.ts). */
      payroll_run_state: { Args: { p_run_id: string }; Returns: unknown };
      /** The runs waiting for the reader's role: Finance check, or the final approval shown to BOTH the CEO and the CTO. */
      payroll_runs_to_decide: { Args: Record<string, never>; Returns: unknown };
      /** Row 97: may the reader download the full reconciliation file of this company's runs (Finance of the company, or a founder). */
      payroll_reconciliation_download_allowed: { Args: { p_company_id: string }; Returns: boolean };
      /** Row 97: Finance asks for an exception to send an approved, unsent run with an open leave pay difference (parsed by lib/payroll/release-exception.ts). */
      payroll_release_exception_request: { Args: { p_run_id: string; p_reason: string }; Returns: unknown };
      /** Row 97: a founder approves or declines the exception, against the basis_key the screen showed. */
      payroll_release_exception_decide: { Args: { p_exception_id: string; p_decision: string; p_note: string | null; p_basis_key: string }; Returns: unknown };
      /** Row 97: what the run page shows about the exception (findings, approved figures, who acts next). */
      payroll_release_exception_view: { Args: { p_run_id: string }; Returns: unknown };
      /** Row 97: exception requests waiting on the reader (founders) or raised by the reader (Finance). */
      payroll_release_exception_list: { Args: Record<string, never>; Returns: unknown };
      payroll_replace_rejected_run: {
        Args: { p_run_id: string };
        Returns: { run_id: string; created: boolean };
      };
      payroll_run_changes_since_check: {
        Args: { p_run_id: string };
        Returns: { employee_id: string; employee_number: string | null; employee_name: string | null; change_kind: string; material: boolean; recorded_outcome: string | null; recorded_reasons: string[] | null; current_outcome: string | null; current_reasons: string[] | null }[];
      };
      claim_payroll_positions: {
        Args: { p_claim_ids: string[] };
        Returns: { claim_id: string; payroll_position: string; run_id: string | null; period_month: number | null; period_year: number | null; run_status: string | null; sent_at: string | null }[];
      };
      submit_reimbursement_claim: {
        Args: { p_claim_id: string };
        Returns: string;
      };
      cancel_reimbursement_claim: {
        Args: { p_claim_id: string };
        Returns: string;
      };
      submit_timesheet: {
        Args: { p_timesheet_id: string };
        Returns: string;
      };
      cancel_timesheet: {
        Args: { p_timesheet_id: string };
        Returns: string;
      };
      my_stale_approval_ids: {
        Args: Record<string, never>;
        Returns: string[];
      };
      record_attendance_and_recovery: {
        Args: {
          p_work_date: string;
          p_rows: { employee_id: string; status: string; work_mode: string | null; hours_worked: number | null }[];
        };
        Returns: { attendance_employee_id: string; credited: boolean; reversed: boolean; needs_policy_review: boolean }[];
      };
      delete_attendance_record: {
        Args: { p_record_id: string };
        Returns: undefined;
      };
      submit_leave_request_with_recovery_exception: {
        Args: { p_leave_type_code: string; p_start_date: string; p_end_date: string; p_half_day_start: boolean; p_half_day_end: boolean; p_total_days: number; p_reason: string | null; p_exception_reason: string };
        Returns: string;
      };
      submit_leave_request: {
        Args: {
          p_leave_type_code: string;
          p_start_date: string;
          p_end_date: string;
          p_half_day_start: boolean;
          p_half_day_end: boolean;
          p_total_days: number;
          p_reason: string | null;
          p_confirm_advance?: boolean;
        };
        Returns: string;
      };
      revoke_role_grant: {
        Args: { p_role_grant_id: string };
        Returns: undefined;
      };
      set_account_status: {
        Args: { p_user_id: string; p_new_status: AccountStatus; p_reason: string };
        Returns: undefined;
      };
      log_security_event: {
        Args: {
          p_action: string;
          p_target_user_id?: string | null;
          p_email?: string | null;
          p_metadata?: Record<string, unknown>;
        };
        Returns: undefined;
      };
    };
    Enums: {
      app_role: AppRole;
      account_status: AccountStatus;
      employment_status: EmploymentStatus;
      employment_type: EmploymentType;
      contract_type: ContractType;
      policy_type: PolicyType;
      policy_status: PolicyStatus;
      leave_ledger_entry_type: LeaveLedgerEntryType;
      comp_day_entry_type: CompDayEntryType;
      request_status: RequestStatus;
      approval_decision: ApprovalDecision;
      approvable_entity: ApprovableEntity;
      document_status: DocumentStatus;
      asset_status: AssetStatus;
      letter_status: LetterStatus;
      ai_draft_status: AiDraftStatus;
    };
    CompositeTypes: Record<string, never>;
  };
}
