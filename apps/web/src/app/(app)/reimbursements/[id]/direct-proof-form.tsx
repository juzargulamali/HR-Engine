"use client";

import { useRef, useState } from "react";
import { attachDirectProof, prepareExpenseReceipt } from "@/lib/actions/expenses";
import { uploadChosenFile } from "@/lib/hr-upload-client";
import { UPLOAD_ACCEPT } from "@/lib/upload-rules";
import { Alert } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";

/** Proof of a payment made outside the app. The same submission id is reused on a retry, and what was typed stays after a failure. */
export function DirectProofForm({ claimId, today }: { claimId: string; today: string }) {
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<{ bad: boolean; text: string } | null>(null);
  const submissions = useRef<Record<string, string>>({});
  async function send(form: HTMLFormElement) {
    const file = (form.elements.namedItem("proof") as HTMLInputElement).files?.[0] ?? null;
    const paidOn = (form.elements.namedItem("paidOn") as HTMLInputElement).value;
    const reference = (form.elements.namedItem("reference") as HTMLInputElement).value.trim();
    if (!file) return setMessage({ bad: true, text: "Attach the proof of payment." });
    setBusy(true); setMessage(null);
    const key = `${file.name}:${file.size}:${file.lastModified}`;
    submissions.current[key] ||= crypto.randomUUID();
    let evidence = { attemptId: "" as string | null, sha256: "" };
    const problem = await uploadChosenFile(file, (d) => prepareExpenseReceipt({ submissionId: submissions.current[key]!, ...d }), () => { submissions.current[key] = crypto.randomUUID(); }, (e) => { evidence = e; }, "Record proof");
    if (problem) { setMessage({ bad: true, text: `${problem} Nothing was recorded.` }); setBusy(false); return; }
    try {
      const result = await attachDirectProof({ claimId, paidOn, reference, receipt: { submissionId: submissions.current[key]!, name: file.name, type: file.type, size: file.size, attemptId: evidence.attemptId ?? "", sha256: evidence.sha256 } });
      setMessage(result.error ? { bad: true, text: result.error } : { bad: false, text: "Proof recorded. It counts as paid only when your approver confirms it." });
      if (result.startAgain) submissions.current[key] = "";
    } catch {
      setMessage({ bad: true, text: "We couldn't confirm the change. Refresh to check the status before trying again." });
    }
    setBusy(false);
  }
  return (
    <form className="space-y-2" onSubmit={(e) => { e.preventDefault(); void send(e.currentTarget); }}>
      <div className="space-y-1.5"><Label htmlFor="direct-paidOn">Date paid</Label><Input id="direct-paidOn" name="paidOn" type="date" max={today} required className="max-w-48" /></div>
      <div className="space-y-1.5"><Label htmlFor="direct-reference">Bank or payment reference</Label><Input id="direct-reference" name="reference" required minLength={3} className="max-w-64" /></div>
      <div className="space-y-1.5"><Label htmlFor="direct-proof">Proof of payment (not the purchase receipt)</Label><Input id="direct-proof" name="proof" type="file" accept={UPLOAD_ACCEPT} required /></div>
      {message ? <Alert variant={message.bad ? "destructive" : undefined} role={message.bad ? "alert" : "status"}>{message.text}</Alert> : null}
      <Button type="submit" size="sm" className="min-h-11 w-full sm:w-auto" disabled={busy}>{busy ? "Saving…" : "Record proof"}</Button>
    </form>
  );
}
