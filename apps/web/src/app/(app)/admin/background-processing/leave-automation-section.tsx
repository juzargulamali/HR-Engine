import { createClient } from "@/lib/supabase/server";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { LoadError } from "@/components/workspace/states";
import { loadPanel } from "@/lib/leaveAutomation/server";
import type { DbClient } from "@/lib/leaveAutomation/db";
import type { PanelView } from "@/lib/leaveAutomation/types";
import { LeaveAutomationPanel } from "./leave-automation-panel";

/**
 * The Leave automation section. It reads only its own data (never the Recovery processor's status) and never throws into the page: a failure becomes its own "could not load"
 * message, so a processor error cannot hide the owner's Pause and a leave error cannot hide the processor card.
 */
export async function LeaveAutomationSection() {
  let view: PanelView;
  try {
    view = await loadPanel((await createClient()) as unknown as DbClient);
  } catch {
    view = { kind: "load_failed" };
  }
  return (
    <Card data-testid="leave-automation">
      <CardHeader><CardTitle>Leave automation</CardTitle></CardHeader>
      <CardContent>
        {view.kind === "load_failed" ? (
          <div data-testid="leave-automation-load-failed"><LoadError what="the leave automation controls" retryHref="/admin/background-processing" /></div>
        ) : view.kind === "not_operator" ? (
          <p className="text-sm text-muted-foreground" data-testid="leave-automation-not-owner">Only the system owner can switch leave automation on or off.</p>
        ) : (
          <LeaveAutomationPanel rows={view.rows} checks={view.checks} />
        )}
      </CardContent>
    </Card>
  );
}
