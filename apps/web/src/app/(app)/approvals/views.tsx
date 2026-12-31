import Link from "next/link";
import { Card, CardContent } from "@/components/ui/card";
import { EmptyState } from "@/components/ui/empty-state";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { LoadError } from "@/components/workspace/states";
import { logServerError } from "@/lib/log";
import { dateText } from "@/lib/projects/format";
import { loadMyWaitingRequests, waitingAgeText, type WaitingSource } from "@/lib/my-day/waiting";
import type { createClient } from "@/lib/supabase/server";

type Client = Awaited<ReturnType<typeof createClient>>;
export type ApprovalsTab = "me" | "mine" | "reviewed";

export const approvalsTab = (value: string | undefined): ApprovalsTab => (value === "mine" || value === "reviewed" ? value : "me");

/** Title, then the three views. Each view reads only what it shows. */
export function ApprovalsHead({ tab, waiting, next }: { tab: ApprovalsTab; /** Requests listed for this person now; null where not counted. */ waiting?: number | null; next?: boolean }) {
  const tabs: [ApprovalsTab, string, string][] = [["me", "For me", "/approvals"], ["mine", "My requests", "/approvals?tab=mine"], ["reviewed", "Reviewed", "/approvals?tab=reviewed"]];
  return (
    <div className="space-y-3">
      <div className="os-surface flex flex-wrap items-center justify-between gap-3 rounded-lg border p-4 sm:px-6 sm:py-5">
        <div className="min-w-0">
          <h1 className="text-2xl font-semibold">Approvals</h1>
          <p className="text-muted-foreground" data-testid="approvals-summary">
            {tab === "mine" ? "What you sent that is still waiting." : tab === "reviewed" ? "Decisions recorded under your name." : waiting ? `${waiting} ${waiting === 1 ? "request" : "requests"} waiting for your decision.` : "Requests waiting on your decision."}
          </p>
        </div>
        {next ? <a href="#decisions" className="inline-flex min-h-10 items-center rounded-xl bg-primary px-4 text-sm font-semibold text-primary-foreground focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring">Review next</a> : null}
      </div>
      <nav aria-label="View" className="os-switches max-w-full overflow-x-auto">
        {tabs.map(([id, label, href]) => (
          <Link key={id} href={href} scroll={false} aria-current={tab === id ? "page" : undefined} data-active={tab === id ? "true" : undefined} className="os-switch">{label}</Link>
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
  const waiting = await loadMyWaitingRequests(supabase, employeeId);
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
      {rows.length === 0 && failed.length === 0 ? <Card><CardContent><EmptyState dense title="Nothing you sent is waiting." description="Leave, claims and Recovery Leave you send appear here until decided." /></CardContent></Card> : null}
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
export async function ReviewedView({ supabase, userId }: { supabase: Client; userId: string }) {
  const { data, error } = await supabase.from("approvals").select("id, entity_type, entity_id, decision, decided_at, comments").eq("approver_id", userId).neq("decision", "pending").order("decided_at", { ascending: false }).limit(50);
  if (error) {
    logServerError({ route: "/approvals", operation: "load reviewed approvals" }, error);
    return <LoadError what="your past decisions" retryHref="/approvals?tab=reviewed" />;
  }
  return (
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
                  <TableCell>{a.decided_at ? dateText(a.decided_at.slice(0, 10)) : "—"}</TableCell>
                  <TableCell className="max-w-xs whitespace-normal break-words text-muted-foreground">{a.comments || "—"}</TableCell>
                  <TableCell>{a.entity_type === "reimbursement_claim" ? <Link className="font-semibold text-primary hover:underline" href={`/reimbursements/${a.entity_id}`}>Open claim</Link> : null}</TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        )}
        <p className="mt-3 text-sm text-muted-foreground">Shows the latest 50. Payroll and expense decisions are on the record itself.</p>
      </CardContent>
    </Card>
  );
}
