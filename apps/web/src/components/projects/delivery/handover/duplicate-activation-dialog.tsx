"use client";

import { useRef, useState } from "react";
import { duplicateActivationStructure } from "@/lib/actions/projectsDuplicate";
import { ActionForm } from "@/components/sales/action-form";
import { Modal } from "@/components/sales/modal";
import { Alert } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { DP_SECTION_LABELS, type DpItem } from "@/lib/projects/delivery-plan/model";
import type { Option } from "@/components/projects/delivery/delivery-forms";

/**
 * Copy an activation's structure as drafts. It says before anything is made what is copied (zone, specifications, quantity, and each requirement's section, description, quantity, supply
 * route, notes and language tag) and what is NOT (approvals, holds and reservations, equipment and stock links, files and the image, tasks, the released state, client inputs, output
 * versions, verification, dates and all history). A name (the owner, or the person a requirement is assigned to) is copied only when ticked. The server function checks who may; creating an
 * activation is the Project Manager's, so the control is drawn only for `canManage`, and never on a finished project.
 */
const NOT_COPIED = ["approvals and proposals", "holds and reservations", "equipment requests and stock links", "files and the reference image", "tasks and task links", "the released state", "client inputs", "output versions and decisions", "verification", "dates and milestones", "change and correction history"];

export function DuplicateActivationDialog({ projectId, item, members, canManage, readOnly }: { projectId: string; item: DpItem; members: Option[]; canManage: boolean; readOnly: boolean }) {
  const [open, setOpen] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);
  const [title, setTitle] = useState(`${item.title} (copy)`);
  // One key per opening of the dialog. `attempt` counts the presses of Confirm: the second and later ones are retries of this same copy, never a different one.
  const [key, setKey] = useState("");
  const attempts = useRef(0);
  if (!canManage || readOnly) return null;

  const nameOf = new Map(members.map((m) => [m.id, m.name]));
  const people = new Map<string, string>();
  if (item.owner_id) people.set(item.owner_id, item.owner_name ?? nameOf.get(item.owner_id) ?? "The owner");
  for (const l of item.lines) if (l.assignee_id) people.set(l.assignee_id, l.assignee_name ?? nameOf.get(l.assignee_id) ?? "A team member");
  const sections = [...new Set(item.lines.map((l) => l.section))];
  const action = async (prev: Parameters<typeof duplicateActivationStructure>[0], fd: FormData) => { attempts.current += 1; fd.set("attempt", String(attempts.current)); return duplicateActivationStructure(prev, fd); };
  const show = () => { setKey(globalThis.crypto?.randomUUID?.() ?? `${Date.now().toString(16).padStart(8, "0")}-0000-4000-8000-000000000000`); attempts.current = 0; setTitle(`${item.title} (copy)`); setNotice(null); setOpen(true); };

  return (
    <>
      <Button type="button" variant="ghost" size="sm" className="h-11 sm:h-8" onClick={show} data-testid={`dp-duplicate-${item.key}`}>Copy structure</Button>
      <Modal open={open} onClose={() => setOpen(false)} title={`Copy “${item.title}”`} description="Makes a new draft activation with the same structure. Nothing is released.">
        {notice ? (
          <div className="space-y-3"><Alert role="status" data-testid="dup-notice">{notice}</Alert><Button type="button" onClick={() => setOpen(false)}>Close</Button></div>
        ) : (
          <ActionForm action={action} submitLabel="Create the copy" pendingLabel="Copying…" onDone={(s) => setNotice((s as { notice?: string | null }).notice ?? "Copied.")}>
            <input type="hidden" name="projectId" value={projectId} />
            <input type="hidden" name="itemId" value={item.id} />
            <input type="hidden" name="clientKey" value={key} />
            <div className="space-y-1.5">
              <label htmlFor="dup-title" className="block text-sm font-medium">Name of the copy</label>
              <Input id="dup-title" name="title" value={title} maxLength={200} onChange={(e) => setTitle(e.target.value)} className="h-11 w-full sm:h-9" />
              <p className="text-os-fine text-muted-foreground">It must be different from the original{item.zone ? ` in ${item.zone}` : ""}.</p>
            </div>
            <div className="space-y-1 text-sm" data-testid="dup-copied">
              <p className="font-medium">What is copied</p>
              <p className="break-words">{item.zone ? `Zone ${item.zone}. ` : ""}{item.specs ? "Specifications. " : ""}{item.qty != null ? `Quantity ${item.qty}. ` : ""}{item.lines.length} requirement{item.lines.length === 1 ? "" : "s"} as drafts{sections.length > 0 ? ` (${sections.map((s) => DP_SECTION_LABELS[s]).join(", ")})` : ""}: section, description, quantity, supply route, notes and language tag.</p>
              {item.lines.length > 0 ? <ul className="list-disc space-y-0.5 pl-5">{item.lines.map((l) => <li key={l.id} className="break-words">{DP_SECTION_LABELS[l.section]}: {l.description}{l.qty != null ? ` x ${l.qty}` : ""}</li>)}</ul> : null}
            </div>
            <div className="space-y-1 text-sm" data-testid="dup-not-copied">
              <p className="font-medium">What is not copied</p>
              <p className="break-words">{NOT_COPIED.join(", ")}.</p>
            </div>
            {people.size > 0 ? (
              <fieldset className="space-y-1 text-sm" data-testid="dup-names">
                <legend className="font-medium">Names: keep only the ones you choose</legend>
                <p className="text-os-fine text-muted-foreground">Nobody is assigned a task. A ticked name is only written on the draft as the owner or the person responsible.</p>
                {[...people].map(([id, name]) => (
                  <label key={id} className="flex min-h-11 items-center gap-2 sm:min-h-0"><input type="checkbox" name="keepName" value={id} className="h-4 w-4" /> <span className="break-words">Keep {name}{id === item.owner_id ? " (owner)" : ""}</span></label>
                ))}
              </fieldset>
            ) : null}
          </ActionForm>
        )}
      </Modal>
    </>
  );
}
