"use client";

import { useRef, useState } from "react";
import { attachProof, expenseAction, prepareExpenseReceipt, type ExpenseActionName } from "@/lib/actions/expenses";
import { uploadChosenFile } from "@/lib/hr-upload-client";
import { UPLOAD_ACCEPT } from "@/lib/upload-rules";
import { money, type ExpenseDetail, type ExpenseJob } from "@/lib/expenses/data";
import { formatAmount, sumMoney } from "@/lib/expenses/money";
import { Alert } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Select } from "@/components/ui/select";

type Run = (name: ExpenseActionName, args: Record<string, unknown>) => Promise<boolean>;
const Field = ({ id, label, ...props }: { id: string; label: string } & React.InputHTMLAttributes<HTMLInputElement>) => (
  <div className="space-y-1.5"><Label htmlFor={id}>{label}</Label><Input id={id} name={id} {...props} /></div>
);
const values = (form: HTMLFormElement) => Object.fromEntries([...new FormData(form).entries()].map(([k, v]) => [k, String(v).trim()])) as Record<string, string>;

/** Only the actions this person can take now. The database checks each one again when it is pressed. */
export function ExpenseActions({ x, jobs, covers, today, bankReversalOnly = null }: { x: ExpenseDetail; jobs: ExpenseJob[]; covers: { user_id: string; name: string }[]; today: string; bankReversalOnly?: string | null }) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [reason, setReason] = useState("");
  // a reason typed for a resolution that was refused stays readable when the action no longer applies and its form is gone
  const [unsent, setUnsent] = useState("");
  const [parts, setParts] = useState(() => (x.allocations.length > 1 ? x.allocations.map((a) => ({ project: a.project_id ?? "", amount: String(a.amount), covers: a.covers ?? "" })) : [{ project: x.project_id ?? "", amount: "", covers: "" }, { project: "", amount: "", covers: "" }]));
  const submissions = useRef<Record<string, string>>({});
  const base = { p_claim: x.claim_id, p_version: x.version };
  const run: Run = async (name, args) => {
    setBusy(true); setError(null);
    try {
      const result = await expenseAction(name, args, x.claim_id);
      if (result.error) setError(result.error);
      return !result.error;
    } catch {
      setError("We couldn't confirm the change. Refresh to check the status.");
      return false;
    } finally { setBusy(false); }
  };
  /** Upload, then record: the same submission id is reused on a retry, so a lost answer never stores the proof twice. */
  async function withFile(form: HTMLFormElement, kind: "pay" | "evidence", rest: Record<string, string | number>) {
    const file = (form.elements.namedItem("proof") as HTMLInputElement).files?.[0] ?? null;
    if (!file) { setError("Attach the file first."); return; }
    setBusy(true); setError(null);
    const key = `${kind}:${file.name}:${file.size}:${file.lastModified}`;
    submissions.current[key] ||= crypto.randomUUID();
    let evidence = { attemptId: "" as string | null, sha256: "" };
    const problem = await uploadChosenFile(file, (d) => prepareExpenseReceipt({ submissionId: submissions.current[key]!, ...d }), () => { submissions.current[key] = crypto.randomUUID(); }, (e) => { evidence = e; }, kind === "pay" ? "Record it" : "Add evidence");
    if (problem) { setError(problem); setBusy(false); return; }
    try {
      const result = await attachProof({ kind, claimId: x.claim_id, ...rest, receipt: { submissionId: submissions.current[key]!, name: file.name, type: file.type, size: file.size, attemptId: evidence.attemptId ?? "", sha256: evidence.sha256 } } as Parameters<typeof attachProof>[0]);
      if (result.error) setError(result.error); else form.reset();
      if (result.startAgain) submissions.current[key] = "";
    } catch {
      setError("We couldn't confirm the change. Refresh to check the status before trying again.");
    }
    setBusy(false);
  }
  const needReason = () => { if (reason.trim().length >= 3) return false; setError("Give the reason first."); return true; };
  const needsBudget = x.allocations.some((a) => ["no_budget", "not_approved", "over"].includes(a.budget ?? ""));
  const reasonBox = <Field id="reason" label="Reason (needed to return or reject)" value={reason} onChange={(e) => setReason(e.target.value)} maxLength={500} />;
  const decide = (fn: "review" | "finance", decision: "return" | "reject") => { if (!needReason()) void run(fn, fn === "review" ? { ...base, p_decision: decision, p_reason: reason } : { ...base, p_decision: decision, p: { reason } }); };

  return (
    <div className="space-y-5" data-testid="expense-actions">
      {error ? <Alert variant="destructive" role="alert">{error}</Alert> : null}

      {x.can.confirm ? (
        <section className="space-y-2">
          <p className="text-sm">Check the amount, date and receipt. Confirm only if you paid this yourself.</p>
          <Button disabled={busy} onClick={() => void run("confirm", { ...base, p_accept: true })}>Confirm, I paid this</Button>
          <Field id="notMine" label="Something is wrong" value={reason} onChange={(e) => setReason(e.target.value)} />
          <Button variant="outline" disabled={busy} onClick={() => { if (!needReason()) void run("confirm", { ...base, p_accept: false, p_note: reason }); }}>Send back</Button>
        </section>
      ) : null}
      {x.can.confirm_offline ? (
        <form className="space-y-2" onSubmit={(e) => { e.preventDefault(); void run("confirmOffline", { ...base, p_how: values(e.currentTarget).how }); }}>
          <p className="text-sm">The person who paid cannot sign in. Check the amount, date and receipt shown here with them, then record it. Do not record it without their answer.</p>
          <Field id="how" label="How and when did they confirm?" required minLength={10} />
          <Button type="submit" variant="outline" disabled={busy}>Record their confirmation</Button>
        </form>
      ) : null}

      {!x.can.resolve && unsent && error ? <p className="break-words text-sm" data-testid="unsent-reason">Your reason was not recorded: “{unsent}”</p> : null}

      {x.can.resolve ? (
        <form className="space-y-2" data-testid="resolve-expense" onSubmit={(e) => { e.preventDefault(); if (!needReason()) { setUnsent(reason); void run("resolveStranded", { ...base, p_reason: reason }); } }}>
          <h3 className="text-sm font-semibold">Resolve expense</h3>
          <p className="text-sm">{x.date_problem} Neither the person who paid nor whoever entered it can act. Rejecting keeps the expense, its receipt and its history, and pays nothing. If the recorded dates are wrong, do not reject it: ask HR to correct them first.</p>
          <Field id="resolveReason" label="Reason for rejecting" value={reason} onChange={(e) => setReason(e.target.value)} maxLength={500} />
          <Button type="submit" variant="outline" disabled={busy}>Reject expense</Button>
        </form>
      ) : null}

      {x.can.review ? (
        <section className="space-y-2">
          <Button disabled={busy} onClick={() => void run("review", { ...base, p_decision: "approve" })}>Approve purpose</Button>
          {reasonBox}
          <div className="flex flex-wrap gap-2">
            <Button variant="outline" disabled={busy} onClick={() => decide("review", "return")}>Return to fix</Button>
            <Button variant="outline" disabled={busy} onClick={() => decide("review", "reject")}>Reject</Button>
          </div>
        </section>
      ) : null}

      {x.can.route_job ? (
        <form className="space-y-2" onSubmit={(e) => { e.preventDefault(); const v = values(e.currentTarget); void run("routeJob", { p_claim: x.claim_id, p_project: v.project, p_reason: v.how }); }}>
          <p className="text-sm">The claimant wrote: <strong>{x.job_reference}</strong></p>
          <div className="space-y-1.5"><Label htmlFor="project">Project</Label><Select id="project" name="project" required><option value="">Choose</option>{jobs.map((j) => <option key={j.project_id} value={j.project_id}>{`${j.reference} · ${j.name}`}</option>)}</Select></div>
          <Field id="how" label="How you identified it" required />
          <Button type="submit" disabled={busy}>Send to the project manager</Button>
        </form>
      ) : null}

      {x.can.clear ? (
        <form className="space-y-3" onSubmit={(e) => {
          e.preventDefault();
          const v = values(e.currentTarget);
          const p: Record<string, string | boolean> = {};
          for (const k of ["receipt_exception_note", "late_note", "budget_note", "match_note"]) if (v[k]) p[k] = v[k]!;
          void run("finance", { ...base, p_decision: "approve", p });
        }}>
          {!x.has_receipt ? <Field id="receipt_exception_note" label={`No receipt: ${x.missing_receipt_reason ?? "no reason given"}. Why is it accepted?`} /> : null}
          {x.late_days ? <Field id="late_note" label={`Sent ${x.late_days} days after the expense date. Your review`} /> : null}
          {needsBudget && !x.founder_done ? (<>
            <p className="text-sm">Outside the approved budget. No over-budget limit is set for Finance, so this goes to an authorised approver and stays pending until they decide.</p>
            <Field id="budget_note" label="Note for the approver (optional)" />
          </>) : null}
          {x.duplicates > 0 || x.actual_match ? <Field id="match_note" label={`${x.duplicates > 0 ? `${x.duplicates} similar expense(s) exist.` : ""}${x.actual_match ? " The project’s final expenses already show a payment of this amount by this person." : ""} Why is this a separate cost?`.trim()} /> : null}
          <Button type="submit" disabled={busy}>{needsBudget && !x.founder_done ? "Send for an exception decision" : "Clear for payment"}</Button>
          {reasonBox}
          <div className="flex flex-wrap gap-2">
            <Button type="button" variant="outline" disabled={busy} onClick={() => decide("finance", "return")}>Return to fix</Button>
            <Button type="button" variant="outline" disabled={busy} onClick={() => decide("finance", "reject")}>Reject</Button>
          </div>
        </form>
      ) : null}

      {x.can.founder ? (
        <section className="space-y-2">
          <Button disabled={busy} onClick={() => void run("founder", { ...base, p_approve: true, p_reason: reason })}>Authorise the exception</Button>
          {reasonBox}
          <Button variant="outline" disabled={busy} onClick={() => { if (!needReason()) void run("founder", { ...base, p_approve: false, p_reason: reason }); }}>Refuse</Button>
        </section>
      ) : null}

      {x.can.convert && x.currency !== x.company_currency ? (
        <details><summary className="min-h-[24px] cursor-pointer text-sm font-medium">{x.fx ? "Change" : "Record"} the conversion to {x.company_currency}</summary>
          <form className="mt-2 space-y-2" onSubmit={(e) => { e.preventDefault(); const v = values(e.currentTarget); void run("convert", { ...base, p_rate: Number(v.rate), p_source: v.source, p_date: v.rateDate }); }}>
            <Field id="rate" label={`1 ${x.currency} in ${x.company_currency}`} type="number" step="0.000001" min="0" required />
            <Field id="source" label="Source (card or bank statement, or published rate)" required />
            <Field id="rateDate" label="Rate date" type="date" max={today} required />
            <Button type="submit" variant="outline" disabled={busy}>Save conversion</Button>
          </form>
        </details>
      ) : null}
      {x.can.convert ? x.allocations.filter((a) => a.budget === "needs_project_rate" || a.project_amount != null).map((a) => {
        const form = (
          <form className="mt-2 space-y-2" onSubmit={(e) => { e.preventDefault(); const v = values(e.currentTarget); void run("convert", { ...base, p_rate: Number(v[`prate${a.seq}`]), p_source: v[`psource${a.seq}`], p_date: v[`pdate${a.seq}`], p_seq: a.seq }); }}>
            <p className="text-sm">{a.job}: {a.project_amount == null ? "record" : "correct"} the rate into the project&apos;s currency for {money(x.currency, a.amount)}.</p>
            <Field id={`prate${a.seq}`} label="Rate" type="number" step="0.000001" min="0" required /><Field id={`psource${a.seq}`} label="Source" required /><Field id={`pdate${a.seq}`} label="Rate date" type="date" max={today} required />
            <Button type="submit" variant="outline" disabled={busy}>Save project rate</Button>
          </form>
        );
        return a.project_amount == null ? <div key={a.seq}>{form}</div> : <details key={a.seq}><summary className="min-h-[24px] cursor-pointer text-sm font-medium">Change the project rate: {a.job}</summary>{form}</details>;
      }) : null}
      {x.can.convert && x.can.clear && (x.currency !== x.company_currency || x.allocations.some((a) => a.budget === "needs_project_rate" || a.project_amount != null)) ? <p className="text-sm text-muted-foreground">Recording or changing a rate or the split prepares the case: whoever does it cannot give the final clearance.</p> : null}

      {x.can.split ? (
        <details><summary className="min-h-[24px] cursor-pointer text-sm font-medium">Split across jobs and overhead</summary>
          <form className="mt-2 space-y-2" onSubmit={(e) => { e.preventDefault(); void run("split", { ...base, p_parts: parts.filter((p) => p.amount).map((p) => ({ project_id: p.project || null, amount: Number(p.amount), covers: p.covers })) }); }}>
            {parts.map((p, i) => (
              <div key={i} className="flex flex-wrap gap-2">
                <Select aria-label={`Part ${i + 1} job`} value={p.project} onChange={(e) => setParts(parts.map((q, j) => (j === i ? { ...q, project: e.target.value } : q)))} className="min-w-0 flex-1">
                  <option value="">Company overhead</option>
                  {jobs.map((j) => <option key={j.project_id} value={j.project_id}>{`${j.reference} · ${j.name}`}</option>)}
                </Select>
                <Input aria-label={`Part ${i + 1} amount`} type="number" step="0.001" min="0" value={p.amount} onChange={(e) => setParts(parts.map((q, j) => (j === i ? { ...q, amount: e.target.value } : q)))} className="w-32" />
                <Input aria-label={`Part ${i + 1} covers`} placeholder="What this part covers on the receipt" maxLength={200} value={p.covers} onChange={(e) => setParts(parts.map((q, j) => (j === i ? { ...q, covers: e.target.value } : q)))} className="w-full" />
              </div>
            ))}
            <p className="text-sm text-muted-foreground">Total {formatAmount(x.currency, sumMoney(x.currency, parts.map((p) => p.amount)))} of {money(x.currency, x.amount)}</p>
            <div className="flex flex-wrap gap-2">
              <Button type="button" variant="outline" onClick={() => setParts([...parts, { project: "", amount: "", covers: "" }])}>Add a part</Button>
              <Button type="submit" variant="outline" disabled={busy}>Save split</Button>
            </div>
          </form>
        </details>
      ) : null}

      {x.can.pay ? (
        <details><summary className="min-h-[24px] cursor-pointer text-sm font-medium">Record a direct reimbursement</summary>
          <form className="mt-2 space-y-2" onSubmit={(e) => { e.preventDefault(); const v = values(e.currentTarget); void withFile(e.currentTarget, "pay", { paidOn: v.paidOn!, amount: Number(x.payable_amount), currency: x.payable_currency, reference: v.reference! }); }}>
            <p className="text-sm text-muted-foreground">This records a payment made outside the app. It sends no money, and keeps the expense off payroll.</p>
            <p className="text-sm">{x.payable_currency} {x.payable_amount} to {x.claimant}</p>
            <Field id="paidOn" label="Date paid" type="date" max={today} required />
            <Field id="reference" label="Bank or payment reference" required minLength={3} />
            <div className="space-y-1.5"><Label htmlFor="proof">Proof of payment (not the purchase receipt)</Label><Input id="proof" name="proof" type="file" accept={UPLOAD_ACCEPT} required /></div>
            <Button type="submit" variant="outline" disabled={busy}>Record it</Button>
          </form>
        </details>
      ) : null}
      {x.can.reverse_payment ? x.payments.filter((p) => !p.reversed_at && p.id !== bankReversalOnly).map((p) => (
        <div key={p.id} className="space-y-2">{reasonBox}<Button variant="outline" disabled={busy} onClick={() => { if (!needReason()) void run("reversePayment", { p_payment: p.id, p_reason: reason }); }}>Reverse the payment record {p.reference}</Button></div>
      )) : null}

      {x.can.add_evidence ? (
        <details><summary className="min-h-[24px] cursor-pointer text-sm font-medium">Add new evidence</summary>
          <form className="mt-2 space-y-2" onSubmit={(e) => { e.preventDefault(); const v = values(e.currentTarget); void withFile(e.currentTarget, "evidence", { note: v.note! }); }}>
            <p className="text-sm text-muted-foreground">Finance reviews it. The cleared amount, and anything already paid or on payroll, does not change by itself.</p>
            <Field id="note" label="What does it show?" required minLength={3} maxLength={500} />
            <div className="space-y-1.5"><Label htmlFor="proof">File</Label><Input id="proof" name="proof" type="file" accept={UPLOAD_ACCEPT} required /></div>
            <Button type="submit" variant="outline" disabled={busy}>Add evidence</Button>
          </form>
        </details>
      ) : null}
      {x.can.resolve_evidence ? x.evidence.filter((v) => !v.resolved_at).map((v) => (
        <form key={v.id} className="space-y-2" onSubmit={(e) => { e.preventDefault(); void run("resolveEvidence", { p_evidence: v.id, p_outcome: values(e.currentTarget).outcome }); }}>
          <Field id="outcome" label={`Your decision on: ${v.note}`} required minLength={3} maxLength={500} />
          <Button type="submit" variant="outline" disabled={busy}>Record the review</Button>
        </form>
      )) : null}

      {x.can.original ? <Button variant="outline" disabled={busy} onClick={() => void run("original", { p_claim: x.claim_id })}>{x.original_required ? "Paper original received and checked" : "Record that a paper original was received"}</Button> : null}

      {x.can.cover ? (
        <details><summary className="min-h-[24px] cursor-pointer text-sm font-medium">{x.stage === "waiting_review" ? "Name a cover reviewer" : "Authorise Finance cover (global CEO or CTO)"}</summary>
          <form className="mt-2 space-y-2" onSubmit={(e) => { e.preventDefault(); const v = values(e.currentTarget); void run("cover", { p_claim: x.claim_id, p_user: v.user || null, p_reason: v.why, p_until: v.until || null }); }}>
            {x.stage !== "waiting_review" ? <Field id="until" label="Cover applies until (this expense only)" type="date" min={today} /> : null}
            <div className="space-y-1.5"><Label htmlFor="user">Cover</Label><Select id="user" name="user"><option value="">No cover (remove)</option>{covers.map((c) => <option key={c.user_id} value={c.user_id}>{c.name}</option>)}</Select></div>
            <Field id="why" label="Why" required minLength={3} />
            <Button type="submit" variant="outline" disabled={busy}>Save</Button>
          </form>
        </details>
      ) : null}
      {x.can.reopen ? (<div className="space-y-2">{reasonBox}<Button variant="outline" disabled={busy} onClick={() => { if (!needReason()) void run("reopen", { p_claim: x.claim_id, p_reason: reason }); }}>Reopen for review</Button></div>) : null}
      {x.can.withdraw ? <Button variant="outline" disabled={busy} onClick={() => { if (window.confirm("Withdraw this expense? Its record is kept.")) void run("withdraw", { p_claim: x.claim_id }); }}>Withdraw</Button> : null}
    </div>
  );
}
