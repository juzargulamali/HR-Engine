import { momentDateText, viewerTimeZone } from "@/lib/format/business-date";
import type { createClient } from "@/lib/supabase/server";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { LoadError } from "@/components/workspace/states";
import { markRecordNoticesRead } from "@/lib/actions/lifecycleNotices";
import { RECORD_NOTICE_TYPES } from "@/lib/roundA/notice-types";

export type RecordNoticesLoad = { state: "failed" } | { state: "ok"; rows: { id: string; text: string; on: string }[] };

/** The signed-in person's unread notices and reminders about record changes and waiting leave decisions (database updates 113 to 116). Their own rows only. */
export async function loadRecordNotices(supabase: Awaited<ReturnType<typeof createClient>>, userId: string, employeeId: string | null = null): Promise<RecordNoticesLoad> {
  const { data, error } = await supabase.from("notifications").select("id, payload, created_at").eq("user_id", userId).in("type", [...RECORD_NOTICE_TYPES]).is("read_at", null).order("created_at", { ascending: false }).limit(50);
  if (error) { console.error("[approvals] record notices read failed", error.message); return { state: "failed" }; }
  const timeZone = (data ?? []).length > 0 ? await viewerTimeZone(supabase, employeeId) : "UTC";
  return { state: "ok", rows: (data ?? []).map((n) => ({ id: n.id, on: n.created_at ? momentDateText(n.created_at, timeZone) : "", text: String((n.payload as { text?: unknown } | null)?.text ?? "Something about your records needs a look.") })) };
}

/** Reading or dismissing a notice is never an answer: the answer is given on the item itself. */
export function RecordNotices({ load }: { load: RecordNoticesLoad }) {
  if (load.state === "failed") {
    return (
      <Card>
        <CardHeader><CardTitle>Notices and reminders</CardTitle></CardHeader>
        <CardContent><LoadError what="your notices and reminders" retryHref="/approvals" note="This does not mean there are none." /></CardContent>
      </Card>
    );
  }
  if (load.rows.length === 0) return null;
  return (
    <Card data-testid="record-notices">
      <CardHeader><CardTitle>Notices and reminders</CardTitle></CardHeader>
      <CardContent className="space-y-3">
        <p className="text-sm text-muted-foreground">Only you see these. Marking them as read answers nothing.</p>
        <ul className="space-y-2">{load.rows.map((n) => <li key={n.id} className="text-sm [overflow-wrap:anywhere]">{n.on ? <span className="text-muted-foreground">{n.on} · </span> : null}{n.text}</li>)}</ul>
        <form action={markRecordNoticesRead}>
          {load.rows.map((n) => <input key={n.id} type="hidden" name="noticeId" value={n.id} />)}
          <Button type="submit" size="sm" variant="outline" className="min-h-11 sm:min-h-9">Mark as read</Button>
        </form>
      </CardContent>
    </Card>
  );
}
