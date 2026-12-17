"use client";

import { useRef, useState } from "react";
import { Alert } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { Select } from "@/components/ui/select";
import { Textarea } from "@/components/ui/textarea";
import { OsBadge } from "@/components/os/pills";
import { DP_SECTION_LABELS, type DpSection } from "@/lib/projects/delivery-plan/model";
import { PASTE_COLUMNS, PASTE_COLUMN_LABELS, type PasteColumn, type PasteRow, type PastePlan } from "@/lib/projects/delivery-plan/excel/paste-plan";
import { parsePaste } from "@/lib/projects/delivery-plan/entry-rules";
import type { Done, Option } from "@/components/projects/delivery/delivery-forms";

/**
 * Quick add, "Paste from a spreadsheet". The person pastes a block copied from Excel or Sheets, says which column is which (or lets the header row say), and PREVIEWS: what is
 * new, what the plan already has, what repeats, which cell is wrong and which rows they may not touch. Nothing is written until Confirm, and Confirm asks the server again on the
 * plan as it is then. The server actions are loaded when first used so that a screen which never opens this panel does not load them.
 */
type Choice = PasteColumn | "ignore";
const DEFAULT_ORDER: Choice[] = ["description", "qty"];
const STATUS: Record<PasteRow["status"], { label: string; tone: "green" | "blue" | "neutral" | "amber" | "red" }> = {
  add: { label: "New", tone: "green" }, match: { label: "Already in the plan", tone: "blue" }, duplicate: { label: "Repeated", tone: "neutral" }, invalid: { label: "Cannot use", tone: "red" }, protected: { label: "Not allowed", tone: "amber" },
};
const plural = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`;

export function QuickAddPastePanel({ projectId, itemId, sections, milestones, onDone }: { projectId: string; itemId: string; sections: DpSection[]; milestones: Option[]; onDone: (s: Done) => void }) {
  const [text, setText] = useState("");
  const [order, setOrder] = useState<Choice[]>(DEFAULT_ORDER);
  const [header, setHeader] = useState<"auto" | "no">("auto");
  const [section, setSection] = useState<DpSection>(sections[0] ?? "hardware");
  const [milestone, setMilestone] = useState("");
  const [preview, setPreview] = useState<{ rev: number; plan: PastePlan } | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [stale, setStale] = useState(false);
  const [busy, setBusy] = useState(false);
  const inFlight = useRef(false);

  const cols = Math.min(16, Math.max(2, ...parsePaste(text).rows.map((r) => r.length)));
  const chosen = Array.from({ length: cols }, (_, i) => order[i] ?? "ignore");
  const request = () => ({ projectId, itemId, text, columns: chosen, firstRowIsHeader: header === "no" ? false : null, defaultSection: section, milestoneId: milestone || undefined });
  const edited = () => { setPreview(null); setError(null); setStale(false); };

  async function run(kind: "preview" | "confirm") {
    if (inFlight.current || !text.trim()) return;
    inFlight.current = true;                                                    // a double click or a double tap sends one request
    setBusy(true); setError(null);
    try {
      const actions = await import("@/lib/actions/projectsQuickAddPaste");
      if (kind === "preview") {
        const r = await actions.previewPastedLines(request());
        if (!r.ok) { setPreview(null); setError(r.error); } else { setPreview({ rev: r.rev, plan: r.plan }); setStale(false); }
      } else if (preview) {
        const r = await actions.confirmPastedLines({ ...request(), rev: preview.rev });
        if (r.ok) onDone({ error: null, notice: r.notice });
        else { setError(r.error); if (r.stale) { setStale(true); setPreview(null); } }
      }
    } catch {
      setError(kind === "confirm" ? "The connection dropped. Open the plan to see whether the rows were added, then preview again. Pressing Confirm again never adds a row twice." : "Could not reach the server. Nothing was added; try again.");
    } finally { inFlight.current = false; setBusy(false); }
  }

  const p = preview?.plan;
  const shown = p?.rows.filter((r) => r.status !== "add") ?? [];
  const adds = p?.rows.filter((r) => r.status === "add") ?? [];
  return (
    <div className="space-y-4" data-testid="qa-paste-panel">
      <p className="text-os-ui text-muted-foreground">Copy rows from Excel or Google Sheets and paste them here. Nothing is added until you press Confirm. Pasting works with plain cells only: formulas, colours, merged cells and pictures are not read.</p>
      <div className="space-y-1.5">
        <label htmlFor="qp-text" className="block text-os-ui font-medium text-muted-foreground">Pasted rows</label>
        <Textarea id="qp-text" rows={6} value={text} onChange={(e) => { setText(e.target.value); edited(); }} placeholder={"Requirement\tQuantity\tSupply\nBatak unit\t4\tFrom stock"} className="w-full" />
      </div>
      <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
        {sections.length > 1 ? (
          <div className="min-w-0">
            <label htmlFor="qp-section" className="mb-1 block text-os-ui font-medium text-muted-foreground">Section for rows without a Section column</label>
            <Select id="qp-section" value={section} onChange={(e) => { setSection(e.target.value as DpSection); edited(); }} className="h-11 w-full sm:h-9">{sections.map((s) => <option key={s} value={s}>{DP_SECTION_LABELS[s]}</option>)}</Select>
          </div>
        ) : <p className="text-os-ui text-muted-foreground">Section: {DP_SECTION_LABELS[section]}</p>}
        {milestones.length > 0 ? (
          <div className="min-w-0">
            <label htmlFor="qp-ms" className="mb-1 block text-os-ui font-medium text-muted-foreground">Milestone for all new rows (optional)</label>
            <Select id="qp-ms" value={milestone} onChange={(e) => { setMilestone(e.target.value); edited(); }} className="h-11 w-full sm:h-9"><option value="">None</option>{milestones.map((m) => <option key={m.id} value={m.id}>{m.name}</option>)}</Select>
          </div>
        ) : null}
      </div>
      <fieldset className="space-y-2 rounded-md border border-border p-3">
        <legend className="px-1 text-os-ui font-medium">Which column is which</legend>
        <label className="flex min-h-11 items-center gap-2 text-sm sm:min-h-0">
          <input type="checkbox" className="h-4 w-4" checked={header === "auto"} onChange={(e) => { setHeader(e.target.checked ? "auto" : "no"); edited(); }} />
          Use the first row as the column names when it looks like a header (Requirement, Quantity, Supply, Notes, Language, Section, Assigned to, Start, Needed by)
        </label>
        <p className="text-os-fine text-muted-foreground">With no header row, the columns are read in this order:</p>
        <div className="grid grid-cols-1 gap-2 sm:grid-cols-2 lg:grid-cols-3">
          {chosen.map((c, i) => (
            <div key={i} className="min-w-0">
              <label htmlFor={`qp-col-${i}`} className="mb-0.5 block text-os-fine font-medium text-muted-foreground">Column {i + 1}</label>
              <Select id={`qp-col-${i}`} value={c} onChange={(e) => { setOrder(chosen.map((x, n) => (n === i ? (e.target.value as Choice) : x))); edited(); }} className="h-11 w-full sm:h-9">
                <option value="ignore">Ignore this column</option>
                {PASTE_COLUMNS.map((k) => <option key={k} value={k}>{PASTE_COLUMN_LABELS[k]}</option>)}
              </Select>
            </div>
          ))}
        </div>
      </fieldset>
      <div className="flex flex-wrap gap-2">
        <Button type="button" variant="outline" className="h-11 sm:h-9" onClick={() => run("preview")} disabled={busy || !text.trim()}>{busy && !preview ? "Checking…" : "Preview"}</Button>
      </div>

      <div aria-live="polite" className="space-y-3">
        {error ? <Alert variant="destructive" role="alert" data-testid="qp-error">{error}</Alert> : null}
        {stale ? <p className="text-sm">Press Preview to see the plan as it is now.</p> : null}
        {p ? (
          <section className="space-y-3" aria-label="Preview" data-testid="qp-preview">
            <h3 className="font-semibold">Preview: nothing has been added yet</h3>
            <ul className="grid grid-cols-2 gap-2 text-sm sm:grid-cols-5" aria-label="Counts">
              <li className="rounded-md border border-border p-2"><b data-testid="qp-count-add">{p.counts.additions}</b> new</li>
              <li className="rounded-md border border-border p-2"><b data-testid="qp-count-match">{p.counts.matches}</b> already in the plan</li>
              <li className="rounded-md border border-border p-2"><b data-testid="qp-count-dup">{p.counts.duplicates}</b> repeated</li>
              <li className="rounded-md border border-border p-2"><b data-testid="qp-count-invalid">{p.counts.invalid}</b> cannot use</li>
              <li className="rounded-md border border-border p-2"><b data-testid="qp-count-protected">{p.counts.protected}</b> not allowed</li>
            </ul>
            {p.problems.length > 0 ? <Alert variant="warning"><ul className="space-y-1">{p.problems.map((m, n) => <li key={n} className="break-words">{m}</li>)}</ul></Alert> : null}
            {shown.length > 0 ? (
              <ul className="space-y-2" aria-label="Rows that need your eye">
                {shown.map((r) => (
                  <li key={r.row} className="space-y-1 rounded-md border border-border p-2 text-sm" data-testid={`qp-row-${r.row}`}>
                    <div className="flex flex-wrap items-center gap-2"><span className="font-medium">Row {r.row}</span><span className="min-w-0 break-words">{r.label}</span><OsBadge tone={STATUS[r.status].tone}>{STATUS[r.status].label}</OsBadge></div>
                    {r.issues.map((i, n) => <p key={n} className="break-words text-muted-foreground">{i.column === "row" ? "" : `${PASTE_COLUMN_LABELS[i.column]}: `}{i.message}</p>)}
                  </li>
                ))}
              </ul>
            ) : null}
            {adds.length > 0 ? (
              <details className="rounded-md border border-border px-3 py-2" open={adds.length <= 8}>
                <summary className="cursor-pointer text-sm font-medium">{plural(adds.length, "new requirement", "new requirements")} to add</summary>
                <ul className="mt-2 space-y-1 text-sm">{adds.map((r) => <li key={r.row} className="break-words">Row {r.row}: {r.label}{r.payload?.qty ? ` x ${r.payload.qty}` : ""} ({r.section ? DP_SECTION_LABELS[r.section] : ""})</li>)}</ul>
              </details>
            ) : null}
            {p.blocking > 0 ? <Alert variant="warning">{plural(p.blocking, "problem stops", "problems stop")} this paste. Nothing can be added until {p.blocking === 1 ? "it is" : "they are"} fixed: correct the cells in your spreadsheet and paste again.</Alert> : null}
            <Button type="button" className="h-11 w-full sm:h-9 sm:w-auto" onClick={() => run("confirm")} disabled={busy || p.blocking > 0 || p.counts.additions === 0}>
              {busy ? "Adding…" : p.counts.additions === 0 ? "Nothing new to add" : `Confirm: add ${plural(p.counts.additions, "requirement", "requirements")}`}
            </Button>
          </section>
        ) : null}
      </div>
    </div>
  );
}
