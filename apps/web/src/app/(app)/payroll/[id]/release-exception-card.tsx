"use client";

import { FigureField, Money, ShowFiguresFirst, TypedText, useFiguresHidden } from "@/components/payroll/figures";

import { momentDateText } from "@/lib/format/business-date";
import { useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { decidePayrollReleaseException, requestPayrollReleaseException } from "@/lib/actions/payrollReleaseException";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Alert } from "@/components/ui/alert";
import { EXCEPTION_AUTHORISES, EXCEPTION_DECLINED_NEXT, EXCEPTION_NO_EXECUTIVE, exceptionKindWords, exceptionNextWords, type ExceptionView } from "@/lib/payroll/release-exception";

const total = (n: number) => n.toLocaleString("en-GB", { minimumFractionDigits: 2, maximumFractionDigits: 2 });

/**
 * "Sending this run as approved" (row 97): an approved, unsent run that still has a known or uncertain leave pay difference. Finance
 * requests an exception with a reason; either founder approves or declines it once. The decision carries the basis key this page showed,
 * so a changed run or difference saves nothing and asks for a refresh. The database decides who may act; this only shows the choice.
 */
export function ReleaseExceptionCard({ runId, view, sendHeld = false, timeZone = "Asia/Dubai" }: { runId: string; view: ExceptionView; sendHeld?: boolean; timeZone?: string }) {
  const router = useRouter();
  const hidden = useFiguresHidden();
  const [pending, startTransition] = useTransition();
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [done, setDone] = useState<string | null>(null);
  const [reason, setReason] = useState("");
  const [declining, setDeclining] = useState(false);
  const [note, setNote] = useState("");
  const e = view.exception;
  const open = e?.status === "requested";
  const next = exceptionNextWords(view, sendHeld);

  const request = () =>
    startTransition(async () => {
      if (hidden) return;
      setError(null); setNotice(null);
      const r = await requestPayrollReleaseException({ runId, reason });
      if (r.error) { setError(r.error); return; }
      setReason("");
      setDone(r.already ? "This request was already recorded. Nothing new was saved." : "Requested. The CEO or the CTO now approves or declines it.");
      router.refresh();
    });
  const decide = (decision: "approved" | "declined") =>
    startTransition(async () => {
      if (!e || hidden) return;
      setError(null); setNotice(null);
      const r = await decidePayrollReleaseException({ runId, exceptionId: e.id, decision, note: decision === "declined" ? note : undefined, basisKey: e.basisKey });
      if (r.error) { setError(r.error); return; }
      if (r.already) { setNotice(r.notice ?? null); router.refresh(); return; }
      setDeclining(false); setNote("");
      setDone(decision === "approved" ? "Approved. The difference stays open. The run page says whether anything else still holds it." : "Declined. Finance reads your reason.");
      router.refresh();
    });

  return (
    <Card className="max-w-3xl" data-testid="release-exception">
      <CardHeader><CardTitle>Sending this run as approved</CardTitle></CardHeader>
      <CardContent className="space-y-3 text-sm">
        <p className="text-muted-foreground">
          HR and Finance first try to settle the difference. If Finance still wants to send the unchanged approved figures, it asks for an exception with a reason, and the CEO or the CTO decides. The original payroll approval does not authorise this.
        </p>
        {view.findings.length > 0 ? (
          <div data-testid="exception-findings">
            <p className="font-medium">What is not settled</p>
            <ul className="list-disc space-y-0.5 pl-5">
              {view.findings.map((f) => (
                <li key={f.findingId}>
                  {f.employeeName}, leave {f.leaveStart ? (f.leaveEnd && f.leaveEnd !== f.leaveStart ? `${f.leaveStart} to ${f.leaveEnd}` : f.leaveStart) : "dates not recorded"}, payroll month {f.period}: {exceptionKindWords(f.kind)}
                </li>
              ))}
            </ul>
          </div>
        ) : null}
        <p data-testid="exception-figures">
          <span className="font-medium">Approved figures: </span>
          <Money>{view.approved.currencyTotals.length === 0 ? "no money lines" : view.approved.currencyTotals.map((t) => `${t.currency} ${total(t.total)} (${t.people} ${t.people === 1 ? "person" : "people"}, ${t.lines} ${t.lines === 1 ? "line" : "lines"})`).join(" · ")}</Money>
        </p>
        {e ? (
          <div className="space-y-0.5" data-testid="exception-record">
            <p><span className="font-medium">{view.newHoldAfterApproval ? "Earlier exception (kept as decided): " : "Exception "}{e.status === "requested" ? "requested" : e.status}</span>{e.requestedBy ? ` by ${e.requestedBy}` : ""}{e.requestedAt ? `, ${new Date(e.requestedAt).toLocaleString()}` : ""}</p>
            <p className="text-muted-foreground">Reason: <TypedText>{e.reason}</TypedText></p>
            {e.decidedBy ? <p className="text-muted-foreground">{e.status === "declined" ? "Declined" : "Decided"} by {e.decidedBy}{e.decidedAt ? `, ${momentDateText(e.decidedAt, timeZone)}` : ""}{e.decisionNote ? <>. <TypedText>{e.decisionNote}</TypedText></> : null}</p> : null}
          </div>
        ) : null}
        <p data-testid="exception-authorises">{EXCEPTION_AUTHORISES}</p>
        {view.newHoldAfterApproval ? <p data-testid="exception-new-hold">What is listed under &ldquo;What is not settled&rdquo; is a new hold. The earlier approval covers only the differences it named, and the run cannot be exported or sent while this one is open.</p> : null}
        {next ? <p data-testid="exception-next" className="font-medium">{next}</p> : null}
        {e?.status === "declined" && next !== EXCEPTION_DECLINED_NEXT ? <p>{EXCEPTION_DECLINED_NEXT}</p> : null}
        {view.noEligibleExecutive ? <Alert data-testid="exception-no-executive">{view.blockedBecause ?? EXCEPTION_NO_EXECUTIVE}</Alert> : view.blockedBecause && !view.canRequest && !view.canDecide ? <p className="text-muted-foreground" data-testid="exception-blocked">{view.blockedBecause}</p> : null}
        {done ? <Alert data-testid="exception-done">{done}</Alert> : null}
        {notice ? <Alert data-testid="exception-notice">{notice}</Alert> : null}
        {error ? <Alert variant="destructive" data-testid="exception-error">{error}</Alert> : null}

        {view.canRequest && !done ? (
          <div className="flex flex-col gap-2" data-testid="exception-request-form">
            <ShowFiguresFirst to="ask for this exception" />
            <FigureField><div className="flex flex-col gap-2">
            <label className="font-medium" htmlFor="exception-reason">{view.newHoldAfterApproval ? "Reason for sending this run as approved with the new difference" : "Reason for sending this run as approved"}</label>
            <textarea id="exception-reason" className="min-h-20 w-full rounded-md border border-border bg-background px-3 py-2 text-sm" value={reason} maxLength={500} onChange={(ev) => setReason(ev.target.value)} />
            </div></FigureField>
            <div>
              <Button disabled={hidden || pending || reason.trim().length < 3} onClick={request}>{pending ? "Requesting…" : "Request an exception to send as approved"}</Button>
            </div>
          </div>
        ) : null}

        {view.canDecide && open && e && !done ? (
          <div className="flex flex-col gap-2" data-testid="exception-decide">
            <ShowFiguresFirst to="decide this exception" />
            <div className="flex flex-wrap gap-2">
              <Button disabled={hidden || pending || declining} onClick={() => decide("approved")}>{pending && !declining ? "Saving…" : "Approve the exception"}</Button>
              {!declining ? <Button variant="outline" disabled={pending} onClick={() => setDeclining(true)}>Decline</Button> : null}
            </div>
            {declining ? (
              <FigureField><div className="flex flex-col gap-2">
                <label className="font-medium" htmlFor="exception-decline-note">Reason for declining (Finance reads it)</label>
                <textarea id="exception-decline-note" className="min-h-20 w-full rounded-md border border-border bg-background px-3 py-2 text-sm" value={note} maxLength={500} onChange={(ev) => setNote(ev.target.value)} />
                <div className="flex flex-wrap gap-2">
                  <Button variant="destructive" disabled={hidden || pending || note.trim().length < 3} onClick={() => decide("declined")}>{pending ? "Declining…" : "Decline the exception"}</Button>
                  <Button variant="outline" disabled={pending} onClick={() => { setDeclining(false); setNote(""); }}>Keep it open</Button>
                </div>
              </div></FigureField>
            ) : null}
          </div>
        ) : null}
      </CardContent>
    </Card>
  );
}
