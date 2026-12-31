"use client";

import { useState } from "react";
import { LifecycleForm } from "@/components/hr/lifecycle-form";
import { readDraft } from "@/lib/forms/memory-drafts";

/** "I came back early" on one approved request. What was typed stays with this person and this request while the list is filtered, and the box reopens with it. */
export function EarlyReturn({ userId, requestId, startDate, today }: { userId: string; requestId: string; startDate: string; today: string }) {
  const draftKey = `leave-return|${userId}|${requestId}`;
  const [open] = useState(() => readDraft(draftKey) !== undefined);
  return (
    <details data-testid="report-early-return" open={open || undefined}>
      <summary className="min-h-11 cursor-pointer text-accent">I came back early</summary>
      <div className="mt-2 max-w-xs">
        <LifecycleForm step="reportReturn" hidden={{ requestId }} submit="Report my return" draftKey={draftKey} fields={[
          { name: "firstDay", label: "First day actually back", type: "date", required: true, min: startDate, max: today },
          { name: "half", label: "Back for half of that day only", type: "checkbox" },
          { name: "note", label: "Note", type: "textarea", required: true },
        ]} />
      </div>
    </details>
  );
}
