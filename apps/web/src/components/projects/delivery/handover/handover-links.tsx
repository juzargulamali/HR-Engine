"use client";

import { useMemo, useState } from "react";
import { confirmScopeLinks } from "@/lib/actions/projectsScopeLinks";
import { ActionForm } from "@/components/sales/action-form";
import { Modal } from "@/components/sales/modal";
import { Alert } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Select } from "@/components/ui/select";
import { OsBadge } from "@/components/os/pills";
import type { DeliveryPlan } from "@/lib/projects/delivery-plan/model";
import type { OsExtras, OsScopeTech, ScopeState } from "@/lib/projects/delivery-plan/os";

/**
 * Accepted handover links: each technology the Project Manager accepted, which activation it belongs to, and whether that link is Confirmed (the PM grouped it), Matched by name (an
 * activation of the same name exists, nobody confirmed it) or Not linked yet. An unmatched technology stays visibly unmatched until it is linked: it is never hidden. The Project
 * Manager selects technologies, chooses an existing activation or names a new one, sees exactly what will be linked or created, and confirms ONCE (the database function is
 * retry-safe, so a second press or reopening the plan adds nothing). Everyone else sees the same list read-only. The database decides who may confirm; `canManage` only draws the controls.
 */
const STATE: Record<ScopeState, { label: string; tone: "green" | "blue" | "amber" }> = {
  confirmed: { label: "Confirmed", tone: "green" }, matched: { label: "Matched by name", tone: "blue" }, unmatched: { label: "Not linked yet", tone: "amber" },
};
const plural = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`;
const num = (q: string | null) => (q !== null && /^[0-9]{1,9}(\.[0-9]{1,3})?$/.test(q.trim()) ? Number(q) : null);

export function HandoverLinks({ projectId, plan, extras, canManage, readOnly }: { projectId: string; plan: DeliveryPlan; extras: OsExtras; canManage: boolean; readOnly: boolean }) {
  const scope = extras.scope;
  const [picked, setPicked] = useState<string[]>([]);
  const [mode, setMode] = useState<"existing" | "new">("existing");
  const [itemId, setItemId] = useState("");
  const [title, setTitle] = useState("");
  const [open, setOpen] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);
  const [expanded, setExpanded] = useState(false);
  const can = canManage && !readOnly;
  // A plan that already has activations is not first-time setup: the accepted handover is one compact, collapsed line (counts always visible) so the worklist stays in view.
  // The details (list, grouping form, selection) stay mounted, only hidden, so a half-made selection survives collapsing.
  const compact = plan.items.length > 0;
  const counts = { confirmed: scope.filter((s) => s.state === "confirmed").length, matched: scope.filter((s) => s.state === "matched").length, unmatched: scope.filter((s) => s.state === "unmatched").length };
  const selected = useMemo(() => scope.filter((s) => picked.includes(s.key)), [scope, picked]);
  const target = plan.items.find((i) => i.id === itemId);
  const ready = selected.length > 0 && (mode === "existing" ? !!target : !!title.trim());
  const toggle = (key: string) => { setPicked((p) => (p.includes(key) ? p.filter((k) => k !== key) : [...p, key])); setNotice(null); };

  // An empty list is two different facts: the handover lists nothing, or it lists technologies this screen could not read the links of. Never both shown as "nothing".
  if (scope.length === 0) {
    const listed = plan.scope?.technologies?.length ?? 0;
    return (
      <section aria-label="Accepted handover links" className="space-y-2" data-testid="handover-links">
        <h3 className="font-semibold">Accepted handover</h3>
        {listed > 0
          ? <Alert variant="warning" role="status" data-testid="handover-links-unreadable">The accepted handover lists {plural(listed, "technology", "technologies")}, but how they are linked could not be loaded. Reload the page. Nothing here means “not linked”: it means this could not be read.</Alert>
          : <p className="text-sm text-muted-foreground" data-testid="handover-links-empty">The accepted handover lists no technologies, so there is nothing to group.</p>}
      </section>
    );
  }

  const sum = selected.every((s) => num(s.qty) !== null) ? selected.reduce((a, s) => a + (num(s.qty) ?? 0), 0) : null;
  const row = (s: OsScopeTech) => {
    const disabled = !can || s.state === "confirmed";
    return (
      <li key={s.key} className="flex min-h-11 flex-wrap items-start gap-x-3 gap-y-1 rounded-md border border-border p-2 text-sm" data-testid={`handover-tech-${s.key}`}>
        {can ? (
          <input type="checkbox" className="mt-0.5 h-5 w-5 shrink-0" checked={picked.includes(s.key)} disabled={disabled} onChange={() => toggle(s.key)} aria-label={`Select ${s.name} to group`} />
        ) : null}
        <div className="min-w-0 flex-1">
          <p className="flex flex-wrap items-center gap-2"><span className="break-words font-medium">{s.name}</span>{s.qty ? <span className="text-muted-foreground">x {s.qty}</span> : null}<OsBadge tone={STATE[s.state].tone}>{STATE[s.state].label}</OsBadge></p>
          <p className="break-words text-muted-foreground">{s.item_title ? <>Activation: {s.item_key ? `${s.item_key} ` : ""}{s.item_title}</> : "No activation yet. It stays on this list until it is linked."}</p>
        </div>
      </li>
    );
  };

  return (
    <section aria-label="Accepted handover links" className={compact ? "space-y-2 pt-2" : "space-y-3"} data-testid="handover-links" data-compact={compact ? "true" : undefined}>
      <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
        <h3 className="font-semibold">Accepted handover</h3>
        <p role="status" className="text-sm text-muted-foreground" data-testid="handover-links-summary">
          {plural(scope.length, "technology", "technologies")} accepted: {counts.confirmed} confirmed, {counts.matched} matched by name, {counts.unmatched} not linked yet.
        </p>
        {compact && counts.unmatched > 0 ? <OsBadge tone="amber">{plural(counts.unmatched, "technology needs", "technologies need")} grouping</OsBadge> : null}
        {compact ? (
          <Button type="button" variant="outline" size="sm" className="min-h-11 sm:min-h-8 sm:ml-auto" aria-expanded={expanded} aria-controls="hl-details" onClick={() => setExpanded((v) => !v)} data-testid="handover-links-toggle">
            {expanded ? "Hide handover details" : can ? "Review or group technologies" : "Show handover details"}
          </Button>
        ) : null}
      </div>
      {notice ? <Alert role="status" variant="success" data-testid="handover-links-notice">{notice}</Alert> : null}
      <div id="hl-details" hidden={compact && !expanded} className="space-y-3">
      {counts.unmatched > 0 ? <p className="text-sm">{plural(counts.unmatched, "technology is", "technologies are")} not linked to any activation yet.{can ? " Select them below to group them." : canManage ? "" : " The Project Manager confirms how they are grouped."}</p> : null}
      {readOnly ? <p className="text-sm text-muted-foreground">This project is finished, so the grouping can no longer change.</p> : null}
      <ul className="space-y-2" aria-label="Accepted technologies">{scope.map(row)}</ul>
      {can ? (
        <div className="space-y-3 rounded-md border border-border p-3">
          <fieldset className="space-y-2">
            <legend className="text-os-ui font-medium">Group the {selected.length === 0 ? "selected technologies" : plural(selected.length, "selected technology", "selected technologies")}</legend>
            <div role="radiogroup" aria-label="Where to group them" className="flex flex-wrap gap-4 text-sm">
              <label className="flex min-h-11 items-center gap-2 sm:min-h-0"><input type="radio" name="hl-mode" className="h-4 w-4" checked={mode === "existing"} onChange={() => setMode("existing")} /> Group under an existing activation</label>
              <label className="flex min-h-11 items-center gap-2 sm:min-h-0"><input type="radio" name="hl-mode" className="h-4 w-4" checked={mode === "new"} onChange={() => setMode("new")} /> New activation named…</label>
            </div>
            {mode === "existing" ? (
              <div className="max-w-md">
                <label htmlFor="hl-item" className="mb-1 block text-os-ui font-medium text-muted-foreground">Activation</label>
                <Select id="hl-item" value={itemId} onChange={(e) => setItemId(e.target.value)} className="h-11 w-full sm:h-9">
                  <option value="">Choose an activation…</option>
                  {plan.items.map((i) => <option key={i.id} value={i.id}>{i.key} {i.title}{i.zone ? ` (${i.zone})` : ""}</option>)}
                </Select>
              </div>
            ) : (
              <div className="max-w-md">
                <label htmlFor="hl-title" className="mb-1 block text-os-ui font-medium text-muted-foreground">Name of the new activation</label>
                <Input id="hl-title" value={title} maxLength={200} onChange={(e) => setTitle(e.target.value)} className="h-11 w-full sm:h-9" />
              </div>
            )}
          </fieldset>
          <Button type="button" className="h-11 sm:h-9" disabled={!ready} onClick={() => setOpen(true)} data-testid="handover-links-review">Review grouping</Button>
          {!ready ? <p className="text-os-fine text-muted-foreground">Select at least one technology and choose or name the activation.</p> : null}
        </div>
      ) : null}
      </div>

      <Modal open={open} onClose={() => setOpen(false)} title="Confirm how these are grouped" description="Nothing is linked until you press Confirm grouping. Confirming again changes nothing.">
        <ActionForm action={confirmScopeLinks} submitLabel="Confirm grouping" pendingLabel="Grouping…" onDone={(s) => { setOpen(false); setPicked([]); setTitle(""); setNotice((s as { notice?: string | null }).notice ?? "Grouped."); }}>
          <input type="hidden" name="projectId" value={projectId} />
          <input type="hidden" name="expectedRev" value={String(extras.rev)} />
          <input type="hidden" name="mode" value={mode} />
          {mode === "existing" ? <input type="hidden" name="itemId" value={itemId} /> : <input type="hidden" name="title" value={title.trim()} />}
          {selected.map((s) => <input key={s.key} type="hidden" name="technology" value={s.name} />)}
          <div className="space-y-2 text-sm" data-testid="handover-links-preview">
            <p className="font-medium">{plural(selected.length, "technology", "technologies")} will be linked to {mode === "existing" ? <>the existing activation “{target ? `${target.key} ${target.title}` : ""}”</> : <>a new activation named “{title.trim()}”</>}:</p>
            <ul className="list-disc space-y-0.5 pl-5">{selected.map((s) => <li key={s.key} className="break-words">{s.name}{s.qty ? ` x ${s.qty}` : ""}{s.state === "matched" && s.item_title && (mode === "new" || s.item_id !== itemId) ? ` (now matched by name to ${s.item_title})` : ""}</li>)}</ul>
            {mode === "new" ? <p>One new activation is created. Its quantity is {sum !== null && sum > 0 ? `${sum} (the sum of the quantities above)` : "left empty, because not every technology has a number; you set it afterwards"}.</p> : <p>No new activation is created. A technology already grouped under it is left as it is.</p>}
            <p className="text-muted-foreground">Nothing is released. This only records which accepted technologies belong to which activation.</p>
          </div>
        </ActionForm>
      </Modal>
    </section>
  );
}
