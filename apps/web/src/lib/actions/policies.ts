"use server";

import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { z } from "zod";
import { canSeedPolicyDrafts, SEED_POLICY_DRAFTS_BLOCKED_REASON } from "@enginious-hr/domain";
import { getCurrentSession } from "@/lib/auth/session";
import { createClient } from "@/lib/supabase/server";
import type { ActionState } from "./companies";
import { plainMessage } from "@/lib/messages/plain";

const POLICY_TYPES = [
  "leave_rules",
  "overtime_rules",
  "notice_period",
  "probation_rules",
  "working_week",
  "end_of_service_benefit",
] as const;

const draftPolicySchema = z.object({
  countryCode: z.string().length(2),
  policyType: z.enum(POLICY_TYPES),
  versionNo: z.coerce.number().int().min(1),
  effectiveFrom: z.string().min(1),
  payloadJson: z.string().min(1),
});

/**
 * Every new row lands as a draft — RLS enforces that regardless of what
 * this sends (policy_versions_insert requires status = 'draft'), so there's
 * nothing to skip here even if this Server Action changed.
 */
export async function draftPolicy(_prevState: ActionState, formData: FormData): Promise<ActionState> {
  const parsed = draftPolicySchema.safeParse(Object.fromEntries(formData));
  if (!parsed.success) {
    return { error: parsed.error.issues[0]?.message ?? "Invalid input." };
  }

  let payload: Record<string, unknown>;
  try {
    payload = JSON.parse(parsed.data.payloadJson);
  } catch {
    return { error: "Payload must be valid JSON — e.g. {} or {\"default_days\": 30}." };
  }

  const supabase = await createClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();
  if (!user) return { error: "Not signed in." };

  const { data, error } = await supabase
    .from("policy_versions")
    .insert({
      country_code: parsed.data.countryCode,
      policy_type: parsed.data.policyType,
      version_no: parsed.data.versionNo,
      effective_from: parsed.data.effectiveFrom,
      payload,
      created_by: user.id,
    })
    .select("id")
    .single();

  if (error || !data) return { error: plainMessage(error?.message, "Could not draft the policy.") };

  revalidatePath("/policies");
  redirect(`/policies/${data.id}`);
}

/**
 * The activation itself is a plain UPDATE — every rule (two-person control,
 * CEO content-edit block, exclusion-constraint check) is enforced by
 * guard_policy_version_update and the exclusion constraint in Postgres, not
 * here. This Server Action's only job is to surface whatever Postgres says.
 */
export async function activatePolicy(policyVersionId: string): Promise<{ error: string | null }> {
  const supabase = await createClient();
  const { error } = await supabase.from("policy_versions").update({ status: "active" }).eq("id", policyVersionId);
  revalidatePath("/policies");
  revalidatePath(`/policies/${policyVersionId}`);
  return { error: error ? plainMessage(error.message) : null };
}

/** policy_versions_delete only allows this while status = 'draft' — an active version is real, in-effect policy and stays forever. */
export async function deletePolicyVersion(policyVersionId: string): Promise<{ error: string | null }> {
  const supabase = await createClient();
  const { error } = await supabase.from("policy_versions").delete().eq("id", policyVersionId);
  revalidatePath("/policies");
  return { error: error ? plainMessage(error.message) : null };
}

const addLeaveTypeSchema = z.object({
  policyVersionId: z.string().uuid(),
  leaveTypeCode: z.string().min(1),
  name: z.string().min(1),
  accrualMethod: z.enum(["monthly_accrual", "annual_grant", "per_service_year"]),
  accrualRatePerPeriod: z.coerce.number().optional(),
  maxBalanceDays: z.coerce.number().optional(),
  carryoverMaxDays: z.coerce.number().optional(),
  carryoverExpiryMonths: z.coerce.number().int().optional(),
  minServiceDaysToAccrue: z.coerce.number().int().optional(),
  approvalLevelsRequired: z.coerce.number().int().min(1).default(1),
});

export async function addPolicyLeaveType(_prevState: ActionState, formData: FormData): Promise<ActionState> {
  const raw = Object.fromEntries(formData);
  const parsed = addLeaveTypeSchema.safeParse({
    ...raw,
    accrualRatePerPeriod: raw.accrualRatePerPeriod || undefined,
    maxBalanceDays: raw.maxBalanceDays || undefined,
    carryoverMaxDays: raw.carryoverMaxDays || undefined,
    carryoverExpiryMonths: raw.carryoverExpiryMonths || undefined,
    minServiceDaysToAccrue: raw.minServiceDaysToAccrue || undefined,
  });
  if (!parsed.success) {
    return { error: parsed.error.issues[0]?.message ?? "Invalid input." };
  }
  const d = parsed.data;

  const supabase = await createClient();
  const { error } = await supabase.from("policy_leave_types").insert({
    policy_version_id: d.policyVersionId,
    leave_type_code: d.leaveTypeCode,
    name: d.name,
    accrual_method: d.accrualMethod,
    accrual_rate_per_period: d.accrualRatePerPeriod ?? null,
    max_balance_days: d.maxBalanceDays ?? null,
    carryover_max_days: d.carryoverMaxDays ?? null,
    carryover_expiry_months: d.carryoverExpiryMonths ?? null,
    min_service_days_to_accrue: d.minServiceDaysToAccrue ?? null,
    approval_levels_required: d.approvalLevelsRequired,
  });

  if (error) return { error: plainMessage(error.message) };

  revalidatePath(`/policies/${d.policyVersionId}`);
  return { error: null };
}

const addHolidaySchema = z.object({
  countryCode: z.string().length(2),
  holidayDate: z.string().min(1),
  name: z.string().min(1),
});

export async function addHoliday(_prevState: ActionState, formData: FormData): Promise<ActionState> {
  const parsed = addHolidaySchema.safeParse(Object.fromEntries(formData));
  if (!parsed.success) {
    return { error: parsed.error.issues[0]?.message ?? "Invalid input." };
  }

  const supabase = await createClient();
  const { error } = await supabase.from("public_holidays").insert({
    country_code: parsed.data.countryCode,
    holiday_date: parsed.data.holidayDate,
    name: parsed.data.name,
  });

  if (error) return { error: plainMessage(error.message) };

  revalidatePath("/holidays");
  return { error: null };
}

const confirmCalendarSchema = z.object({ countryCode: z.string().length(2), year: z.coerce.number().int().min(2000).max(2100) });

/**
 * HR Batch 1 round 2 (Q10, LEAVE-16): HR confirms that the public holiday calendar of one country and year is complete as it stands (hr_confirm_leave_calendar).
 * Until then, and again after any later change to that year's holidays or to the working week, leave that is counted around public holidays cannot be counted for
 * that year. The database decides who may confirm (the people who may enter the holidays) and refuses a year with nothing entered.
 */
export async function confirmHolidayCalendar(countryCode: string, year: number): Promise<{ error: string | null }> {
  const parsed = confirmCalendarSchema.safeParse({ countryCode, year });
  if (!parsed.success) return { error: "Choose the country and year to confirm. Nothing was saved." };
  const supabase = await createClient();
  const { error } = await supabase.rpc("hr_confirm_leave_calendar", { p_country_code: parsed.data.countryCode, p_year: parsed.data.year, p_note: null });
  revalidatePath("/holidays");
  if (!error) return { error: null };
  const m = error.message ?? "";
  if (/^Only an HR Admin who manages public holidays/i.test(m) || /^No public holiday is entered for \d{4} yet/i.test(m)) return { error: m };
  return { error: "The calendar could not be confirmed. Nothing was saved. Reload the page and try again." };
}

/**
 * Removes one public holiday and reports what really happened (LEAVE-17). A delete that row-level security filters out, or one for a holiday
 * that is already gone, removes nothing and returns no error from the database: it used to be reported as a success. The deleted row is asked
 * back, so "removed" is said only when a row was actually removed.
 */
export async function deleteHoliday(holidayId: string): Promise<{ error: string | null }> {
  const supabase = await createClient();
  const { data, error } = await supabase.from("public_holidays").delete().eq("id", holidayId).select("id");
  revalidatePath("/holidays");
  if (error) return { error: "The holiday could not be removed. Nothing was changed. Try again." };
  if (!data || data.length === 0) {
    return { error: "Nothing was removed. The holiday is no longer in the list, or you are not permitted to remove it. Refresh the page to see the current list." };
  }
  return { error: null };
}

export interface Phase2bDraftResult {
  countryCode: string;
  policyType: string;
  versionNo: number | null;
  action: string;
}

/**
 * Thin relay to seed_phase2b_policy_drafts() (see supabase/migrations/
 * 20261103000000_phase2b_v2_policy_drafts.sql) — the actor is auth.uid(),
 * resolved server-side from THIS signed-in session's own Supabase client,
 * never a token or id passed from the browser. Authorization (real
 * company-unscoped HR Admin, per country) and the "never touch v1, never
 * duplicate v2" idempotency are both enforced inside that SECURITY DEFINER
 * function itself — this action is not the security boundary, just the
 * one authenticated path to it (the function refuses outright if called
 * with no session, e.g. from the Supabase SQL Editor).
 */
export async function createPhase2bPolicyDrafts(): Promise<{ error: string | null; results: Phase2bDraftResult[] }> {
  // The same test as the Policies page's button and as the database function (it needs the HR Admin role for all of AE, SA and PL, unscoped by company).
  const session = await getCurrentSession();
  if (!session) return { error: "Not signed in.", results: [] };
  if (!canSeedPolicyDrafts(session.grants)) return { error: SEED_POLICY_DRAFTS_BLOCKED_REASON, results: [] };
  const supabase = await createClient();
  const { data, error } = await supabase.rpc("seed_phase2b_policy_drafts");
  revalidatePath("/policies");
  if (error) return { error: plainMessage(error.message), results: [] };
  const results = (data ?? []).map((r) => ({ countryCode: r.country_code, policyType: r.policy_type, versionNo: r.version_no, action: r.action }));
  return { error: null, results };
}
