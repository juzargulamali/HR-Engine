import type { createClient } from "@/lib/supabase/server";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { LoadError } from "@/components/workspace/states";
import { markExecutiveLeaveNoticesRead } from "@/lib/actions/leaveHr";
import { EXECUTIVE_LEAVE_NOTICE_TYPE, parseExecutiveLeaveNotices, type ExecutiveLeaveNotice } from "@/lib/leave/executiveNotices";

export type ExecutiveLeaveNoticesLoad = { state: "failed" } | { state: "ok"; rows: ExecutiveLeaveNotice[] };

/**
 * HR Batch 1 round 2 (Q13): the signed-in person's unread in-app notices that a CEO or CTO for all companies had their own ordinary leave
 * processed when they sent it. The database writes one for each HR Admin of that person's company and each other CEO or CTO for all
 * companies; the notifications table shows a person their own rows only. A failed read is said, never shown as "none".
 */
export async function loadExecutiveLeaveNotices(supabase: Awaited<ReturnType<typeof createClient>>, userId: string): Promise<ExecutiveLeaveNoticesLoad> {
  const { data, error } = await supabase.from("notifications").select("id, payload, created_at").eq("user_id", userId).eq("type", EXECUTIVE_LEAVE_NOTICE_TYPE).is("read_at", null).order("created_at", { ascending: true }).limit(50);
  if (error) { console.error("[approvals] executive leave notices read failed", error.message); return { state: "failed" }; }
  const rows = parseExecutiveLeaveNotices(data);
  return rows === null ? { state: "failed" } : { state: "ok", rows };
}

const days = (n: number) => `${n} day${n === 1 ? "" : "s"}`;

/** For information only: nothing here is decided. Drawn only when there is a notice to read, or when the read failed. */
export function ExecutiveLeaveNotices({ load }: { load: ExecutiveLeaveNoticesLoad }) {
  if (load.state === "failed") {
    return (
      <Card>
        <CardHeader><CardTitle>Executive leave processed without a reviewer</CardTitle></CardHeader>
        <CardContent><LoadError what="the notices about executive leave" retryHref="/approvals" /></CardContent>
      </Card>
    );
  }
  if (load.rows.length === 0) return null;
  return (
    <Card data-testid="executive-leave-notices">
      <CardHeader><CardTitle>Executive leave processed without a reviewer</CardTitle></CardHeader>
      <CardContent className="space-y-3">
        <p className="text-sm text-muted-foreground">For your information. A CEO or CTO for all companies has nobody above them, so their own ordinary leave is approved when they send it. It is still checked against their balance, deducted once and recorded in their name. There is nothing to decide here.</p>
        <ul className="space-y-2">
          {load.rows.map((n) => (
            <li key={n.id} className="text-sm">
              <strong>{n.employeeName}</strong>
              <span className="text-muted-foreground"> · <span className="capitalize">{n.leaveTypeCode.replace(/_/g, " ")}</span> · {n.startDate === n.endDate ? n.startDate : `${n.startDate} to ${n.endDate}`} · {days(n.totalDays)} · approved when sent</span>
            </li>
          ))}
        </ul>
        <form action={markExecutiveLeaveNoticesRead}>
          {load.rows.map((n) => <input key={n.id} type="hidden" name="noticeId" value={n.id} />)}
          <Button type="submit" size="sm" variant="outline">Mark as read</Button>
        </form>
      </CardContent>
    </Card>
  );
}
