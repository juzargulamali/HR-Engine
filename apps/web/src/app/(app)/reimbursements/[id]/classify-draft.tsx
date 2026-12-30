"use client";

import { useState } from "react";
import { classifyDraft } from "@/lib/actions/expenses";
import type { ExpenseJob } from "@/lib/expenses/data";
import { Alert } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Select } from "@/components/ui/select";

/** An older draft says which job or company it is for when it is sent. Each line becomes its own expense, with its receipt. */
export function ClassifyDraft({ claimId, jobs, hasExpense }: { claimId: string; jobs: ExpenseJob[] | null; hasExpense: boolean }) {
  const [choice, setChoice] = useState("internal");
  const [reference, setReference] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  return (
    <Card className="max-w-2xl">
      <CardHeader><CardTitle>Send this draft</CardTitle></CardHeader>
      <CardContent className="space-y-3">
        <Select aria-label="What is this for?" value={choice} onChange={(e) => setChoice(e.target.value)}>
          <option value="internal">Internal company</option>
          {(jobs ?? []).map((j) => <option key={j.project_id} value={j.project_id}>{`Project: ${j.reference} · ${j.name}`}</option>)}
          <option value="unlisted">A job that is not listed</option>
        </Select>
        {choice === "unlisted" ? <Input aria-label="Job name or reference" placeholder="Job name or reference" value={reference} onChange={(e) => setReference(e.target.value)} /> : null}
        {jobs === null ? <Alert variant="destructive">Your jobs could not be loaded.</Alert> : null}
        {error ? <Alert variant="destructive" role="alert">{error}</Alert> : null}
        <Button disabled={busy || !hasExpense} onClick={() => {
          setBusy(true); setError(null);
          const project = choice === "internal" || choice === "unlisted" ? null : choice;
          void classifyDraft(claimId, choice === "internal" ? "internal" : "project", project, choice === "unlisted" ? reference : null)
            .then((r) => setError(r.error)).catch(() => setError("We couldn't confirm the change. Refresh to check the status.")).finally(() => setBusy(false));
        }}>{busy ? "Sending…" : "Send for review"}</Button>
        {!hasExpense ? <p className="text-sm text-muted-foreground">Add an expense before sending.</p> : null}
      </CardContent>
    </Card>
  );
}
