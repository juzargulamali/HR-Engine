"use client";

import Link from "next/link";
import { getWriteState, lostSave, useLostSave, type LostSave } from "@/lib/pwa/write-tracker";
import { useEffect, useMemo, useRef, useState } from "react";
import { findColleague, jobsOn, prepareExpenseReceipt, routePreview, saveExpense, type ExpenseInput } from "@/lib/actions/expenses";
import { uploadChosenFile } from "@/lib/hr-upload-client";
import { UPLOAD_ACCEPT, UPLOAD_LIMIT_TEXT } from "@/lib/upload-rules";
import type { Colleague, ExpenseJob } from "@/lib/expenses/data";
import { Alert } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Select } from "@/components/ui/select";

export type ExpenseInitial = {
  claimId: string | null; version: number | null; kind: "project" | "internal"; projectId: string | null; jobReference: string | null; expenseDate: string; amount: number;
  currency: string; purpose: string; category: string; paidBy: string; missingReceiptReason: string; hasReceipt: boolean;
  /** Whose expense a saved or linked one is. It is never changed from this form. */
  claimant?: string; delegated?: boolean;
};

type Props = { jobs: ExpenseJob[] | null; colleagues?: Colleague[]; canFindOthers?: boolean; defaultCurrency: string; today: string; projectId?: string | null; initial?: ExpenseInitial; linkedClaimId?: string };

/** One compact form for one receipt. Project or Internal company, the receipt, date, amount and what it was for; everything else stays behind "More options". */
export function ExpenseForm({ jobs: todaysJobs, colleagues = [], canFindOthers = false, defaultCurrency, today, projectId = null, initial, linkedClaimId }: Props) {
  const [kind, setKind] = useState<"project" | "internal">(initial?.kind ?? (projectId ? "project" : "internal"));
  const [job, setJob] = useState(initial?.projectId ?? projectId ?? "");
  const [search, setSearch] = useState("");
  const [unlisted, setUnlisted] = useState(Boolean(initial?.jobReference && !initial.projectId));
  const [forWhom, setForWhom] = useState("");
  const [exact, setExact] = useState("");
  const [found, setFound] = useState<Colleague[]>([]);
  const [findNote, setFindNote] = useState<string | null>(null);
  const [finding, setFinding] = useState(false);
  // Only the latest search may answer: any other choice, a changed query or a new entry drops it.
  const search_ = useRef(0);
  // Once a draft exists, or may exist after a lost answer, it belongs to the person it was sent for. They cannot be changed here.
  const [held, setHeld] = useState<{ claimId: string | null; name: string } | null>(null);
  const people = [...colleagues, ...found.filter((f) => !colleagues.some((c) => c.employee_id === f.employee_id))];
  const [next, setNext] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  // An attachment cut off on its way up is this form's own loss: the message here is the one status, unless the page-wide check could not complete.
  const [lostUpload, setLostUpload] = useState<LostSave | null>(null);
  useLostSave(lostUpload, (phase) => phase !== "elsewhere");
  const [duplicate, setDuplicate] = useState(false);
  // the saved expense no longer matches this screen: what was typed stays, and the saved one opens beside it
  const [conflict, setConflict] = useState<string | null>(null);
  const [done, setDone] = useState<{ claimId: string; next: string | null } | null>(null);
  // The same keys are sent on every retry of this expense, so a lost answer never creates a second one. A new expense gets new ones.
  const keys = useRef({ clientKey: "", submissionId: "", claimId: initial?.claimId ?? null, version: initial?.version ?? null, receiptPath: null as string | null, uploaded: "" });
  const fileRef = useRef<HTMLInputElement>(null);
  const [form, setForm] = useState(0);
  // The jobs that can be used depend on the date of the cost and on who it is for: an ended assignment still counts for an earlier day.
  const [date, setDate] = useState(initial?.expenseDate ?? today);
  const [dated, setDated] = useState<{ key: string; jobs: ExpenseJob[] | null } | null>(null);
  const datedKey = `${date}|${forWhom}`;
  const firstKey = useRef(`${initial?.expenseDate ?? today}|`);
  useEffect(() => {
    if (kind !== "project" || datedKey === firstKey.current || !/^\d{4}-\d{2}-\d{2}\|/.test(datedKey)) return;
    let live = true;
    void jobsOn(date, forWhom || null).then((v) => { if (live) setDated({ key: datedKey, jobs: v }); }).catch(() => { if (live) setDated({ key: datedKey, jobs: null }); });
    return () => { live = false; };
  }, [kind, datedKey, date, forWhom]);
  const jobs = dated?.key === datedKey ? dated.jobs : todaysJobs;

  const shown = useMemo(() => {
    const q = search.trim().toLowerCase();
    return (jobs ?? []).filter((j) => !q || `${j.reference} ${j.name} ${j.pm_name ?? ""}`.toLowerCase().includes(q) || j.project_id === job);
  }, [jobs, search, job]);

  useEffect(() => {
    let live = true;
    const ask = kind === "internal" || job || unlisted;
    void (ask ? routePreview(kind, kind === "project" && !unlisted ? job || null : null, forWhom || null) : Promise.resolve(null)).then((v) => { if (live) setNext(v); }).catch(() => { if (live) setNext(null); });
    return () => { live = false; };
  }, [kind, job, unlisted, forWhom]);

  function dropSearch() { search_.current++; setFinding(false); setFindNote(null); }
  /** Back to a blank entry for Myself with new keys, so nothing (the person, the file, the keys) carries over from the one before. */
  function newEntry() {
    dropSearch(); setForWhom(""); setExact(""); setFound([]); setHeld(null); setConflict(null); setDate(today);
    keys.current = { clientKey: "", submissionId: "", claimId: null, version: null, receiptPath: null, uploaded: "" }; setForm((n) => n + 1);
  }

  async function find() {
    if (finding || !exact.trim()) return;
    const asked = ++search_.current;
    setFinding(true); setFindNote(null);
    const result = await findColleague(exact).catch(() => null);
    if (asked !== search_.current) return;
    setFinding(false);
    if (result === null) { setFindNote("The search could not be made. Try Find again."); return; }
    if (result.length === 0) { setFindNote("Nobody you can enter for has exactly that name or employee number."); return; }
    setFound((f) => [...f.filter((x) => !result.some((r) => r.employee_id === x.employee_id)), ...result]);
    if (result.length === 1) { setForWhom(result[0]!.employee_id); setFindNote(`Entering for ${result[0]!.name}.`); }
    else setFindNote("More than one person matches. Choose one under Entering for.");
  }

  async function submit(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (busy || finding) return;
    const sentFor = forWhom ? people.find((c) => c.employee_id === forWhom)?.name ?? "the person chosen" : "yourself";
    const hold = (claimId: string | null) => { if (!initial) setHeld((h) => ({ claimId: claimId ?? h?.claimId ?? null, name: h?.name ?? sentFor })); };
    const data = new FormData(event.currentTarget);
    const text = (n: string) => String(data.get(n) ?? "").trim();
    setBusy(true); setError(null); setDone(null); setLostUpload(null);
    keys.current.clientKey ||= crypto.randomUUID();
    keys.current.submissionId ||= crypto.randomUUID();
    let receipt: ExpenseInput["receipt"] = null;
    const file = fileRef.current?.files?.[0] ?? null;
    if (file && keys.current.uploaded !== `${file.name}:${file.size}`) {
      let evidence = { attemptId: "" as string | null, sha256: "" };
      const before = getWriteState().holdId;
      const problem = await uploadChosenFile(file, (declared) => prepareExpenseReceipt({ submissionId: keys.current.submissionId, ...declared }), () => { keys.current.submissionId = crypto.randomUUID(); }, (e) => { evidence = e; }, "Submit");
      // The file goes up before anything is saved, so what happened to the expense is known: a draft already saved, or nothing yet. An unanswered earlier save says neither.
      if (problem) { if (getWriteState().holdId > before) setLostUpload(lostSave("your file", before)); setError(`${problem}${keys.current.claimId ? " Your saved draft is unchanged." : held ? "" : " Your expense hasn’t been saved yet."}`); setBusy(false); return; }
      receipt = { submissionId: keys.current.submissionId, name: file.name, type: file.type, size: file.size, attemptId: evidence.attemptId ?? "", sha256: evidence.sha256 };
    }
    let result;
    try {
      result = await saveExpense({
        claimId: keys.current.claimId, version: keys.current.version, clientKey: keys.current.clientKey, employeeId: forWhom || null, kind,
        projectId: kind === "project" && !unlisted ? job || null : null, jobReference: kind === "project" && unlisted ? text("jobReference") : null,
        expenseDate: text("expenseDate"), amount: Number(text("amount")), currency: text("currency").toUpperCase(), purpose: text("purpose"), category: text("category") || "other",
        paidBy: (text("paidBy") || "employee") as "employee", missingReceiptReason: text("missingReceiptReason"), originalRequired: data.get("originalRequired") === "on",
        duplicateReason: text("duplicateReason") || undefined, receipt, receiptPath: keys.current.receiptPath, linkedClaimId: linkedClaimId ?? null,
      });
    } catch {
      hold(null);
      setError("We couldn't confirm the change. Press Submit again: it will not be entered twice."); setBusy(false); return;
    }
    setBusy(false);
    keys.current.claimId = result.claimId; keys.current.version = result.version;
    setConflict(result.conflict ?? null);
    if (result.conflict && !initial) setHeld({ claimId: result.conflict, name: held?.name ?? sentFor });
    if (result.receiptPath && file) { keys.current.receiptPath = result.receiptPath; keys.current.uploaded = `${file.name}:${file.size}`; }
    if (result.startAgain) keys.current.submissionId = "";
    if (result.error) {
      if (result.claimId || result.uncertain) hold(result.claimId);
      setError(result.error); setDuplicate(Boolean(result.duplicate)); return;
    }
    setDone({ claimId: result.claimId!, next });
    setDuplicate(false);
    if (!initial) newEntry();
  }

  return (
    <div className="space-y-3">
      {done ? (
        <Alert data-testid="expense-sent">
          Sent.{done.next ? ` Next: ${done.next}.` : ""} <Link href={`/reimbursements/${done.claimId}`} className="font-medium underline">Open this expense</Link>
        </Alert>
      ) : null}
      <form key={form} onSubmit={submit} className="space-y-4" data-testid="expense-form">
        <fieldset className="flex flex-wrap gap-4">
          <legend className="sr-only">Project or internal company cost</legend>
          {(["internal", "project"] as const).map((k) => (
            <label key={k} className="flex min-h-[40px] items-center gap-2 text-sm font-medium">
              <input type="radio" name="kind" value={k} checked={kind === k} onChange={() => setKind(k)} />
              {k === "internal" ? "Internal company" : "Project"}
            </label>
          ))}
        </fieldset>
        {kind === "project" ? (
          <div className="space-y-1.5">
            {jobs === null ? <Alert variant="destructive">Your jobs could not be loaded. Reload the page.</Alert> : null}
            {!unlisted ? (<>
              <Label htmlFor="job">Job</Label>
              {(jobs?.length ?? 0) > 8 ? <Input aria-label="Search jobs by name, code or project manager" placeholder="Search name, code or PM" value={search} onChange={(e) => setSearch(e.target.value)} /> : null}
              <Select id="job" value={job} onChange={(e) => setJob(e.target.value)} required>
                <option value="">Choose the job</option>
                {shown.map((j) => <option key={j.project_id} value={j.project_id}>{`${j.reference} · ${j.name}${j.pm_name ? ` (PM ${j.pm_name})` : ""}`}</option>)}
              </Select>
              {job ? <p className="text-sm text-muted-foreground">Project manager: {(jobs ?? []).find((j) => j.project_id === job)?.pm_name ?? "not recorded"}</p> : null}
            </>) : (<>
              <Label htmlFor="jobReference">Job name or reference you were given</Label>
              <Input id="jobReference" name="jobReference" defaultValue={initial?.jobReference ?? ""} required minLength={3} maxLength={200} />
            </>)}
            <label className="flex min-h-[40px] items-center gap-2 text-sm"><input type="checkbox" checked={unlisted} onChange={(e) => setUnlisted(e.target.checked)} />The job is not listed</label>
          </div>
        ) : null}

        <div className="space-y-1.5">
          <Label htmlFor="receipt">{initial?.hasReceipt ? "Replace receipt (the one you sent is kept)" : "Receipt"}</Label>
          <Input ref={fileRef} id="receipt" type="file" accept={UPLOAD_ACCEPT} />
          <p className="text-sm text-muted-foreground">{UPLOAD_LIMIT_TEXT}</p>
        </div>
        <div className="grid gap-4 sm:grid-cols-3">
          <div className="space-y-1.5"><Label htmlFor="expenseDate">Date</Label><Input id="expenseDate" name="expenseDate" type="date" max={today} value={date} onChange={(e) => setDate(e.target.value)} required /></div>
          <div className="space-y-1.5"><Label htmlFor="amount">Amount</Label><Input id="amount" name="amount" type="number" inputMode="decimal" step="0.001" min="0.001" defaultValue={initial?.amount} required /></div>
          <div className="space-y-1.5"><Label htmlFor="currency">Currency</Label><Input id="currency" name="currency" maxLength={3} defaultValue={initial?.currency ?? defaultCurrency} required /></div>
        </div>
        <div className="space-y-1.5"><Label htmlFor="purpose">What was it for?</Label><Input id="purpose" name="purpose" defaultValue={initial?.purpose} maxLength={500} required /></div>

        <details className="rounded-md border border-border p-3">
          <summary className="min-h-[24px] cursor-pointer text-sm font-medium">More options: no receipt, company card, someone else&apos;s expense</summary>
          <div className="mt-3 space-y-4">
            <div className="space-y-1.5"><Label htmlFor="missingReceiptReason">No receipt? Say why</Label><Input id="missingReceiptReason" name="missingReceiptReason" defaultValue={initial?.missingReceiptReason} maxLength={500} /></div>
            <div className="grid gap-4 sm:grid-cols-2">
              <div className="space-y-1.5">
                <Label htmlFor="paidBy">Who paid?</Label>
                <Select id="paidBy" name="paidBy" defaultValue={initial?.paidBy ?? "employee"}>
                  <option value="employee">{initial?.delegated ? `${initial.claimant}, with their own money` : forWhom ? "That person, with their own money" : "I did, with my own money"}</option>
                  <option value="company_card">Company card</option>
                  <option value="company_bill">Company bill or supplier invoice</option>
                  <option value="advance">Cash advance</option>
                </Select>
              </div>
              <div className="space-y-1.5"><Label htmlFor="category">Category</Label><Input id="category" name="category" placeholder="travel, meals, materials" defaultValue={initial?.category} maxLength={60} /></div>
            </div>
            {!initial && (people.length > 0 || canFindOthers) ? (
              <div className="space-y-1.5">
                <Label htmlFor="forWhom">Entering for</Label>
                <Select id="forWhom" value={forWhom} disabled={busy || Boolean(held)} onChange={(e) => { dropSearch(); setForWhom(e.target.value); }}>
                  <option value="">Myself</option>
                  {people.map((c) => <option key={c.employee_id} value={c.employee_id}>{`${c.name} (${c.employee_number})`}</option>)}
                </Select>
                {forWhom ? <p className="text-sm text-muted-foreground">If they paid with their own money, they confirm it before Finance sees it. If they have left and cannot sign in, you record how they confirmed. If you paid, leave this as Myself.</p> : null}
                {canFindOthers && !held ? (<>
                  <Label htmlFor="findPerson">Not in the list, or they have left? Exact name or employee number</Label>
                  <div className="flex flex-wrap gap-2">
                    <Input id="findPerson" className="min-h-[40px] min-w-0 flex-1" value={exact} maxLength={200} disabled={busy} onChange={(e) => { dropSearch(); setExact(e.target.value); }} onKeyDown={(e) => { if (e.key === "Enter") { e.preventDefault(); void find(); } }} />
                    <Button type="button" variant="outline" className="min-h-[40px]" disabled={busy || finding || !exact.trim()} onClick={() => void find()}>{finding ? "Finding…" : "Find"}</Button>
                  </div>
                  {findNote ? <p className="text-sm text-muted-foreground" role="status">{findNote}</p> : null}
                </>) : null}
              </div>
            ) : null}
            <label className="flex min-h-[40px] items-center gap-2 text-sm"><input type="checkbox" name="originalRequired" />The paper original must be handed in</label>
          </div>
        </details>

        {initial?.claimant ? <p className="text-sm" data-testid="expense-claimant">This expense is for <strong>{initial.claimant}</strong>. It cannot be moved to someone else.</p> : null}
        {conflict ? (
          <Alert data-testid="expense-conflict">
            <p>What you typed is still here. Open the saved expense to see what it holds now before you send anything again.</p>
            <div className="mt-2 flex flex-wrap items-center gap-3">
              <a href={`/reimbursements/${conflict}`} target="_blank" rel="noopener" className="inline-flex min-h-[40px] items-center font-medium underline">Open the saved expense (new tab)</a>
              {held ? <Button type="button" variant="outline" className="min-h-[40px]" disabled={busy} onClick={() => { newEntry(); setError(null); setDuplicate(false); }}>Start a separate entry</Button> : null}
            </div>
          </Alert>
        ) : held ? (
          <Alert data-testid="expense-held">
            <p>{held.claimId ? (held.name === "yourself" ? "Your draft is saved." : <>Saved as a draft for <strong>{held.name}</strong>. It stays theirs.</>) : <>This may have been saved for <strong>{held.name}</strong>. Submit finishes it for them, or check My expenses.</>}</p>
            <div className="mt-2 flex flex-wrap items-center gap-3">
              {held.claimId ? <Link href={`/reimbursements/${held.claimId}`} className="inline-flex min-h-[40px] items-center font-medium underline">Open the saved draft</Link> : null}
              <Button type="button" variant="outline" className="min-h-[40px]" disabled={busy} onClick={() => { newEntry(); setError(null); setDuplicate(false); }}>Start a separate entry</Button>
            </div>
          </Alert>
        ) : null}
        {duplicate ? <div className="space-y-1.5"><Label htmlFor="duplicateReason">If this is a separate purchase, say why</Label><Input id="duplicateReason" name="duplicateReason" minLength={3} maxLength={500} /></div> : null}
        {error ? <Alert variant="destructive" role="alert">{error}</Alert> : null}
        {next ? <p className="text-sm text-muted-foreground" data-testid="goes-to">Goes to: {next}.</p> : null}
        <Button type="submit" disabled={busy || finding} className="min-h-[40px]">{busy ? "Sending…" : "Submit"}</Button>
      </form>
    </div>
  );
}
