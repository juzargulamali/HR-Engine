"use client";

import { useState } from "react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { fm2ExceptionText, fm2HealthLabel, fm2LanguageName, fm2StatusLabel } from "@/lib/fm2/model";
import type { Fm2Item } from "@/lib/fm2/types";
import { Fm2ActionDialog, type ActionMode, type FileChoice, type Person } from "./action-dialog";
import { permittedNextAction } from "./next-action";

const fmtDay = (d: string) => new Date(`${d}T00:00:00Z`).toLocaleDateString([], { dateStyle: "medium", timeZone: "UTC" });

/** One required file. Workflow status and observed file health are two separate lines (a received item can still have a changed or unreadable file). Buttons appear only for what the server listed as allowed. */
export function Fm2ItemRow({ item, people, files }: { item: Fm2Item; people?: Person[]; files?: FileChoice[] }) {
  const [mode, setMode] = useState<ActionMode | null>(null);
  const a = new Set(item.allowed);
  const open = item.status !== "received" && item.status !== "not_applicable";
  const buttons: { m: ActionMode; label: string; show: boolean }[] = [
    { m: "assign", label: "Owner and date", show: a.has("assign") || a.has("set_due") },
    { m: "attach", label: "Attach file", show: a.has("attach") },
    { m: "outcome", label: "Record outcome", show: a.has("mark_outcome") },
    { m: "exception", label: "Ask for exception", show: open && !item.exceptions.includes("exception_pending_review") && (a.has("attach") || a.has("mark_outcome")) },
    { m: "decide", label: "Decide exception", show: a.has("decide_exception") && item.exceptions.includes("exception_pending_review") },
  ];
  return (
    <li className="space-y-1.5 rounded-md border p-2.5 text-sm" data-testid={`fm2-item-${item.id}`}>
      <div className="flex flex-wrap items-center gap-2">
        <span className="min-w-0 break-words font-medium">{item.label}</span>
        {item.language ? <Badge variant="outline">{fm2LanguageName(item.language)}</Badge> : null}
        {item.retired ? <Badge variant="outline">Not in the current list</Badge> : null}
        <Badge variant={item.status === "received" ? "success" : item.status === "missing" ? "destructive" : "secondary"} data-testid="fm2-status">{fm2StatusLabel(item.status)}</Badge>
      </div>
      <dl className="grid gap-x-4 gap-y-0.5 text-xs sm:grid-cols-2">
        <div><dt className="inline text-muted-foreground">Responsible: </dt><dd className="inline" data-testid="fm2-owner">{item.ownerName ?? (item.ownerId ? "Someone" : "Nobody yet")}</dd></div>
        <div><dt className="inline text-muted-foreground">Due: </dt><dd className="inline" data-testid="fm2-due">{item.due ? fmtDay(item.due) : "No date"}</dd></div>
        <div><dt className="inline text-muted-foreground">Stage: </dt><dd className="inline">{item.stage.replace(/_/g, " ")}</dd></div>
        <div><dt className="inline text-muted-foreground">File check: </dt><dd className="inline" data-testid="fm2-health">{fm2HealthLabel(item.health)}</dd></div>
      </dl>
      {item.folder && item.scope === "project" ? <p className="text-xs" data-testid="fm2-folder">{item.folder.state === "ready" ? <a className="underline" href="#fm1-job-folder">Job folder</a> : <span className="text-muted-foreground">Job folder: {item.folder.state === "moving" ? "being moved" : "needs a manager's review"}</span>}</p> : null}
      {item.reason ? <p className="text-xs text-muted-foreground break-words">Reason: {item.reason}</p> : null}
      {item.exceptions.length ? <ul className="flex flex-wrap gap-1" aria-label="Needs attention" data-testid="fm2-exceptions">{item.exceptions.map((c) => <li key={c}><Badge variant="warning">{fm2ExceptionText(c)}</Badge></li>)}</ul> : null}
      {open || item.exceptions.length ? <p className="text-xs" data-testid="fm2-next"><span className="text-muted-foreground">Next: </span>{item.nextAction ?? permittedNextAction(item)}</p> : null}
      <div className="flex flex-wrap gap-2">{buttons.filter((b) => b.show).map((b) => <Button key={b.m} type="button" size="sm" variant="outline" onClick={() => setMode(b.m)}>{b.label}</Button>)}</div>
      {mode ? <Fm2ActionDialog mode={mode} item={item} people={people} files={files} onClose={() => setMode(null)} /> : null}
    </li>
  );
}
