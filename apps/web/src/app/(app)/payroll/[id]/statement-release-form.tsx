"use client";

import { useActionState } from "react";
import { releaseStatements, type ReleaseState } from "@/lib/actions/payroll-release";
import { Alert } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";

const initial: ReleaseState = { error: null };

export function ReleaseForm({ runId, version, count }: { runId: string; version: string; count: number }) {
  const [state, action, pending] = useActionState(releaseStatements, initial);
  return (
    <form action={action} className="space-y-2">
      <input type="hidden" name="runId" value={runId} />
      <input type="hidden" name="version" value={version} />
      {state.error ? <Alert variant="destructive" role="alert">{state.error}</Alert> : null}
      {state.ok ? <Alert variant="success" role="status">{state.ok}</Alert> : null}
      {count > 0 ? <Button type="submit" className="min-h-11" disabled={pending}>{pending ? "Releasing…" : `Release ${count} statement${count === 1 ? "" : "s"} to employees`}</Button> : null}
    </form>
  );
}
