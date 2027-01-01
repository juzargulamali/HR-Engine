import { LinkPending } from "@/components/workspace/link-pending";
import Link from "next/link";
import { Card, CardContent } from "@/components/ui/card";
import { EmptyState } from "@/components/ui/empty-state";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { LoadError } from "@/components/workspace/states";
import { momentDateText } from "@/lib/format/business-date";
import { ReviewNext } from "./review-next";
import { loadWorkOversight } from "@/lib/approvals/oversight-work";
import { loadPayChangeApprovals } from "../employees/[id]/pay-change-approvals";
import { loadDirectClaims, loadSimplification, simplificationFailed } from "@/lib/approvals/simplification";
import { money } from "@/lib/expenses/data";
import { WaitingTable, waitingOnOthers, type WaitingRow } from "./simplification-sections";
import { logServerError } from "@/lib/log";
import { loadMyWaitingRequests, waitingAgeText, type WaitingSource } from "@/lib/my-day/waiting";
import type { createClient } from "@/lib/supabase/server";

type Client = Awaited<ReturnType<typeof createClient>>;
export type ApprovalsTab = "me" | "waiting" | "mine" | "reviewed";

export const approvalsTab = (value: string | undefined): ApprovalsTab => (value === "waiting" || value === "mine" || value === "reviewed" ? value : "me");

/** Title, then the three views. Each view reads only what it shows. */
/** The one line under the title. With a list unread there is no total and no all-clear. */
export function approvalsSummary(mine: number, incomplete: boolean, others: number): string {
  if (incomplete) return "Some approvals could not load, so there may be more than shown.";
  if (mine > 0) return `${mine} ${mine === 1 ? "item needs" : "items need"} your action.`;
  return others > 0 ? "Nothing needs your action. What is below is for information or with someone else." : "Nothing needs your action.";
}

export function ApprovalsHead({ tab, summary, next }: { tab: ApprovalsTab; summary?: string; next?: boolean }) {
  const tabs: [ApprovalsTab, string, string][] = [["me", "For me", "/approvals"], ["waiting", "Waiting on others", "/approvals?tab=waiting"], ["mine", "My requests", "/approvals?tab=mine"], ["reviewed", "Reviewed", "/approvals?tab=reviewed"]];
  return (
    <div className="space-y-3">
      <div className="os-surface flex flex-wrap items-center justify-between gap-3 rounded-lg border p-4 sm:px-6 sm:py-5">
        <div className="min-w-0">
          <h1 className="text-2xl font-semibold">Approvals</h1>
          <p className="text-muted-foreground" data-testid="approvals-summary">
            {tab === "waiting" ? "Requests you oversee that are with someone else." : tab === "mine" ? "Leave, older claims and Recovery Leave you sent that are still waiting." : tab === "reviewed" ? "Decisions you made on named approval steps." : summary ?? "Requests waiting on your decision."}
          </p>
        </div>
        {next ? <ReviewNext /> : null}
      </div>
      <nav aria-label="View" className="os-switches max-w-full overflow-x-auto max-sm:flex-wrap">
        {tabs.map(([id, label, href]) => (
          <Link key={id} href={href} scroll={false} aria-current={tab === id ? "page" : undefined} data-active={tab === id ? "true" : undefined} className="os-switch relative">{label}<LinkPending /></Link>
        ))}
      </nav>
    </div>
  );
}

const SOURCES: Record<WaitingSource, { label: string; href: string }> = {
  leave: { label: "Leave requests", href: "/leave" },
  claims: { label: "Reimbursement claims", href: "/reimbursements" },
  recovery: { label: "Recovery Leave requests", href: "/leave" },
};

/** The person's own submitted requests that still wait, from the same reader My Day uses. */
export async function MyRequestsView({ supabase, employeeId }: { supabase: Client; employeeId: string | null }) {
  if (!employeeId) return <Card><CardContent><EmptyState dense title="No employee record is linked to this account." description="Requests you send are listed here once one is." /></CardContent></Card>;
  const [waiting, extra] = await Promise.all([loadMyWaitingRequests(supabase, employeeId), loadSimplification(supabase)]);
  const ownFinish = extra.ownFinish.state === "ok" ? extra.ownFinish.data.items.filter((i) => i.mine && (i.status === "waiting_approval" || i.status === "approved_held")) : [];
  const ownDirect = extra.direct.state === "ok" ? extra.direct.data.filter((c) => c.mine && (c.held || c.reversal)) : [];
  const keys = Object.keys(SOURCES) as WaitingSource[];
  const failed = keys.filter((k) => waiting[k].status === "error");
  const rows = keys.flatMap((k) => {
    const r = waiting[k];
    return r.status === "ok" && r.count > 0 ? [{ key: k, ...SOURCES[k], ...r }] : [];
  });
  const now = new Date();
  return (
    <>
      {failed.length > 0 ? <LoadError what={`some of your requests (${failed.map((k) => SOURCES[k].label.toLowerCase()).join(", ")})`} retryHref="/approvals?tab=mine" /> : null}
      <p className="text-sm text-muted-foreground">
        Expenses you sent are followed in <Link className="underline" href="/reimbursements">Expenses</Link>. Missing attendance reports and changes to your record appear under For me.
      </p>
      {extra.ownFinish.state === "failed" || extra.direct.state === "failed" ? <LoadError what="your finish time requests or expense payments" retryHref="/approvals?tab=mine" /> : null}
      {ownFinish.length + ownDirect.length > 0 ? (
        <Card><CardContent><ul className="space-y-2 text-sm">
          {ownFinish.map((i) => <li key={i.id}><Link className="font-semibold text-primary hover:underline" href="/attendance">Your finish time</Link>: {i.status === "approved_held" ? `approved, not applied yet. ${i.hold_reason ?? ""}` : `waiting for ${i.approvers || "someone who can check it"}`}</li>)}
          {ownDirect.map((c) => <li key={c.claim_id}><Link className="font-semibold text-primary hover:underline" href={`/reimbursements/${c.claim_id}`}>Expense paid directly</Link>: {c.reversal ? "the bank reversal is being settled" : c.unsure || c.reconcile_reason ? "held while Finance checks the transfer" : c.held === "proof_recorded" ? `waiting for ${c.approver_name ?? "the approver"} to confirm payment` : "held for your payment and proof"}</li>)}
        </ul></CardContent></Card>
      ) : null}
      {rows.length === 0 && failed.length === 0 && ownFinish.length + ownDirect.length === 0 ? <Card><CardContent><EmptyState dense title="Nothing you sent is waiting." description="Leave, claims and Recovery Leave you send appear here until decided." /></CardContent></Card> : null}
      {rows.length > 0 ? (
        <Card>
          <CardContent>
            <Table stack>
              <TableHeader><TableRow><TableHead>Request</TableHead><TableHead>Waiting for</TableHead><TableHead>Elapsed</TableHead><TableHead /></TableRow></TableHeader>
              <TableBody>
                {rows.map((r) => (
                  <TableRow key={r.key}>
                    <TableCell className="font-medium">{r.label} <span className="text-muted-foreground">({r.count})</span></TableCell>
                    <TableCell>{r.with ?? (r.withFailed ? "Could not load who decides" : "Reviewer not yet shown")}</TableCell>
                    <TableCell>{(waitingAgeText(r.oldest, now) ?? "—") + (r.count > 1 ? " (oldest)" : "")}</TableCell>
                    <TableCell><Link className="font-semibold text-primary hover:underline" href={r.href}>Open</Link></TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          </CardContent>
        </Card>
      ) : null}
    </>
  );
}

const ENTITY: Record<string, string> = { leave_request: "Leave request", reimbursement_claim: "Reimbursement claim", timesheet: "Timesheet", generated_letter: "Letter", recovery_credit: "Recovery Leave" };
const DECIDED: Record<string, string> = { approved: "Approved", rejected: "Rejected" };

/** The last approval steps this person decided, with the reason they wrote, unchanged. Payroll and expense decisions live on their own records. */
export async function ReviewedView({ supabase, userId, timeZone, payrollLink }: { supabase: Client; userId: string; timeZone: string; payrollLink?: boolean }) {
  const [{ data, error }, direct] = await Promise.all([
    supabase.from("approvals").select("id, entity_type, entity_id, decision, decided_at, comments").eq("approver_id", userId).neq("decision", "pending").order("decided_at", { ascending: false }).limit(50),
    loadDirectClaims(supabase),
  ]);
  const paid = direct.state === "ok" ? direct.data.filter((c) => c.paid && !c.reversal) : [];
  if (error) {
    logServerError({ route: "/approvals", operation: "load reviewed approvals" }, error);
    return <LoadError what="your past decisions" retryHref="/approvals?tab=reviewed" />;
  }
  return (
    <>
    {direct.state === "failed" ? <LoadError what="completed direct payments" retryHref="/approvals?tab=reviewed" /> : null}
    {paid.length > 0 ? (
      <Card data-testid="paid-directly"><CardContent><p className="pb-2 text-sm font-semibold">Paid directly</p><ul className="space-y-2 text-sm [overflow-wrap:anywhere]">
        {paid.map((c) => <li key={c.claim_id}><Link className="font-semibold text-primary hover:underline" href={`/reimbursements/${c.claim_id}`}>{c.claimant_name}, {money(c.currency, c.amount)}</Link>{c.reference ? `, reference ${c.reference}` : ""}</li>)}
      </ul></CardContent></Card>
    ) : null}
    <Card>
      <CardContent>
        {(data ?? []).length === 0 ? (
          <EmptyState dense title="No decisions recorded under your name yet." description="Leave, claim, timesheet, letter and Recovery Leave decisions appear here." />
        ) : (
          <Table stack>
            <TableHeader><TableRow><TableHead>Request</TableHead><TableHead>Decision</TableHead><TableHead>Decided</TableHead><TableHead>Your reason</TableHead><TableHead /></TableRow></TableHeader>
            <TableBody>
              {(data ?? []).map((a) => (
                <TableRow key={a.id}>
                  <TableCell className="font-medium">{ENTITY[a.entity_type] ?? "Request"}</TableCell>
                  <TableCell>{DECIDED[a.decision] ?? "Closed"}</TableCell>
                  <TableCell>{momentDateText(a.decided_at, timeZone)}</TableCell>
                  <TableCell className="max-w-xs whitespace-normal break-words text-muted-foreground">{a.comments || "—"}</TableCell>
                  <TableCell>{a.entity_type === "reimbursement_claim" ? <Link className="font-semibold text-primary hover:underline" href={`/reimbursements/${a.entity_id}`}>Open claim</Link> : null}</TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        )}
        <p className="mt-3 text-sm text-muted-foreground">
          The latest 50. Steps taken from a shared queue, such as HR&apos;s Recovery Leave queue, are not listed. Expense decisions are on each expense in{" "}
          <Link className="underline" href="/reimbursements">Expenses</Link>
          {payrollLink ? <>, payroll decisions on each run in <Link className="underline" href="/payroll">Payroll</Link></> : null}.
        </p>
      </CardContent>
    </Card>
    </>
  );
}

/** Oversight rows only: who acts now and what they must do. A list that cannot be read says so. */
export async function WaitingView({ supabase, grants }: { supabase: Client; grants: readonly { role: string }[] }) {
  const [simplification, oversight, payChanges, work] = await Promise.all([
    loadSimplification(supabase),
    (supabase as unknown as { rpc(n: string): PromiseLike<{ data: unknown; error: unknown }> }).rpc("approvals_oversight"),
    grants.some((g) => g.role === "hr_admin" || g.role === "finance" || g.role === "ceo" || g.role === "cto") ? loadPayChangeApprovals(supabase) : Promise.resolve(null),
    loadWorkOversight(supabase),
  ]);
  const now = new Date();
  const withOthers = (payChanges?.state === "ok" ? payChanges.approvals : []).filter((a) => a.status === "waiting" && a.my_part !== "approve");
  // Who holds each step now: the CEO or CTO while the authorisation is missing, otherwise the Finance check (row 130).
  const stepsRead = withOthers.length > 0
    ? await (supabase as unknown as { rpc(n: string, a: Record<string, unknown>): PromiseLike<{ data: unknown; error: { message: string; code?: string } | null }> }).rpc("pay_change_steps", { p_ids: withOthers.map((a) => a.id) })
    : { data: [], error: null };
  const steps = new Map((Array.isArray(stepsRead.data) ? (stepsRead.data as { id: string; needs_authority: boolean; authorised_by: string | null; founder_names: string | null; check_names: string | null }[]) : []).map((x) => [x.id, x]));
  const holder = (id: string) => { const x = steps.get(id); return x ? (x.needs_authority && !x.authorised_by ? x.founder_names : x.check_names) : null; };
  const rows: WaitingRow[] = [
    ...waitingOnOthers(simplification),
    ...(Array.isArray(oversight.data) ? (oversight.data as WaitingRow[]) : []),
    ...withOthers.map((a) => ({ key: `pay:${a.id}`, what: `Pay change: ${a.employee_name ?? "an employee"}`, who: holder(a.id) ?? (a.approvers.join(" or ") || "Nobody yet"), next: a.next_step, since: a.prepared_at })),
    ...work.rows,
  ];
  const failed = simplificationFailed(simplification) || payChanges?.state === "failed" || !!oversight.error || work.failed;
  return (
    <>
      {failed ? <LoadError what="part of what is with others" retryHref="/approvals?tab=waiting" note="This does not mean nothing is waiting." /> : null}
      {rows.length === 0 ? (failed ? null : <Card><CardContent><EmptyState dense title="Nothing you oversee is waiting on someone else." /></CardContent></Card>) : (
        <>
          <WaitingTable rows={rows} age={(since) => waitingAgeText(since, now) ?? null} />
          {work.limited ? <p className="text-sm text-muted-foreground">Only the longest waiting are shown for Sales, Projects and equipment. The rest are on their own screens.</p> : null}
        </>
      )}
    </>
  );
}
