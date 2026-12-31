import Link from "next/link";
import { momentDateText } from "@/lib/format/business-date";
import type { createClient } from "@/lib/supabase/server";
import { Badge } from "@/components/ui/badge";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { InfoHint } from "@/components/ui/info-hint";
import { LoadError } from "@/components/workspace/states";
import { PAY_CHANGE_STATUS_LABELS, parsePayChangeApprovals, payFigures, signedAmount, type PayChangeApproval } from "@/lib/hr/pay-change-approvals";
import { DecidePayChange, WithdrawPayChange } from "./pay-change-controls";

const longDate = (iso: string) => new Date(`${iso.slice(0, 10)}T12:00:00Z`).toLocaleDateString("en-GB", { day: "numeric", month: "short", year: "numeric", timeZone: "UTC" });
const MONTHS = ["January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December"];

export type PayChangeApprovalsLoad = { state: "absent" } | { state: "failed" } | { state: "ok"; approvals: PayChangeApproval[] };

/**
 * The read, made by the page. With an employee: that employee's pay changes and corrections, the open ones first (the Employment tab).
 * Without: every open one in the companies where the signed-in person holds HR Admin or Finance (Approvals). The database decides what
 * the person may see and never returns a change to their own pay. "absent" = not installed in this environment (nothing can be waiting);
 * "failed" = the read failed, which is said on the page and never shown as nothing waiting.
 */
export async function loadPayChangeApprovals(supabase: Awaited<ReturnType<typeof createClient>>, employeeId?: string): Promise<PayChangeApprovalsLoad> {
  const { data, error } = employeeId ? await supabase.rpc("list_pay_change_approvals", { p_employee_id: employeeId }) : await supabase.rpc("list_pay_change_approvals");
  if (error && (error.code === "42883" || error.code === "PGRST202")) return { state: "absent" };
  const approvals = error ? null : parsePayChangeApprovals(data);
  if (approvals === null) return { state: "failed" };
  return { state: "ok", approvals };
}

const part = (a: PayChangeApproval) =>
  a.status !== "waiting" ? null
    : a.my_part === "approve" ? (a.stale ? "Pay changed after this was prepared, so it cannot be approved as it stands. You can decline it." : "You can approve or decline this. You did not prepare it and it is not your own pay.")
      : a.my_part === "prepared" ? "You prepared this, so you cannot approve it. You can withdraw it."
        : "You can see this but cannot decide it.";

/** One pay change or correction: what is on record, what is proposed, the difference, the date, the reason, who is responsible and the next step. */
function PayChangeItem({ a, showEmployee, timeZone }: { a: PayChangeApproval; showEmployee: boolean; timeZone: string }) {
  const open = a.status === "waiting" || a.status === "approved";
  const nobody = a.status === "waiting" && !a.stale && a.approvers.length === 0;
  return (
    <li className="space-y-2 rounded-md border border-border p-3 text-sm" data-testid={`pay-change-${a.id}`} data-status={a.status} data-actionable={(showEmployee && a.status === "waiting" && a.my_part === "approve") || undefined}>
      <p className="flex flex-wrap items-center gap-1.5 font-medium">
        {showEmployee ? <span>{a.employee_name ?? "An employee"}{a.company_name ? <span className="font-normal text-muted-foreground"> · {a.company_name}</span> : null} ·</span> : null}
        <span>{a.kind === "correction" ? "Correction to a pay record" : a.new_job_title ? "Job title and pay change" : "Pay change"}</span>
        <Badge variant={a.status === "applied" ? "success" : open ? "warning" : "outline"}>{PAY_CHANGE_STATUS_LABELS[a.status] ?? a.status}</Badge>
        {nobody ? <Badge variant="destructive" data-testid={`pay-change-nobody-${a.id}`}>Nobody can approve yet</Badge> : null}
      </p>
      <dl className="grid grid-cols-[auto_1fr] gap-x-4 gap-y-1">
        <dt className="text-muted-foreground">On record now</dt>
        <dd>{payFigures(a.current_base_salary, a.current_allowances, a.currency)}{a.current_effective_from ? `, from ${longDate(a.current_effective_from)}` : ""}</dd>
        <dt className="text-muted-foreground">Proposed</dt>
        <dd>{payFigures(a.proposed_base_salary, a.proposed_allowances, a.currency)}{a.new_job_title ? `; job title: ${a.new_job_title}` : ""}</dd>
        <dt className="text-muted-foreground">Difference</dt>
        <dd>basic {signedAmount(a.basic_difference, a.currency)}; allowances {signedAmount(a.allowance_difference, a.currency)}</dd>
        <dt className="text-muted-foreground">{a.kind === "correction" ? "Record starts" : "Takes effect"}</dt>
        <dd>{longDate(a.proposed_effective_date)}</dd>
        <dt className="text-muted-foreground">Reason</dt>
        <dd>{a.reason}</dd>
        <dt className="text-muted-foreground">Prepared by</dt>
        <dd>{a.prepared_by_name ?? "An authorised person"} on {momentDateText(a.prepared_at, timeZone)}</dd>
        <dt className="text-muted-foreground">Next step</dt>
        <dd data-testid={`pay-change-next-${a.id}`}>{a.next_step}</dd>
      </dl>
      {open && a.approved_payroll_runs.length > 0 ? (
        <p className="rounded-md bg-muted/50 px-3 py-2" data-testid={`pay-change-payroll-${a.id}`}>
          Approved payroll already covers this period ({a.approved_payroll_runs.map((r) => `${MONTHS[r.period_month - 1] ?? r.period_month} ${r.period_year}`).join(", ")}). Approving this change does not alter an approved payroll run; review it with Finance or payroll.
        </p>
      ) : null}
      {part(a) ? <p className="text-muted-foreground">{part(a)}</p> : null}
      {showEmployee ? <p><Link href={`/employees/${a.employee_id}?tab=employment`} className="font-medium underline underline-offset-2">Open {a.employee_name ?? "the employee"}&apos;s record</Link></p> : null}
      {a.status === "waiting" && a.my_part === "approve" ? <DecidePayChange approvalId={a.id} employeeId={a.employee_id} stale={a.stale} /> : null}
      {a.status === "waiting" && a.my_part === "prepared" ? <WithdrawPayChange approvalId={a.id} employeeId={a.employee_id} /> : null}
    </li>
  );
}

/**
 * Salary and allowance changes that need, or had, a second authorised person: one person prepares the change, a different HR Admin or
 * Finance holder of the company approves it, and only then does the pay move. On an employee's Employment tab it lists that employee's
 * (open ones first, then the recent decided ones); on Approvals it lists every open one the person may see, with the employee named.
 * Drawn only when there is something to show, or when the read failed (which is said, never shown as nothing waiting).
 */
export function PayChangeApprovalsCard({ load, showEmployee, retryHref, timeZone = "Asia/Dubai" }: { load: PayChangeApprovalsLoad; showEmployee: boolean; retryHref: string; timeZone?: string }) {
  if (load.state === "absent") return null;
  const title = showEmployee ? "Pay changes waiting for a second person" : "Pay changes and their approval";
  if (load.state === "failed") {
    return (
      <Card>
        <CardHeader><CardTitle>{title}</CardTitle></CardHeader>
        <CardContent><LoadError what="the pay changes waiting for approval" retryHref={retryHref} note="This is a problem loading the list, not an empty list." /></CardContent>
      </Card>
    );
  }
  if (load.approvals.length === 0) return null;
  return (
    <Card id="pay-change-approvals" data-testid="pay-change-approvals">
      <CardHeader>
        <div className="flex items-center gap-1.5">
          <CardTitle>{title}</CardTitle>
          <InfoHint label={title}>
            <p>A salary or allowance change, and a correction to a pay record, is prepared by one authorised person and approved by another before anything changes.</p>
            <p className="mt-1.5">The second person is an HR Admin or Finance holder for the company: never the person who prepared it, and never the employee whose pay it is. A change that also moves the job title needs an HR Admin.</p>
            <p className="mt-1.5">New pay terms (a raise or a changed allowance) are first authorised by a CEO or CTO for all companies, and Finance makes the second check.</p>
            <p className="mt-1.5">If nobody else holds one of those roles for the company, a System Administrator can give the role to a named alternate in People &amp; Access, HR roles, and remove it afterwards.</p>
          </InfoHint>
        </div>
      </CardHeader>
      <CardContent>
        <ul className="space-y-4">{load.approvals.map((a) => <PayChangeItem key={a.id} a={a} showEmployee={showEmployee} timeZone={timeZone} />)}</ul>
      </CardContent>
    </Card>
  );
}
