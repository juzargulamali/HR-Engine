import Link from "next/link";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { LoadError } from "@/components/workspace/states";
import { leaveTypeLabel } from "@/lib/leave/type-label";
import { dateText } from "@/lib/projects/format";
import { localDateTime } from "@/lib/roundA/comparison";
import { money } from "@/lib/expenses/data";
import { directIsMine, type DirectClaim, type Load, type OwnFinishItem, type Simplification } from "@/lib/approvals/simplification";
import { DirectSteps } from "./direct-steps";
import { FounderCoverForm, OverdueLeaveDecision, OwnFinishApply, OwnFinishDecision } from "./simplification-controls";

const Failed = ({ title }: { title: string }) => (
  <Card><CardHeader><CardTitle>{title}</CardTitle></CardHeader><CardContent><LoadError what={title.toLowerCase()} retryHref="/approvals" note="This does not mean there is nothing waiting." /></CardContent></Card>
);
const dates = (from: string, to: string) => (from === to ? dateText(from) : `${dateText(from)} – ${dateText(to)}`);
const row = "space-y-2 rounded-md border p-3 text-sm [overflow-wrap:anywhere]";

function OwnFinishRow({ i }: { i: OwnFinishItem }) {
  return (
    <li data-actionable={i.can_decide || i.can_finish || undefined} className={row}>
      <p><strong>{i.employee_name}</strong> · started {localDateTime(i.clock_in, i.time_zone)} · proposes finishing {localDateTime(i.clock_out, i.time_zone)}</p>
      <p className="text-muted-foreground">{i.reason}</p>
      {i.status === "approved_held" ? <p className="text-warning">Approved, not applied yet. {i.hold_reason}</p> : null}
      {i.can_decide ? <OwnFinishDecision id={i.id} revision={i.revision} /> : null}
      {i.can_finish ? <OwnFinishApply id={i.id} revision={i.revision} /> : null}
    </li>
  );
}

function ClaimRow({ c, today }: { c: DirectClaim; today: string }) {
  return (
    <li data-actionable className={row}>
      <p><strong>{c.claimant_name}</strong> · {money(c.currency, c.amount)} · {c.category} · {dateText(c.expense_date)}</p>
      {c.purpose ? <p className="text-muted-foreground">{c.purpose}</p> : null}
      <p><Link href={`/reimbursements/${c.claim_id}`} className="underline underline-offset-2">View details</Link> · {c.receipts} receipt{c.receipts === 1 ? "" : "s"}</p>
      <DirectSteps c={c} today={today} />
    </li>
  );
}

/** Tasks for this person from database updates 128 to 131. Only what they can do now is drawn here. */
export function SimplificationSections({ load, today }: { load: Simplification; today: string }) {
  const own = load.ownFinish.state === "ok" ? load.ownFinish.data.items.filter((i) => i.can_decide || i.can_finish) : [];
  const due = load.leaveSteps.state === "ok" ? load.leaveSteps.data.filter((r) => r.can_decide) : [];
  const claims = load.direct.state === "ok" ? load.direct.data.filter(directIsMine) : [];
  const cover = load.founderCover.state === "ok" ? load.founderCover.data.filter((c) => c.can_move) : [];
  const held = load.founderCover.state === "ok" ? load.founderCover.data.filter((c) => !c.can_move) : [];
  const payments = load.settlementPayments.state === "ok" ? load.settlementPayments.data : [];
  return (
    <>
      {load.ownFinish.state === "failed" ? <Failed title="Finish times to check" /> : own.length > 0 ? (
        <Card id="own-finish" data-testid="own-finish"><CardHeader><CardTitle>Finish times to check</CardTitle></CardHeader>
          <CardContent><ul className="space-y-4">{own.map((i) => <OwnFinishRow key={i.id} i={i} />)}</ul></CardContent></Card>
      ) : null}
      {load.leaveSteps.state === "failed" ? <Failed title="Delayed leave" /> : due.length > 0 ? (
        <Card id="delayed-leave" data-testid="delayed-leave"><CardHeader><CardTitle>Delayed leave you can decide</CardTitle></CardHeader>
          <CardContent><ul className="space-y-4">{due.map((r) => (
            <li key={r.approval_id} data-actionable className={row}>
              <p><strong>{r.employee_name}</strong> · {leaveTypeLabel(r.leave_type_code)} · {dates(r.start_date, r.end_date)} · {Number(r.total_days)} day{Number(r.total_days) === 1 ? "" : "s"}</p>
              <p className="text-muted-foreground">With {r.manager_name ?? "the manager"}{r.working_days != null ? ` for ${r.working_days} working days` : ""}{r.urgent ? " · urgent" : ""}. Your decision or theirs settles it; the first one counts.</p>
              <OverdueLeaveDecision approvalId={r.approval_id} />
            </li>
          ))}</ul></CardContent></Card>
      ) : null}
      {load.founderCover.state === "failed" ? <Failed title="Leave that can move" /> : cover.length > 0 ? (
        <Card id="founder-cover" data-testid="founder-cover"><CardHeader><CardTitle>Move to the other CEO or CTO</CardTitle></CardHeader>
          <CardContent><ul className="space-y-4">{cover.map((c) => (
            <li key={c.approval_id} data-actionable className={row}>
              <p><strong>{c.employee_name}</strong> · {leaveTypeLabel(c.leave_type_code)} · {dates(c.start_date, c.end_date)} · with {c.with_name ?? "the manager"}</p>
              <details><summary className="min-h-11 cursor-pointer sm:min-h-0">Move the decision</summary><div className="pt-2"><FounderCoverForm approvalId={c.approval_id} founders={c.founders!} /></div></details>
            </li>
          ))}</ul></CardContent></Card>
      ) : null}
      {held.length > 0 ? (
        <Card data-testid="leave-held"><CardHeader><CardTitle>Leave waiting for someone who can move it</CardTitle></CardHeader>
          <CardContent><ul className="space-y-4">{held.map((c) => (
            <li key={c.approval_id} className={row}>
              <p><strong>{c.mine ? "Your leave" : c.employee_name}</strong> · {leaveTypeLabel(c.leave_type_code)} · {dates(c.start_date, c.end_date)} · still with {c.with_name ?? "the manager"}</p>
              <p>{c.mine ? "You cannot move or decide your own leave." : "You cannot move it to yourself."} {c.with_name ?? "The manager"} can still decide it from anywhere. If they cannot, a System Administrator gives HR Admin for a short time to someone else in People &amp; Access; that person moves it to the other CEO or CTO. Remove the access afterwards.</p>
            </li>
          ))}</ul></CardContent></Card>
      ) : null}
      {load.settlementPayments.state === "failed" ? <Failed title="Reimbursement payments to confirm" /> : payments.length > 0 ? (
        <Card id="settlement-payments" data-testid="settlement-payments"><CardHeader><CardTitle>Reimbursement payments to confirm</CardTitle></CardHeader>
          <CardContent><ul className="space-y-4">{payments.map((t) => (
            <li key={t.employee_id} data-actionable className={row}>
              <p><Link className="text-primary hover:underline" href={`/employees/${t.employee_id}?tab=compensation#settlement-payment`}>Reimbursement payment to confirm: {t.employee_name}</Link></p>
              <p className="text-muted-foreground">{t.claims} reimbursement{t.claims === 1 ? "" : "s"} of a reopened final settlement. Finance needs to confirm payment.</p>
            </li>
          ))}</ul></CardContent></Card>
      ) : null}
      {load.direct.state === "failed" ? <Failed title="Expense approvals and payments" /> : claims.length > 0 ? (
        <Card id="direct-expenses" data-testid="direct-expenses"><CardHeader><CardTitle>Expense approvals and payments</CardTitle></CardHeader>
          <CardContent><ul className="space-y-4">{claims.map((c) => <ClaimRow key={c.claim_id} c={c} today={today} />)}</ul></CardContent></Card>
      ) : null}
    </>
  );
}

/** Who acts on a payment now, from the same facts the payment card uses. */
function paymentStep(c: DirectClaim): { who: string; next: string; done: string; then: string | null } {
  const finance = c.finance_names ?? "Nobody yet: a System Administrator gives another person Finance access";
  if (c.reversal) {
    const confirmed = c.reversal.status === "confirmed";
    return { who: finance, done: confirmed ? "Bank reversal confirmed" : "Bank reversal reported", next: confirmed ? "Choose how it is paid again" : c.reversal.status === "held_for_review" ? "Review the held reversal against the bank" : "Check the bank reversal",
      then: confirmed ? "It is paid once, by that route" : "Nothing is paid again until this is settled" };
  }
  if (c.held && c.reconcile_reason) return { who: finance, done: c.held === "proof_recorded" ? "Payment evidence recorded" : "Held for direct payment", next: "Check the bank and record what happened", then: "Paid once, or returned to payroll" };
  if (c.held === "proof_recorded") return { who: c.approver_name ?? "The approving manager", done: "Cleared and payment proof recorded", next: "Confirm the payment", then: "The claim is closed as paid" };
  if (c.held) return { who: c.claimant_name, done: "Cleared and held for direct payment", next: "Record the payment proof", then: "The approving manager confirms" };
  return { who: "Payroll", done: "Cleared", next: "Include it in a payroll run", then: null };
}

export type WaitingRow = { key: string; what: string; who: string; next: string; since: string | null; done?: string | null; then?: string | null; href?: string };

/** Oversight: what this person is allowed to see that is with someone else, naming who acts now and what happens next. */
export function waitingOnOthers(l: Simplification): WaitingRow[] {
  const data = <T,>(x: Load<T[]>) => (x.state === "ok" ? x.data : []);
  const movable = new Set(data(l.founderCover).filter((c) => c.can_move).map((c) => c.approval_id));
  const own = l.ownFinish.state === "ok" ? l.ownFinish.data.items : [];
  return [
    ...own.filter((i) => !i.mine && !i.can_decide && !i.can_finish && (i.status === "waiting_approval" || i.status === "approved_held"))
      .map((i) => ({ key: `own-finish:${i.id}`, what: `Finish time: ${i.employee_name}`, who: i.approvers ?? i.decided_by_name ?? "Nobody yet: HR names a reporting manager", next: i.status === "approved_held" ? (i.hold_reason ?? "Applying the change") : "Approve or return the proposed time", since: i.sent_at,
        done: i.status === "approved_held" ? `Approved by ${i.decided_by_name ?? "the reviewer"}` : "Finish time sent", then: i.status === "approved_held" ? null : "The hours are recalculated" })),
    ...data(l.leaveSteps).filter((r) => !r.can_decide && !movable.has(r.approval_id))
      .map((r) => ({ key: `leave:${r.approval_id}`, what: `Leave: ${r.employee_name}, ${dates(r.start_date, r.end_date)}`, who: r.manager_name ?? "The named reviewer", next: r.calendar_missing ? "An HR Admin confirms the working calendar" : "Manager decides", since: r.step_since, done: "Request sent", then: r.ordinary ? "Nothing further: the manager's decision completes it" : "Its usual further checks" })),
    // a completed payment is history, not something waiting
    ...data(l.direct).filter((c) => !c.mine && !directIsMine(c) && !(c.paid && !c.reversal))
      .map((c) => ({ key: `expense:${c.claim_id}`, what: `Expense: ${c.claimant_name}, ${money(c.currency, c.amount)}`, since: null, ...paymentStep(c) })),
  ];
}

export function WaitingTable({ rows, age }: { rows: WaitingRow[]; age: (since: string | null) => string | null }) {
  return (
    <ul className="space-y-3" data-testid="waiting-on-others">
      {rows.map((r) => (
        <li key={r.key} className={row}>
          <p className="font-medium">{r.href ? <Link className="text-primary hover:underline" href={r.href}>{r.what}</Link> : r.what}</p>
          {r.done ? <p><span className="text-muted-foreground">Done: </span>{r.done}</p> : null}
          <p><span className="text-muted-foreground">With now: </span>{r.who}</p>
          <p><span className="text-muted-foreground">Action needed: </span>{r.next}{age(r.since) ? <span className="text-muted-foreground"> · {age(r.since)}</span> : null}</p>
          {r.then ? <p><span className="text-muted-foreground">After that: </span>{r.then}</p> : null}
        </li>
      ))}
    </ul>
  );
}
