"use client";

import { useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { Alert } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { prepareActivationFolders } from "@/lib/actions/fm1Container";
import type { ActivationFoldersResult } from "@/lib/m365/fm1/types";

export type ConfirmedActivation = { id: string; title: string };

/** One button per CONFIRMED activation: prepares only that activation's relevant folders in the job folder. Safe to press again (nothing is recreated, moved or deleted; a changed or renamed folder is reported, not touched). */
export function Fm1ActivationFolders({ projectId, activations }: { projectId: string; activations: ConfirmedActivation[] }) {
  const router = useRouter();
  const [pending, start] = useTransition();
  const [res, setRes] = useState<Record<string, ActivationFoldersResult>>({});
  if (!activations.length) return null;
  const run = (id: string) => start(async () => { const r = await prepareActivationFolders(projectId, id); setRes((x) => ({ ...x, [id]: r })); router.refresh(); });
  return (
    <section aria-label="Activation folders" className="space-y-2 rounded-md border p-3 text-sm" data-testid="fm1-activations">
      <p className="font-medium">Activation folders</p>
      <p className="text-xs text-muted-foreground">Folders are made only for confirmed activations, and only the ones that activation needs. Existing folders are never changed or removed.</p>
      <ul className="space-y-2">
        {activations.map((a) => {
          const r = res[a.id];
          return (
            <li key={a.id} className="flex flex-wrap items-start justify-between gap-2" data-testid={`fm1-activation-${a.id}`}>
              <span className="min-w-0 break-words">{a.title}</span>
              <Button type="button" size="sm" variant="outline" disabled={pending} onClick={() => run(a.id)}>Prepare folders</Button>
              {r ? (
                <div className="w-full text-xs" role="status">
                  <p className={r.ok ? "" : "text-destructive"}>{r.message}</p>
                  {r.created?.length ? <p>Made: {r.created.join(", ")}</p> : null}
                  {r.kept?.length ? <p>Kept (no longer in the plan, not removed): {r.kept.join(", ")}</p> : null}
                  {r.flagged?.map((f) => <Alert key={f.name} variant="destructive" role="alert">{f.name}: {f.reason}</Alert>)}
                </div>
              ) : null}
            </li>
          );
        })}
      </ul>
    </section>
  );
}
