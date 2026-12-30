"use client";

import { useState } from "react";
import Link from "next/link";
import { reportAttendanceGap } from "@/lib/actions/roundA";
import { Button } from "@/components/ui/button";
import { Textarea } from "@/components/ui/textarea";
import { Label } from "@/components/ui/label";
import { useSafeForm } from "@/lib/roundA/useSafeForm";

const field = "min-h-11 w-full rounded-md border border-input bg-background px-3 text-sm";

/** Report attendance that was never recorded. Entries are kept after a refusal. `projects` is null when it could not be read. */
export function ReportGapForm({ projects }: { projects: { id: string; name: string }[] | null }) {
  const [state, submit, pending] = useSafeForm(reportAttendanceGap, "your report");
  const [v, setV] = useState({ workDate: "", from: "", to: "", workMode: "office", projectId: "", facts: "" });
  const bind = (name: keyof typeof v) => ({ name, id: `gap-${name}`, value: v[name], onChange: (e: { target: { value: string } }) => setV((s) => ({ ...s, [name]: e.target.value })) });
  return (
    <details className="rounded-lg border p-4">
      <summary className="min-h-11 cursor-pointer font-medium">Report missing attendance</summary>
      <form onSubmit={submit} className="space-y-2 pt-2">
        <p className="text-sm text-muted-foreground">Whoever led that work confirms it, then HR records it. Reporting it does not add attendance or leave by itself.</p>
        <Label htmlFor="gap-workDate">Date you started</Label>
        <input type="date" required className={field} {...bind("workDate")} />
        <Label htmlFor="gap-from">Start time</Label>
        <input type="time" required className={field} {...bind("from")} />
        <Label htmlFor="gap-to">Finish time (earlier than the start means the next day)</Label>
        <input type="time" required className={field} {...bind("to")} />
        <Label htmlFor="gap-workMode">Kind of work</Label>
        <select className={field} {...bind("workMode")}>
          <option value="office">Office</option>
          <option value="wfh">Working from home</option>
          <option value="site_work">Site work</option>
          <option value="client_meeting">Client meeting</option>
          <option value="business_travel">Business travel</option>
        </select>
        <Label htmlFor="gap-projectId">Project (needed for site work)</Label>
        {projects === null ? <p role="alert" className="text-sm text-destructive">Your projects could not load. Reload before reporting site work.</p> : null}
        <select className={field} {...bind("projectId")}>
          <option value="">No project</option>
          {(projects ?? []).map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}
        </select>
        <Label htmlFor="gap-facts">What you were working on</Label>
        <Textarea required maxLength={1000} {...bind("facts")} />
        {state.error ? <p role="alert" className="text-sm text-destructive">{state.error}</p> : null}
        {state.conflict ? <Link href="/approvals" className="inline-flex min-h-11 items-center text-sm text-accent underline underline-offset-2">Open the report you already sent</Link> : null}
        {state.done ? <p role="status" className="text-sm text-muted-foreground">{state.done}</p> : null}
        <Button type="submit" className="min-h-11 w-full sm:w-auto" disabled={pending}>{pending ? "Saving…" : "Report it"}</Button>
      </form>
    </details>
  );
}
