import "server-only";
import { canReviewAiDrafts, hasRole, resolveCountryTimeZone, type RoleGrant } from "@enginious-hr/domain";
import { createClient } from "@/lib/supabase/server";
import { ALERT_TYPE_LABELS } from "@/lib/recovery/labels";
import { isNotInstalled } from "@/lib/projects/errors";
import { ruleFor } from "./document-types";
import { isCaseList, isReturnQueue, notInstalled } from "./lifecycle";
import {
  CONTRACT_LOOKAHEAD_DAYS, ackKey, aiSuggestionItems, employmentCaseItems, internshipItems, type InternQueueRow, attendanceItems, contractItems, documentItems, exitItems, leaveReviewItems, makeViewer, recoveryAlertItems, scheduledChangeItems, sortItems,
  type QueueItem, type QueueKind,
} from "./queue";

/** Which part of the queue could not be read (named, never shown as "nothing needs attention"). */
export type QueueSource = "employees" | "contracts" | "documents" | "identity documents" | "attendance exceptions" | "recovery alerts" | "AI suggestions" | "acknowledgements" | "ends of employment" | "scheduled changes" | "leave requests" | "employment cases" | "internships";

export interface QueueData { items: QueueItem[]; failed: QueueSource[]; companies: { id: string; name: string }[]; today: string }

const addDays = (date: string, n: number) => new Date(Date.parse(`${date}T00:00:00Z`) + n * 86_400_000).toISOString().slice(0, 10);
/** How far back an attendance exception is looked for: the same two months the profile lists. */
const ATTENDANCE_LOOKBACK_DAYS = 60;

/** Every live working-time alert, a page at a time: none is silently left off the list. Past the bound the read is reported as failed. */
async function allLiveAlerts<T>(query: () => { range(from: number, to: number): PromiseLike<{ data: T[] | null; error: { message: string } | null }> }) {
  const rows: T[] = [];
  for (let page = 0; page < 10; page += 1) {
    const { data, error } = await query().range(page * 500, page * 500 + 499);
    if (error) return { data: null, error };
    rows.push(...(data ?? []));
    if ((data ?? []).length < 500) return { data: rows, error: null };
  }
  return { data: rows, error: { message: "more working-time alerts than can be listed" } };
}

/**
 * Reads every source of the HR queue through row-level security (no company filter is added here: RLS decides what each viewer sees, exactly as the Alerts page always did) and
 * turns it into queue items with the shared builders. `employeeId` narrows every source to one person (the profile); `companyId` narrows to one company (the Alerts filter, applied
 * after the read so the counts for other companies are still available). Each source fails on its own: the others still show, and the failed one is named.
 */
export async function loadHrQueue(opts: { grants: readonly RoleGrant[]; today: string; employeeId?: string; viewerEmployeeId?: string | null }): Promise<QueueData> {
  const supabase = await createClient();
  const { today, employeeId } = opts;
  const horizon = addDays(today, CONTRACT_LOOKAHEAD_DAYS);
  const lookback = addDays(today, -ATTENDANCE_LOOKBACK_DAYS);
  const failed: QueueSource[] = [];
  const scope = <T extends { eq: (c: string, v: string) => T }>(q: T, column = "employee_id"): T => (employeeId ? q.eq(column, employeeId) : q);

  const employeesQuery = supabase.from("employees").select("id, first_name, last_name, company_id, country_code, employment_type").is("deleted_at", null);
  const [employeesRes, companiesRes, contractsRes, docsRes, identityRes, conflictsRes, windowsRes, alertsRes, acksRes, draftsRes, exitsRes, changesRes, leaveRes] = await Promise.all([
    employeeId ? employeesQuery.eq("id", employeeId) : employeesQuery,
    supabase.from("companies").select("id, legal_name"),
    scope(supabase.from("employment_contracts").select("id, employee_id, contract_type, end_date, probation_end_date").eq("is_current", true).or(`end_date.lte.${horizon},probation_end_date.lte.${horizon}`)),
    // EVERY non-removed version, with or without an expiry date: the current version of each type is picked in code by the profile's own rule (the newest), and only then is its expiry judged.
    scope(supabase.from("employee_documents").select("id, employee_id, document_type, expiry_date, created_at").is("deleted_at", null)),
    // Identity documents are read WITHOUT the number: a queue summary never carries it. RLS still withholds this table from CEO and CTO.
    scope(supabase.from("identity_documents").select("id, employee_id, document_type, expiry_date, created_at")),
    scope(supabase.from("attendance_records").select("id, employee_id, work_date").not("presence_conflict", "is", null).gte("work_date", lookback)),
    scope(supabase.from("recovery_windows").select("id, employee_id, starting_local_date").eq("hr_verification_required", true).is("hr_verified_at", null).gte("starting_local_date", lookback)),
    allLiveAlerts(() => scope(supabase.from("recovery_alerts").select("id, company_id, employee_id, alert_type, triggered_at, status, acknowledged_at, acknowledgement_note").in("status", ["open", "acknowledged"]).order("triggered_at", { ascending: false }).order("id"))),
    scope(supabase.from("hr_queue_acknowledgements").select("kind, source_id, source_date, acknowledged_at, note")),
    employeeId || !canReviewAiDrafts(opts.grants) ? Promise.resolve({ data: [] as never[], error: null }) : supabase.from("ai_drafts").select("id, entity_type, proposed_action, created_by_agent, created_at").eq("status", "draft").order("created_at", { ascending: true }),
    // Open exits (scheduled, or in force with the access cutoff not yet applied). Whether one is overdue is judged in code from its dates. RLS shows them to HR Admin, CEO and CTO of the company.
    scope(supabase.from("employment_exits").select("id, employee_id, last_day, access_cutoff_at, status, access_applied_at, access_blocker, closed_by_rehire_at").in("status", ["scheduled", "effective"]).is("closed_by_rehire_at", null).or("status.eq.scheduled,access_applied_at.is.null")),
    // Scheduled job or pay changes that are not in force and not cancelled, dated today or earlier on the widest calendar (the employee's own day decides in code).
    scope(supabase.from("employee_career_events").select("id, employee_id, effective_date, conflict_reason").is("applied_at", null).is("dismissed_at", null).lte("effective_date", addDays(today, 1))),
    // Waiting leave requests (HR Batch 1 round 2, Q11 and Q12). Which of them HR should look at is judged in code; RLS decides whose requests the viewer reads at all.
    scope(supabase.from("leave_requests").select("id, employee_id, leave_type_code, start_date, end_date, half_day_start, half_day_end, created_at").in("status", ["submitted", "pending_approval"]).is("deleted_at", null).order("start_date", { ascending: true }).limit(500)),
  ]);
  // The probation end of the people who have a waiting request (their current contract). Read only when there is one; a viewer who may not read contracts gets no rows.
  const leaveEmployeeIds = [...new Set((leaveRes.data ?? []).map((r) => r.employee_id))];
  const probationRes = leaveEmployeeIds.length > 0
    ? await supabase.from("employment_contracts").select("employee_id, probation_end_date").eq("is_current", true).not("probation_end_date", "is", null).in("employee_id", leaveEmployeeIds)
    : { data: [] as { employee_id: string; probation_end_date: string | null }[], error: null };

  if (employeesRes.error || companiesRes.error) failed.push("employees");
  if (contractsRes.error) failed.push("contracts");
  if (docsRes.error) failed.push("documents");
  if (identityRes.error) failed.push("identity documents");
  if (conflictsRes.error || windowsRes.error) failed.push("attendance exceptions");
  if (alertsRes.error) failed.push("recovery alerts");
  if (acksRes.error) failed.push("acknowledgements");
  if (draftsRes.error) failed.push("AI suggestions");
  // A database without migration 20270126000500 has no exits to list: that is not a failed read. Anything else is.
  if (exitsRes.error && !isNotInstalled(exitsRes.error)) failed.push("ends of employment");
  if (changesRes.error) failed.push("scheduled changes");
  if (leaveRes.error || probationRes.error) failed.push("leave requests");

  // Cases and returns (database update 108). A read that is not installed adds nothing; any other failure is said.
  const [casesRes, returnsRes] = await Promise.all([supabase.rpc("lc_cases", { p_employee_id: employeeId ?? null }), supabase.rpc("lc_return_queue")]);
  if ((casesRes.error && !notInstalled(casesRes.error)) || (returnsRes.error && !notInstalled(returnsRes.error))) failed.push("employment cases");
  const cases = !casesRes.error && isCaseList(casesRes.data) ? casesRes.data : [];
  const returns = !returnsRes.error && isReturnQueue(returnsRes.data) ? returnsRes.data.to_verify.filter((r) => !employeeId || r.employee_id === employeeId) : [];

  // Internships (row 109): who sees which item is decided by the database. An intern's contract end is this item, not a second contract item.
  const internRes = await supabase.rpc("ic_queue" as never);
  if (internRes.error && !notInstalled(internRes.error)) failed.push("internships");
  const interns = new Set((employeesRes.data ?? []).filter((e) => e.employment_type === "intern").map((e) => e.id));
  const internRows = (!internRes.error && Array.isArray(internRes.data) ? internRes.data as unknown as InternQueueRow[] : []).filter((r) => !employeeId || r.employee_id === employeeId);

  const employees = new Map((employeesRes.data ?? []).map((e) => [e.id, { name: `${e.first_name} ${e.last_name}`, companyId: e.company_id }]));
  const countries = new Map((employeesRes.data ?? []).map((e) => [e.id, e.country_code]));
  const companies = new Map((companiesRes.data ?? []).map((c) => [c.id, c.legal_name]));
  const acks = new Map((acksRes.data ?? []).map((a) => [ackKey(a.kind as QueueKind, a.source_id, a.source_date), { at: a.acknowledged_at, note: a.note }]));
  const ctx = { today, viewer: makeViewer((companyId) => hasRole(opts.grants, "hr_admin", { companyId })), employees, companies, acks };

  const localDate = (iso: string, id: string) => new Intl.DateTimeFormat("en-CA", { timeZone: resolveCountryTimeZone(countries.get(id)), year: "numeric", month: "2-digit", day: "2-digit" }).format(new Date(iso));
  // "Today" for an exit or a scheduled change is the employee's OWN calendar day (the database decides the same way), not the viewer's.
  const now = new Date().toISOString();
  const todayFor = (id: string) => localDate(now, id);
  const probationByEmployee = new Map((probationRes.data ?? []).filter((r) => r.probation_end_date).map((r) => [r.employee_id, r.probation_end_date as string]));
  const docLabel = (store: "employee" | "identity") => (type: string) => ruleFor(store, type)?.label ?? (type.replace(/_/g, " ").replace(/^./, (ch) => ch.toUpperCase()));

  // The employee's ONE open session (a database rule), read once for every open alert in this load. An alert gets a Resolve link only when that session was
  // already open when the alert fired, so the link always names the session the alert is about, never a newer one.
  const alertEmployeeIds = [...new Set((alertsRes.data ?? []).filter((a) => a.status === "open").map((a) => a.employee_id))];
  const openSessionsRes = alertEmployeeIds.length > 0 ? await supabase.from("attendance_sessions").select("id, employee_id, clock_in_at").eq("status", "open").in("employee_id", alertEmployeeIds) : { data: [] as { id: string; employee_id: string; clock_in_at: string }[], error: null };
  const openByEmployee = new Map((openSessionsRes.data ?? []).map((s) => [s.employee_id, s]));
  const openSessionFor = (employee: string, triggeredAt: string) => {
    const s = openByEmployee.get(employee);
    return s && Date.parse(s.clock_in_at) <= Date.parse(triggeredAt) ? s.id : null;
  };

  const items = sortItems([
    ...contractItems((contractsRes.data ?? []).filter((r) => !interns.has(r.employee_id) || !!internRes.error), ctx),
    ...internshipItems(internRows, ctx),
    ...documentItems("employee_document", (docsRes.data ?? []), ctx, docLabel("employee")),
    ...documentItems("identity_document", (identityRes.data ?? []), ctx, docLabel("identity")),
    ...attendanceItems(conflictsRes.data ?? [], windowsRes.data ?? [], ctx),
    ...recoveryAlertItems((alertsRes.data ?? []) as never, ctx, (t) => ALERT_TYPE_LABELS[t as keyof typeof ALERT_TYPE_LABELS] ?? t, localDate, openSessionFor),
    ...aiSuggestionItems(draftsRes.data ?? [], ctx),
    ...exitItems(exitsRes.error ? [] : exitsRes.data ?? [], ctx, todayFor, now),
    ...scheduledChangeItems(changesRes.data ?? [], ctx, todayFor),
    ...leaveReviewItems(leaveRes.error || probationRes.error ? [] : leaveRes.data ?? [], ctx, localDate, (id) => ({ countryCode: countries.get(id) ?? null, probationEnd: probationByEmployee.get(id) ?? null }), opts.viewerEmployeeId ?? null),
    ...employmentCaseItems(cases, returns, ctx),
  ]);

  // The company filter offers only companies the viewer holds an alerts role for (the companies list itself is readable by every signed-in person, and must not leak other companies' names here).
  const offered = [...companies].filter(([id]) => (["hr_admin", "ceo", "cto"] as const).some((role) => hasRole(opts.grants, role, { companyId: id })));
  return { items, failed, companies: offered.map(([id, name]) => ({ id, name })).sort((a, b) => a.name.localeCompare(b.name)), today };
}
