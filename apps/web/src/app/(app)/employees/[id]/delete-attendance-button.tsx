"use client";

import { useState, useTransition } from "react";
import { deleteAttendanceRecord } from "@/lib/actions/attendance";
import { Button } from "@/components/ui/button";

export function DeleteAttendanceButton({ recordId, employeeId }: { recordId: string; employeeId: string }) {
  const [pending, startTransition] = useTransition();
  const [error, setError] = useState<string | null>(null);
  const [held, setHeld] = useState(false);

  return (
    <div className="space-y-1">
      <Button
        size="sm"
        variant="outline"
        disabled={pending}
        onClick={() => {
          const reason = window.prompt("Why should this attendance record be removed? The employee sees this.");
          if (reason === null) return;
          startTransition(async () => {
            const result = await deleteAttendanceRecord(recordId, employeeId, reason);
            setError(result.error);
            setHeld(!!result.held);
          });
        }}
      >
        {pending ? "Removing…" : "Remove"}
      </Button>
      {held ? <p role="status" className="text-sm text-muted-foreground">Sent for the employee&apos;s review. The record stays until it is agreed and applied.</p> : null}
      {error ? <p className="text-sm text-destructive">{error}</p> : null}
    </div>
  );
}
