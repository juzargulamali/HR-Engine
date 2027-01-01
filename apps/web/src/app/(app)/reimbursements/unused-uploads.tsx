"use client";

import { momentDateText } from "@/lib/format/business-date";
import { useState } from "react";
import { removeUnusedUploads } from "@/lib/actions/expenses";
import { Alert } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";

export type UnusedUpload = { path: string; uploaded_at: string };
/** The stored key starts with a one-time id; the person knows the file by the rest. */
const nameOf = (path: string) => path.split("/").pop()!.replace(/^[0-9a-f-]{36}-/i, "");

/** Files this person uploaded that no expense, proof or saved import uses. Nothing is removed until they press the button. */
export function UnusedUploads({ files, timeZone = "Asia/Dubai" }: { files: UnusedUpload[]; timeZone?: string }) {
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<string | null>(null);
  if (files.length === 0 && !message) return null;
  return (
    <details className="rounded-md border border-border p-3" data-testid="unused-uploads">
      <summary className="min-h-[24px] cursor-pointer text-sm font-medium">Unused uploads ({files.length})</summary>
      <div className="mt-2 space-y-2 text-sm">
        <p className="text-muted-foreground">These files were uploaded but no expense uses them. An unfinished import keeps its files and is not listed.</p>
        <ul>{files.map((f) => <li key={f.path}>{nameOf(f.path)} · {momentDateText(f.uploaded_at, timeZone)}</li>)}</ul>
        {message ? <Alert role="status">{message}</Alert> : null}
        {files.length > 0 ? (
          <Button type="button" variant="outline" disabled={busy} onClick={async () => {
            if (!window.confirm(`Remove ${files.length} unused file(s)? This cannot be undone.`)) return;
            setBusy(true); setMessage(null);
            try {
              const r = await removeUnusedUploads(files.map((f) => f.path));
              setMessage(r.removed === r.asked ? `Removed ${r.removed}.` : `Removed ${r.removed} of ${r.asked}. The rest are still used or could not be removed; reload to see them.`);
            } catch {
              setMessage("We couldn't confirm that. Reload the page to check.");
            }
            setBusy(false);
          }}>Remove these files</Button>
        ) : null}
      </div>
    </details>
  );
}
