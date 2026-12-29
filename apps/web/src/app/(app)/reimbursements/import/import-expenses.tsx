"use client";

import Link from "next/link";
import { useEffect, useMemo, useRef, useState } from "react";
import { prepareExpenseReceipt, saveExpense } from "@/lib/actions/expenses";
import { checkRows, getBatch, saveBatch, type SavedRow } from "@/lib/actions/expense-batch";
import { uploadChosenFile } from "@/lib/hr-upload-client";
import { UPLOAD_ACCEPT, UPLOAD_LIMIT_TEXT, validateUploadMeta } from "@/lib/upload-rules";
import { buildRows, FIELDS, fileKeyOf, guessMapping, repeatedInBatch, rowProblem, type DateOrder, type ImportRow, type Mapping, type Shared } from "@/lib/expenses/import";
import type { Colleague, ExpenseJob } from "@/lib/expenses/data";
import { Alert } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Select } from "@/components/ui/select";

type Props = { jobs: ExpenseJob[]; people: Colleague[]; saved: { id: string; file_name: string | null; created_at: string; rows: number }[]; currency: string; today: string; open: string | null };
type Sheet = { headers: string[]; rows: { source: number; cells: string[] }[]; fileName: string };
type Result = { state: "sent" | "failed" | "sending"; text?: string; claimId?: string };

/** Spreadsheet, shared values, receipts, a preview that says what is wrong, then one confirmation. Rows are kept on the server, so a reload or a lost connection loses nothing. */
export function ImportExpenses({ jobs, people, saved, currency, today, open }: Props) {
  const [sheet, setSheet] = useState<Sheet | null>(null);
  const [mapping, setMapping] = useState<Mapping>({});
  const [order, setOrder] = useState<DateOrder>("");
  const [shared, setShared] = useState<Shared>({ kind: "internal", projectId: "", currency, category: "", paidBy: "employee", employeeId: "" });
  const [rows, setRows] = useState<ImportRow[] | null>(null);
  const [fileName, setFileName] = useState("");
  const [files, setFiles] = useState<Map<string, File>>(new Map());
  const [done, setDone] = useState<Record<string, SavedRow>>({});
  const [results, setResults] = useState<Record<string, Result>>({});
  const [check, setCheck] = useState<{ matches: Record<string, number>; routes: Record<string, string>; failed: boolean } | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const batch = useRef<{ id: string | null; version: number | null }>({ id: null, version: null });

  async function resume(id: string) {
    setError(null); setBusy(true);
    const got = await getBatch(id).catch(() => null);
    setBusy(false);
    if (!got?.data) { setError(got?.error ?? "That batch could not be loaded."); return; }
    batch.current = { id: got.data.id, version: got.data.version };
    setRows(got.data.rows as ImportRow[]); setFileName(got.data.file_name ?? ""); setSheet(null); setCheck(null); setResults({});
    setDone(Object.fromEntries(got.data.saved.map((s) => [s.client_key, s])));
  }
  // The batch named in the address is loaded after the first paint.
  useEffect(() => { if (open) void Promise.resolve().then(() => resume(open)); }, [open]);

  async function readWorkbook(file: File) {
    setError(null); setBusy(true);
    const body = new FormData(); body.set("file", file);
    try {
      const res = await fetch("/api/reimbursements/import", { method: "POST", body });
      const json = await res.json();
      if (!res.ok) setError(json.error ?? "That file could not be read.");
      else { setSheet(json as Sheet); setMapping(guessMapping(json.headers)); setRows(null); setDone({}); setResults({}); batch.current = { id: null, version: null }; }
    } catch { setError("The file could not be sent. Choose it again."); }
    setBusy(false);
  }

  const fileNames = useMemo(() => new Set(files.keys()), [files]);
  const isDone = (r: ImportRow) => Boolean(done[r.key] && !["draft", "returned"].includes(done[r.key]!.stage)) || results[r.key]?.state === "sent";
  const repeated = useMemo(() => repeatedInBatch(rows ?? []), [rows]);
  const needsReason = (r: ImportRow) => repeated.has(r.key) || Boolean(check?.matches[r.key] && !done[r.key]) || Boolean(results[r.key]?.text?.includes("already"));
  const problemOf = (r: ImportRow) => rowProblem(r, fileNames) || (r.date > today ? "The date is in the future." : "") || (needsReason(r) && r.duplicateReason.trim().length < 3 ? "Possibly the same as another expense. Say why it is separate, or leave it out." : "");

  async function preview(next: ImportRow[]) {
    setRows(next); setError(null); setBusy(true);
    try {
      const stored = await saveBatch(batch.current.id, batch.current.version, fileName || sheet?.fileName || "", next);
      if (!stored.data) setError(stored.error);
      else { batch.current = stored.data; window.history.replaceState(null, "", `/reimbursements/import?batch=${stored.data.id}`); }
      setCheck(await checkRows(next.filter((r) => r.include)));
    } catch { setError("We couldn't save the preview. Press Check again."); }
    setBusy(false);
  }

  const patch = (key: string, value: Partial<ImportRow>) => setRows((all) => all!.map((r) => (r.key === key ? { ...r, ...value } : r)));

  const ready = (rows ?? []).filter((r) => r.include && !isDone(r) && !problemOf(r));
  const pending = (rows ?? []).filter((r) => r.include && !isDone(r) && problemOf(r));
  const excluded = (rows ?? []).filter((r) => !r.include && !isDone(r));
  const accepted = (rows ?? []).filter(isDone);
  const totals = (list: ImportRow[]) => {
    const t = new Map<string, number>();
    for (const r of list) if (Number(r.amount) > 0) t.set(r.currency, (t.get(r.currency) ?? 0) + Number(r.amount));
    return [...t].map(([c, v]) => `${c} ${v.toFixed(2)}`).join(" · ") || "nothing";
  };

  async function send() {
    if (busy || !rows) return;
    setBusy(true); setError(null);
    // The rows about to be sent are stored first; a batch changed in another window is refused here.
    const stored = await saveBatch(batch.current.id, batch.current.version, fileName || sheet?.fileName || "", rows).catch(() => null);
    if (!stored?.data) { setError(stored?.error ?? "We couldn't save the preview. Try again."); setBusy(false); return; }
    batch.current = stored.data;
    const shares = new Map<string, number>();
    for (const r of rows) if (r.include && r.receipt) shares.set(fileKeyOf(r.receipt), (shares.get(fileKeyOf(r.receipt)) ?? 0) + 1);
    // Rows that share one file go one after another (the file is uploaded once); different files go three at a time.
    const groups = new Map<string, ImportRow[]>();
    for (const r of ready) { const k = r.receipt ? fileKeyOf(r.receipt) : r.key; groups.set(k, [...(groups.get(k) ?? []), r]); }
    const queue = [...groups.values()];
    const report = (key: string, value: Result) => setResults((all) => ({ ...all, [key]: value }));
    async function worker() {
      for (let group = queue.shift(); group; group = queue.shift()) {
        let uploaded: string | null = null;
        for (const r of group) {
          report(r.key, { state: "sending" });
          try {
            const file = r.receipt ? files.get(fileKeyOf(r.receipt)) ?? null : null;
            let receipt = null;
            let submissionId: string = crypto.randomUUID();
            if (file && !uploaded) {
              let evidence = { attemptId: "" as string | null, sha256: "" };
              const problem = await uploadChosenFile(file, (d) => prepareExpenseReceipt({ submissionId, ...d }), () => { submissionId = crypto.randomUUID(); }, (e) => { evidence = e; }, "Send");
              if (problem) { report(r.key, { state: "failed", text: problem }); continue; }
              receipt = { submissionId, name: file.name, type: file.type, size: file.size, attemptId: evidence.attemptId ?? "", sha256: evidence.sha256 };
            }
            const before = done[r.key];
            const out = await saveExpense({ claimId: before?.claim_id, version: before?.version, clientKey: r.key, employeeId: r.employeeId || null, kind: r.kind, projectId: r.kind === "project" ? r.projectId : null,
              expenseDate: r.date, amount: Number(r.amount), currency: r.currency, purpose: r.purpose, category: r.category, paidBy: r.paidBy, missingReceiptReason: r.reason || undefined,
              duplicateReason: r.duplicateReason || undefined, batchId: batch.current.id, receipt, receiptPath: receipt ? null : uploaded, sharedReceipt: (shares.get(fileKeyOf(r.receipt)) ?? 0) > 1 });
            if (out.receiptPath) uploaded = out.receiptPath;
            if (out.claimId) setDone((all) => ({ ...all, [r.key]: { claim_id: out.claimId!, client_key: r.key, stage: out.stage ?? "draft", version: out.version ?? 1 } }));
            report(r.key, out.error ? { state: "failed", text: out.error, claimId: out.claimId ?? undefined } : { state: "sent", claimId: out.claimId! });
          } catch {
            report(r.key, { state: "failed", text: "We couldn't confirm this row. Press Send again: it will not be entered twice." });
          }
        }
      }
    }
    await Promise.all([worker(), worker(), worker()]);
    setBusy(false);
  }

  const jobName = (id: string) => jobs.find((j) => j.project_id === id)?.reference ?? "";
  const set = <K extends keyof Shared>(k: K, v: Shared[K]) => setShared((s) => ({ ...s, [k]: v }));

  return (
    <div className="space-y-5">
      {error ? <Alert variant="destructive" role="alert">{error}</Alert> : null}
      <Card>
        <CardHeader><CardTitle>1. Spreadsheet</CardTitle></CardHeader>
        <CardContent className="space-y-3">
          <p className="text-sm"><a href="/api/reimbursements/template" className="inline-flex min-h-[40px] items-center text-accent underline">Download the template</a>, or use your own workbook and match its columns below.</p>
          <div className="space-y-1.5"><Label htmlFor="workbook">Workbook (.xlsx, up to 200 rows)</Label><Input id="workbook" type="file" accept=".xlsx" onChange={(e) => { const f = e.target.files?.[0]; if (f) { setFileName(f.name); void readWorkbook(f); } }} /></div>
          {saved.length > 0 && !rows && !sheet ? (
            <div className="text-sm"><p className="font-medium">Continue an earlier import</p>
              <ul>{saved.map((b) => <li key={b.id}><Link className="inline-flex min-h-[40px] items-center text-accent underline" href={`/reimbursements/import?batch=${b.id}`}>{b.file_name || "Import"} · {b.rows} rows · {b.created_at.slice(0, 10)}</Link></li>)}</ul>
            </div>
          ) : null}
        </CardContent>
      </Card>

      {sheet && !rows ? (
        <Card>
          <CardHeader><CardTitle>2. Match the columns and set shared values</CardTitle></CardHeader>
          <CardContent className="space-y-4">
            <div className="grid gap-3 sm:grid-cols-3">
              {FIELDS.map(([field, label]) => (
                <div key={field} className="space-y-1.5"><Label htmlFor={`map-${field}`}>{label}</Label>
                  <Select id={`map-${field}`} value={mapping[field] ?? ""} onChange={(e) => setMapping({ ...mapping, [field]: e.target.value === "" ? undefined : Number(e.target.value) })}>
                    <option value="">Not in this file</option>
                    {sheet.headers.map((h, i) => <option key={i} value={i}>{h || `Column ${i + 1}`}</option>)}
                  </Select>
                </div>
              ))}
            </div>
            <p className="text-sm text-muted-foreground">Used for every row that does not say otherwise:</p>
            <div className="grid gap-3 sm:grid-cols-3">
              <div className="space-y-1.5"><Label htmlFor="s-job">Job</Label>
                <Select id="s-job" value={shared.kind === "internal" ? "" : shared.projectId} onChange={(e) => setShared((s) => ({ ...s, kind: e.target.value ? "project" : "internal", projectId: e.target.value }))}>
                  <option value="">Internal company</option>
                  {jobs.map((j) => <option key={j.project_id} value={j.project_id}>{`${j.reference} · ${j.name}`}</option>)}
                </Select></div>
              <div className="space-y-1.5"><Label htmlFor="s-cur">Currency</Label><Input id="s-cur" maxLength={3} value={shared.currency} onChange={(e) => set("currency", e.target.value.toUpperCase())} /></div>
              <div className="space-y-1.5"><Label htmlFor="s-cat">Category</Label><Input id="s-cat" value={shared.category} onChange={(e) => set("category", e.target.value)} /></div>
              <div className="space-y-1.5"><Label htmlFor="s-paid">Who paid?</Label>
                <Select id="s-paid" value={shared.paidBy} onChange={(e) => set("paidBy", e.target.value as Shared["paidBy"])}>
                  <option value="employee">The person, with their own money</option><option value="company_card">Company card</option><option value="company_bill">Company bill</option><option value="advance">Cash advance</option>
                </Select></div>
              {people.length > 0 ? <div className="space-y-1.5"><Label htmlFor="s-who">Entering for</Label>
                <Select id="s-who" value={shared.employeeId} onChange={(e) => set("employeeId", e.target.value)}><option value="">Myself</option>{people.map((p) => <option key={p.employee_id} value={p.employee_id}>{`${p.name} (${p.employee_number})`}</option>)}</Select></div> : null}
              <div className="space-y-1.5"><Label htmlFor="s-order">Dates written like 03/04/2026 mean</Label>
                <Select id="s-order" value={order} onChange={(e) => setOrder(e.target.value as DateOrder)}><option value="">Ask me</option><option value="dmy">Day / month</option><option value="mdy">Month / day</option></Select></div>
            </div>
            <Button disabled={busy} onClick={() => void preview(buildRows(sheet.rows, mapping, shared, jobs, people, order, crypto.randomUUID()))}>Show the preview</Button>
          </CardContent>
        </Card>
      ) : null}

      {rows ? (
        <Card data-testid="import-preview">
          <CardHeader><CardTitle>3. Receipts and preview</CardTitle></CardHeader>
          <CardContent className="space-y-4">
            <div className="space-y-1.5">
              <Label htmlFor="receipts">Receipts (choose as many as you need)</Label>
              <Input id="receipts" type="file" multiple accept={UPLOAD_ACCEPT} onChange={(e) => {
                const next = new Map(files); const refused: string[] = [];
                for (const f of Array.from(e.target.files ?? [])) { const problem = validateUploadMeta(f); if (problem) refused.push(`${f.name}: ${problem}`); else next.set(fileKeyOf(f.name), f); }
                setFiles(next); setError(refused.length ? refused.join(" ") : null);
                // A row with no file name takes a file whose name is the row number, so plainly numbered receipts need no typing.
                setRows((all) => all!.map((r) => { if (r.receipt) return r; const found = [...next.keys()].find((k) => k.replace(/\.[^.]+$/, "") === String(r.source)); return found ? { ...r, receipt: next.get(found)!.name } : r; }));
              }} />
              <p className="text-sm text-muted-foreground">{UPLOAD_LIMIT_TEXT} {files.size} chosen. Files are matched by the name in the sheet, or by row number (for example 7.pdf).</p>
            </div>
            <p className="text-sm" data-testid="import-counts" aria-live="polite">
              <strong>{ready.length}</strong> ready ({totals(ready)}) · <strong>{pending.length}</strong> need attention ({totals(pending)}) · <strong>{excluded.length}</strong> left out ({totals(excluded)}) · <strong>{accepted.length}</strong> sent ({totals(accepted)})
            </p>
            {check?.failed ? <Alert variant="destructive">Some duplicate checks could not be loaded. Press Check again before sending.</Alert> : null}
            <ul className="divide-y divide-border">
              {rows.map((r) => {
                const sent = isDone(r); const problem = sent ? "" : problemOf(r); const result = results[r.key]; const route = check?.routes[`${r.kind}|${r.projectId}|${r.employeeId}`];
                return (
                  <li key={r.key} className="space-y-2 py-2" data-testid="import-row">
                    <div className="flex flex-wrap items-baseline justify-between gap-2 text-sm">
                      <span className="min-w-0 break-words"><strong>Row {r.source}</strong> · {r.date || "no date"} · {r.currency} {r.amount || "?"} · {r.purpose || "no purpose"} · {r.kind === "internal" ? "Internal" : jobName(r.projectId) || r.job || "job?"}
                        {r.employeeId ? ` · ${people.find((p) => p.employee_id === r.employeeId)?.name ?? ""}` : ""}{route ? ` · goes to ${route}` : ""}</span>
                      {sent ? <Link className="text-accent underline" href={`/reimbursements/${result?.claimId ?? done[r.key]!.claim_id}`}>Sent: open</Link>
                        : <label className="flex min-h-[40px] items-center gap-2"><input type="checkbox" checked={r.include} onChange={(e) => patch(r.key, { include: e.target.checked })} />Include</label>}
                    </div>
                    {!sent && r.include && problem ? <p className="text-sm text-destructive">Needs attention: {problem}</p> : null}
                    {!sent && result?.state === "failed" ? <p className="text-sm text-destructive">{result.text}</p> : null}
                    {result?.state === "sending" ? <p className="text-sm text-muted-foreground">Sending…</p> : null}
                    {!sent && r.include ? (
                      <details open={Boolean(problem)}>
                        <summary className="min-h-[24px] cursor-pointer text-sm">Change this row</summary>
                        <div className="mt-2 grid gap-2 sm:grid-cols-3">
                          <Input aria-label={`Row ${r.source} date`} type="date" max={today} value={r.date} onChange={(e) => patch(r.key, { date: e.target.value })} />
                          <Input aria-label={`Row ${r.source} amount`} type="number" step="0.001" min="0" value={r.amount} onChange={(e) => patch(r.key, { amount: e.target.value })} />
                          <Input aria-label={`Row ${r.source} currency`} maxLength={3} value={r.currency} onChange={(e) => patch(r.key, { currency: e.target.value.toUpperCase() })} />
                          <Input aria-label={`Row ${r.source} purpose`} placeholder="Purpose" value={r.purpose} onChange={(e) => patch(r.key, { purpose: e.target.value })} />
                          <Select aria-label={`Row ${r.source} job`} value={r.kind === "internal" ? "" : r.projectId || "?"} onChange={(e) => patch(r.key, { kind: e.target.value ? "project" : "internal", projectId: e.target.value === "?" ? "" : e.target.value })}>
                            <option value="">Internal company</option><option value="?">Choose the job</option>
                            {jobs.map((j) => <option key={j.project_id} value={j.project_id}>{`${j.reference} · ${j.name}`}</option>)}
                          </Select>
                          <Select aria-label={`Row ${r.source} receipt`} value={fileNames.has(fileKeyOf(r.receipt)) ? fileKeyOf(r.receipt) : ""} onChange={(e) => patch(r.key, { receipt: files.get(e.target.value)?.name ?? "" })}>
                            <option value="">{r.receipt && !fileNames.has(fileKeyOf(r.receipt)) ? `Waiting for ${r.receipt}` : "No receipt file"}</option>
                            {[...files].map(([k, f]) => <option key={k} value={k}>{f.name}</option>)}
                          </Select>
                          <Input aria-label={`Row ${r.source} reason for no receipt`} placeholder="No receipt? Why" value={r.reason} onChange={(e) => patch(r.key, { reason: e.target.value })} />
                          {needsReason(r) ? <Input aria-label={`Row ${r.source} why separate`} placeholder="Why this is a separate cost" value={r.duplicateReason} onChange={(e) => patch(r.key, { duplicateReason: e.target.value })} /> : null}
                        </div>
                      </details>
                    ) : null}
                  </li>
                );
              })}
            </ul>
            <div className="flex flex-wrap gap-2">
              <Button disabled={busy || ready.length === 0 || !check || check.failed} onClick={() => void send()}>{busy ? "Working…" : `Send ${ready.length} expense${ready.length === 1 ? "" : "s"}`}</Button>
              <Button variant="outline" disabled={busy} onClick={() => void preview(rows)}>Check again</Button>
            </div>
          </CardContent>
        </Card>
      ) : null}
    </div>
  );
}
