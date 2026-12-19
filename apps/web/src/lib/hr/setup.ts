/**
 * Resumable employee setup: what is done and what remains after an employee record exists, derived from the records that already exist (contract versions,
 * compensation versions, identity and employee documents, opening-balance ledger rows, the linked login). Nothing is stored for it: opening the profile again,
 * on any device, reads the same answer. Pure functions: the loaders pass in counts, the screens render the result.
 *
 * A count of `null` means "the viewer cannot see these records" (row level security returned nothing or the read failed): the step is then hidden, never shown
 * as "to do", so a manager or the employee themself is not told that something is missing in a part they cannot see.
 */
import type { BalanceStatus } from "./leaveBalances";

export type SetupStepKey = "contract" | "compensation" | "documents" | "opening_balances" | "account";
export type SetupStatus = "done" | "todo" | "optional" | "not_applicable";

export interface SetupInput {
  employeeId: string;
  employmentStatus: "active" | "on_leave" | "suspended" | "terminated";
  removed: boolean;
  counts: {
    contracts: number | null;
    compensation: number | null;
    identityDocuments: number | null;
    employeeDocuments: number | null;
  };
  /**
   * The leave balance confirmation status of each kind (hr_leave_balance_facts / hr_leave_balance_status); null when the viewer cannot see it or the read failed
   * (the step is then hidden, never shown as "to do"). It never blocks creating or finishing an employee.
   */
  leaveBalances: { annual: BalanceStatus; recovery: BalanceStatus } | null;
  linkedUserId: string | null;
  /** Whether the viewer may invite accounts from onboarding: an HR Admin of the employee's company or a System Administrator. */
  viewerCanInvite: boolean;
  /** Whether the viewer can open People & Access for this person at all. */
  viewerCanOpenAccess: boolean;
}

export interface SetupStep {
  key: SetupStepKey;
  label: string;
  status: SetupStatus;
  /** One readable sentence: what is on record, or what is missing and what saving will do. */
  detail: string;
  /** The form or screen that completes the step, with the employee already chosen. Null when there is nothing to open (done, or not applicable). */
  href: string | null;
  actionLabel: string | null;
}

const tab = (id: string, t: string, step?: string) => `/employees/${id}?tab=${t}${step ? `&step=${step}` : ""}`;

/** The guided onboarding for one employee: the same employee, company and account through invitation, HR roles and module access. */
export const onboardingHref = (employeeId: string) => `/employees/${employeeId}/onboarding`;

export function peopleAccessHref(linkedUserId: string | null, employeeId: string, tabName: "account" | "roles" | "modules" | "job" = "account"): string {
  const person = linkedUserId ? `u:${linkedUserId}` : `e:${employeeId}`;
  return `/people-access?person=${encodeURIComponent(person)}&tab=${tabName}`;
}

export function computeSetup(i: SetupInput): SetupStep[] {
  const inactive = i.removed || i.employmentStatus === "terminated";
  const na = (key: SetupStepKey, label: string): SetupStep => ({ key, label, status: "not_applicable", detail: i.removed ? "Not applicable: this record was removed." : "Not applicable: this person has left.", href: null, actionLabel: null });
  const steps: SetupStep[] = [];

  if (i.counts.contracts !== null) {
    steps.push(inactive ? na("contract", "Contract") : i.counts.contracts > 0
      ? { key: "contract", label: "Contract", status: "done", detail: "A contract is on record.", href: null, actionLabel: null }
      : { key: "contract", label: "Contract", status: "todo", detail: "No contract yet. Saving adds contract version 1 for this employee.", href: tab(i.employeeId, "employment", "contract"), actionLabel: "Add contract" });
  }
  if (i.counts.compensation !== null) {
    steps.push(inactive ? na("compensation", "Compensation") : i.counts.compensation > 0
      ? { key: "compensation", label: "Compensation", status: "done", detail: "Salary is on record.", href: null, actionLabel: null }
      : { key: "compensation", label: "Compensation", status: "todo", detail: "No salary yet. Saving records the first salary, effective from the hire date unless you choose another date.", href: tab(i.employeeId, "employment", "pay"), actionLabel: "Add salary" });
  }
  if (i.counts.identityDocuments !== null || i.counts.employeeDocuments !== null) {
    const n = (i.counts.identityDocuments ?? 0) + (i.counts.employeeDocuments ?? 0);
    steps.push(inactive ? na("documents", "Documents") : n > 0
      ? { key: "documents", label: "Documents", status: "done", detail: n === 1 ? "1 document is on file." : `${n} documents are on file.`, href: null, actionLabel: null }
      : { key: "documents", label: "Documents", status: "todo", detail: "No document on file. Add the identity document first; the form asks for what its type needs.", href: tab(i.employeeId, "documents", "documents"), actionLabel: "Add document" });
  }
  if (i.leaveBalances !== null) {
    const { annual, recovery } = i.leaveBalances;
    const confirmHref = tab(i.employeeId, "leave", "opening-balances");
    const word = (st: BalanceStatus) => (st === "confirmed" ? "confirmed" : st === "needs_review" ? "needs review" : "not confirmed yet");
    const detail = `Annual Leave ${word(annual)}; Recovery Leave ${word(recovery)}.`;
    steps.push(inactive ? na("opening_balances", "Confirm leave balances") : annual === "confirmed" && recovery === "confirmed"
      ? { key: "opening_balances", label: "Confirm leave balances", status: "done", detail: "Annual and Recovery balances are confirmed. Open the form to correct a figure; the earlier confirmation is kept.", href: confirmHref, actionLabel: "Review or correct" }
      : annual === "needs_review" || recovery === "needs_review"
        ? { key: "opening_balances", label: "Confirm leave balances", status: "todo", detail: `${detail} Something needs HR attention before automatic accrual can be relied on.`, href: confirmHref, actionLabel: "Review balances" }
        : { key: "opening_balances", label: "Confirm leave balances", status: "todo", detail: `${detail} Enter the days the person has left (0 for a new starter). The employee is already set up and nothing is blocked: this stays on the list until it is confirmed.`, href: confirmHref, actionLabel: "Confirm leave balances" });
  }
  // The account step is visible to whoever may manage accounts or HR records; its count is not a record count, so it is always known.
  steps.push(inactive ? na("account", "Account invitation") : i.linkedUserId
    ? { key: "account", label: "Account invitation", status: "done", detail: "A login is linked, so this person sees their own profile, leave and approvals.", href: i.viewerCanOpenAccess ? onboardingHref(i.employeeId) : null, actionLabel: i.viewerCanOpenAccess ? "Open onboarding" : null }
    : i.viewerCanInvite
      ? { key: "account", label: "Account invitation", status: "todo", detail: "No login yet. Onboarding invites them and links the account to this employee in one flow.", href: onboardingHref(i.employeeId), actionLabel: "Open onboarding" }
      : { key: "account", label: "Account invitation", status: "todo", detail: "No login yet. Onboarding keeps the address and shows who can send the invitation (an HR Admin of the company or a System Administrator); once the account exists you link it there.", href: onboardingHref(i.employeeId), actionLabel: "Open onboarding" });
  return steps;
}

/** Steps that still need doing. `optional` is not counted: an optional step never makes a record look unfinished. */
export const remainingSteps = (steps: readonly SetupStep[]) => steps.filter((s) => s.status === "todo");

export function setupSummary(steps: readonly SetupStep[]): { remaining: number; total: number; text: string } {
  const counted = steps.filter((s) => s.status !== "not_applicable" && s.status !== "optional");
  const remaining = counted.filter((s) => s.status === "todo").length;
  const total = counted.length;
  if (total === 0) return { remaining: 0, total: 0, text: "" };
  return { remaining, total, text: remaining === 0 ? "Setup complete" : `${remaining} of ${total} setup steps to do` };
}

// ---------------------------------------------------------------------------------------------------------------------------------------------------
// Exceptions: the short, actionable flags the directory and the overview show for one employee. Only what the viewer can see is ever passed in.
// ---------------------------------------------------------------------------------------------------------------------------------------------------

export interface ExceptionInput {
  employeeId: string;
  employmentStatus: "active" | "on_leave" | "suspended" | "terminated";
  removed: boolean;
  jobTitle: string | null;
  managerId: string | null;
  /** The person is at the top of the organisation (CEO/CTO) or the viewer cannot tell; "No manager" is only said when it is known. */
  managerNotExpected: boolean;
  steps: readonly SetupStep[];
  expiredDocuments: number | null;
  expiringDocuments: number | null;
  scheduledChanges: number | null;
  /** Scheduled changes the daily job held back because pay moved on (a subset of `scheduledChanges`); null when not known. */
  heldChanges?: number | null;
}

export interface Exception { key: string; label: string; tone: "attention" | "info"; href: string }

export function computeExceptions(i: ExceptionInput): Exception[] {
  if (i.removed || i.employmentStatus === "terminated") return [];
  const out: Exception[] = [];
  const profile = `/employees/${i.employeeId}`;
  const s = setupSummary(i.steps);
  if (s.total > 0 && s.remaining > 0) {
    const left = remainingSteps(i.steps);
    const first = left[0];
    // Only the leave balances left: say so plainly (the link opens the balance form).
    const label = left.length === 1 && first?.key === "opening_balances" ? "Leave balances to confirm" : s.text;
    out.push({ key: "setup", label, tone: "attention", href: first?.href ?? profile });
  }
  if (!i.managerId && !i.managerNotExpected && i.employmentStatus === "active") out.push({ key: "manager", label: "No manager", tone: "attention", href: `${profile}?tab=overview&step=job` });
  if (!i.jobTitle) out.push({ key: "job", label: "No job title", tone: "attention", href: `${profile}?tab=overview&step=job` });
  if (i.expiredDocuments) out.push({ key: "expired", label: i.expiredDocuments === 1 ? "1 document expired" : `${i.expiredDocuments} documents expired`, tone: "attention", href: `${profile}?tab=documents` });
  else if (i.expiringDocuments) out.push({ key: "expiring", label: i.expiringDocuments === 1 ? "1 document expiring soon" : `${i.expiringDocuments} documents expiring soon`, tone: "info", href: `${profile}?tab=documents` });
  if (i.heldChanges) out.push({ key: "held", label: i.heldChanges === 1 ? "1 scheduled change held for review" : `${i.heldChanges} scheduled changes held for review`, tone: "attention", href: `${profile}?tab=employment` });
  // A held change is counted once, as held; the plain "scheduled" flag is for the ones simply waiting for their date.
  const waiting = (i.scheduledChanges ?? 0) - (i.heldChanges ?? 0);
  if (waiting > 0) out.push({ key: "scheduled", label: waiting === 1 ? "1 scheduled change" : `${waiting} scheduled changes`, tone: "info", href: `${profile}?tab=employment` });
  return out;
}
