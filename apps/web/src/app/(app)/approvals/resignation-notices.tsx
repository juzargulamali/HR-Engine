import type { createClient } from "@/lib/supabase/server";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { LoadError } from "@/components/workspace/states";
import { markResignationNoticesRead } from "@/lib/actions/lifecycleNotices";

export type ResignationNoticesLoad = { state: "failed" } | { state: "ok"; rows: { id: string; text: string }[] };

/** The signed-in person's unread resignation notices (database update 108 writes them for each all-companies CEO and CTO). Their own rows only. */
export async function loadResignationNotices(supabase: Awaited<ReturnType<typeof createClient>>, userId: string): Promise<ResignationNoticesLoad> {
  const { data, error } = await supabase.from("notifications").select("id, payload").eq("user_id", userId).eq("type", "resignation_notice").is("read_at", null).order("created_at", { ascending: true }).limit(50);
  if (error) { console.error("[approvals] resignation notices read failed", error.message); return { state: "failed" }; }
  return { state: "ok", rows: (data ?? []).map((n) => ({ id: n.id, text: String((n.payload as { text?: unknown } | null)?.text ?? "A resignation was recorded.") })) };
}

/** Information only: no case is linked and there is nothing to decide. Drawn only when there is a notice to read, or when the read failed. */
export function ResignationNotices({ load }: { load: ResignationNoticesLoad }) {
  if (load.state === "failed") {
    return (
      <Card>
        <CardHeader><CardTitle>Resignations recorded</CardTitle></CardHeader>
        <CardContent><LoadError what="the resignation notices" retryHref="/approvals" note="This does not mean there are none." /></CardContent>
      </Card>
    );
  }
  if (load.rows.length === 0) return null;
  return (
    <Card data-testid="resignation-notices">
      <CardHeader><CardTitle>Resignations recorded</CardTitle></CardHeader>
      <CardContent className="space-y-3">
        <p className="text-sm text-muted-foreground">For your information. The direct manager and HR handle each one; there is nothing to decide here.</p>
        <ul className="space-y-2">{load.rows.map((n) => <li key={n.id} className="text-sm [overflow-wrap:anywhere]">{n.text}</li>)}</ul>
        <form action={markResignationNoticesRead}>
          {load.rows.map((n) => <input key={n.id} type="hidden" name="noticeId" value={n.id} />)}
          <Button type="submit" size="sm" variant="outline">Mark as read</Button>
        </form>
      </CardContent>
    </Card>
  );
}
