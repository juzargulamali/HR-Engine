import { zoneLabel } from "@/lib/hr/exit";
import { RESPONSE_LABELS, caseNextStep, caseStatusLabel, type EmploymentCase } from "@/lib/hr/lifecycle";
import { Alert } from "@/components/ui/alert";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { LifecycleForm } from "@/components/hr/lifecycle-form";

const HANDOVER_ROWS = 4;
const yesNo = (yes: string, no: string) => [{ value: "", label: "Choose…" }, { value: "yes", label: yes }, { value: "no", label: no }];

/** One case, with only the steps this viewer may take now. The database refuses anything else, and a step taken from an out-of-date page. */
export function CaseCard({ c, longDate, colleagues = [] }: { c: EmploymentCase; longDate: (iso: string) => string; colleagues?: readonly { value: string; label: string }[] }) {
  const ref = { caseId: c.id, rev: c.rev };
  const v = c.viewer;
  const live = !["withdrawn", "rejected", "closed"].includes(c.status);
  const editable = live && c.status !== "scheduled";
  const t = c.terms;
  const title = v.subject ? (c.kind === "resignation" ? "Your resignation" : "Your employment arrangements")
    : c.kind === "resignation" ? `Resignation: ${c.employee_name}` : c.kind === "non_renewal" ? `Contract expiry, not renewed: ${c.employee_name}` : `Termination (confidential): ${c.employee_name}`;
  const hrReviewed = v.full && v.hr;

  return (
    <Card data-testid="employment-case" data-case={c.id} data-kind={c.kind} data-status={c.status}>
      <CardHeader><CardTitle>{title}</CardTitle></CardHeader>
      <CardContent className="space-y-4 text-sm [overflow-wrap:anywhere]">
        <div className="space-y-1">
          <p><span className="text-muted-foreground">Status: </span><span data-testid="case-status">{caseStatusLabel(c)}</span></p>
          <p><span className="text-muted-foreground">Next: </span><span data-testid="case-next">{caseNextStep(c)}</span></p>
          {c.proposed_last_day && c.kind !== "non_renewal" ? <p><span className="text-muted-foreground">Proposed last day (the notice as given): </span>{longDate(c.proposed_last_day)}, given {longDate(c.notice_date)}</p> : null}
          {c.contract_end_date ? <p><span className="text-muted-foreground">Fixed-term contract ends: </span>{longDate(c.contract_end_date)}. Decision recorded {longDate(c.notice_date)}.</p> : null}
          {c.message ? <p data-testid="case-message"><span className="text-muted-foreground">Message: </span>{c.message}</p> : null}
          {c.on_behalf ? <p className="text-muted-foreground">Recorded by HR from {c.channel}; evidence: {c.evidence_ref}</p> : null}
          {c.reason ? <p><span className="text-muted-foreground">Reason: </span>{c.reason}</p> : null}
          {c.employee_response ? <p data-testid="case-response"><span className="text-muted-foreground">Employee&apos;s answer: </span>{RESPONSE_LABELS[c.employee_response] ?? c.employee_response}{c.response_current ? "" : " (to an earlier version)"}</p> : null}
        </div>

        {c.competing ? <Alert variant="warning">Another open case exists for this person. Close one before scheduling.</Alert> : null}
        {c.contract_changed && live ? <Alert variant="warning" data-testid="case-contract-changed">The contract changed after non-renewal was confirmed. Any end that had not taken effect was stopped. HR decides: close this case, or start again.</Alert> : null}
        {hrReviewed && c.no_manager && editable ? <Alert data-testid="case-no-manager">No manager or cover can act on this resignation. HR handles it.</Alert> : null}

        {t ? (
          <section className="space-y-1 rounded-md border border-border p-3" data-testid="case-terms">
            <h3 className="font-medium">Arrangements, version {t.version_no}</h3>
            <p>Notice starts {longDate(t.notice_start)}. Last day worked {longDate(t.last_day_worked)}. Last day employed {longDate(t.last_day_employed)}.</p>
            <p>Notice applied: {t.applied_notice_days} day(s). Contract: {t.contract_notice_days ?? "no"} day(s){t.contract_notice_confirmed ? "" : " (not confirmed)"}.</p>
            {t.access_cutoff_at ? <p>Access to the system ends {new Date(t.access_cutoff_at).toLocaleString("en-GB", { dateStyle: "medium", timeStyle: "short", timeZone: c.time_zone })} ({zoneLabel(c.time_zone)}).</p> : <p>Access ends at the end of the last day employed.</p>}
            {t.rationale ? <p className="text-muted-foreground">Basis: {t.rationale}</p> : null}
            {t.instructions ? <p>{t.instructions}</p> : null}
            {t.handover.length > 0 ? (
              <ul className="space-y-2">
                {t.handover.map((h, i) => (
                  <li key={`${t.version_no}-${i}`} className="space-y-1">
                    <span>{h.done ? "Done: " : "To do: "}{h.item}{h.owner ? ` (${h.owner})` : ""}{h.due ? `, by ${longDate(h.due)}` : ""}</span>
                    {live && !h.done && (v.hr || v.manager) ? <LifecycleForm step="handover" hidden={{ ...ref, index: i, done: "yes" }} submit="Mark done" variant="outline" label={`Mark done: ${h.item}`} /> : null}
                  </li>
                ))}
              </ul>
            ) : null}
          </section>
        ) : null}

        {c.outstanding ? (
          <p className="text-muted-foreground" data-testid="case-outstanding">
            Still to clear: {c.outstanding.leave_from_notice} leave request(s) during notice, {c.outstanding.assets} assigned asset(s), {c.outstanding.approvals_to_decide} decision(s) waiting for this person, {c.outstanding.direct_reports} person(s) reporting to them. Outstanding items are flagged for Finance at settlement.
          </p>
        ) : null}

        {/* the employee's own answers, always to the version shown */}
        {v.subject && live && t && c.kind === "resignation" && editable ? (
          <div className="space-y-3">
            <LifecycleForm step="answer" hidden={{ ...ref, answer: "accepted" }} submit="Accept & confirm" testId="lc-accept" />
            <LifecycleForm step="answer" hidden={{ ...ref, answer: "clarification" }} submit="Request clarification" variant="outline" testId="lc-clarify" fields={[{ name: "note", label: "What needs clarifying", type: "textarea", required: true }]} />
          </div>
        ) : null}
        {v.subject && live && c.kind !== "resignation" && c.message ? (
          <LifecycleForm step="answer" hidden={ref} submit="Send my answer" testId="lc-answer" fields={[
            { name: "answer", label: "Your answer", type: "select", required: true, options: [{ value: "", label: "Choose…" }, { value: "acknowledged", label: "I have received this (not agreement)" }, { value: "accepted", label: "I agree" }, { value: "clarification", label: "I need clarification" }, { value: "refused", label: "I do not accept" }] },
            { name: "note", label: "Note (required for clarification or not accepting)", type: "textarea" },
          ]} />
        ) : null}
        {v.subject && c.kind === "resignation" && !c.withdrawal_requested && ["open", "scheduled"].includes(c.status) ? (
          <details>
            <summary className="min-h-11 cursor-pointer text-accent">Ask to withdraw my resignation</summary>
            <div className="mt-2"><LifecycleForm step="withdraw" hidden={ref} submit="Ask to withdraw" variant="outline" fields={[{ name: "note", label: "Why", type: "textarea", required: true }]} /></div>
          </details>
        ) : null}

        {/* manager or HR answers the notice; the notice itself stays */}
        {c.kind === "resignation" && editable && (v.manager || v.hr) ? (
          <details>
            <summary className="min-h-11 cursor-pointer text-accent">Answer the proposed date</summary>
            <div className="mt-2">
              <LifecycleForm step="respond" hidden={ref} submit="Record my answer" fields={[
                { name: "response", label: "Answer", type: "select", required: true, options: [{ value: "", label: "Choose…" }, { value: "accept", label: "Accept the proposed day" }, { value: "decline", label: "Decline the proposed day (the resignation stays)" }, { value: "propose", label: "Propose another day" }] },
                { name: "lastDay", label: "Other day", type: "date", when: { field: "response", in: ["propose"] } },
                { name: "note", label: "Reason (required to decline or propose)", type: "textarea" },
              ]} />
            </div>
          </details>
        ) : null}

        {hrReviewed && c.withdrawal_requested ? (
          <LifecycleForm step="decideWithdrawal" hidden={ref} submit="Answer the withdrawal" fields={[
            { name: "accept", label: "Withdrawal", type: "select", required: true, options: yesNo("Accept: the resignation is withdrawn", "Decline: the resignation stands") },
            { name: "note", label: "Why", type: "textarea", required: true },
          ]} />
        ) : null}

        {hrReviewed && editable ? (
          <details open={c.version_no === 0}>
            <summary className="min-h-11 cursor-pointer text-accent">{c.version_no === 0 ? "Confirm the arrangements" : "Change the arrangements (starts a new version)"}</summary>
            <div className="mt-2">
              <LifecycleForm step="terms" hidden={{ ...ref, timeZone: c.time_zone }} submit="Save arrangements" fields={[
                { name: "noticeStart", label: "Notice starts", type: "date", required: true, value: t?.notice_start ?? c.notice_date },
                { name: "lastDayWorked", label: "Last day worked", type: "date", required: true, value: t?.last_day_worked ?? c.proposed_last_day },
                { name: "lastDay", label: "Last day employed", type: "date", required: true, value: t?.last_day_employed ?? c.proposed_last_day },
                { name: "noticeDays", label: "Notice days that apply", type: "number", required: true, min: 0, value: t?.applied_notice_days },
                { name: "cutoff", label: `Access ends earlier than the end of the last day (optional, ${zoneLabel(c.time_zone)})`, type: "datetime-local", hint: t?.access_cutoff_at ? "Blank keeps the time already saved." : undefined },
                ...(t?.access_cutoff_at ? [{ name: "defaultCutoff", label: "Remove the earlier time: access ends at the end of the last day", type: "checkbox" as const }] : []),
                { name: "rationale", label: "Why these are correct (contract, country rule, leave during notice, any variation)", type: "textarea", required: true, value: t?.rationale },
                { name: "instructions", label: "Instructions for the employee (optional)", type: "textarea", value: t?.instructions ?? undefined },
                ...Array.from({ length: Math.max(HANDOVER_ROWS, t?.handover.length ?? 0) }, (_, i) => [
                  { name: `item${i}`, label: `Handover item ${i + 1}`, value: t?.handover[i]?.item },
                  { name: `owner${i}`, label: `Who takes item ${i + 1}`, value: t?.handover[i]?.owner },
                  { name: `due${i}`, label: `Item ${i + 1} due by`, type: "date" as const, value: t?.handover[i]?.due ?? undefined },
                ]).flat(),
              ]} />
            </div>
          </details>
        ) : null}

        {hrReviewed && c.kind === "termination" && c.status === "open" && c.version_no > 0 ? <LifecycleForm step="submit" hidden={ref} submit="Send to a CEO or CTO" /> : null}
        {v.can_decide ? (
          <LifecycleForm step="decide" hidden={ref} submit="Record my decision" fields={[
            { name: "approve", label: "Decision", type: "select", required: true, options: yesNo("Confirm this termination and these arrangements", "Do not confirm") },
            { name: "note", label: "Note (required when not confirming)", type: "textarea" },
          ]} />
        ) : null}
        {hrReviewed && ((c.kind === "termination" && ["approved", "communicated"].includes(c.status)) || (c.kind === "non_renewal" && ["open", "communicated"].includes(c.status) && c.version_no > 0 && !c.contract_changed)) ? (
          <details open={c.status !== "communicated"}>
            <summary className="min-h-11 cursor-pointer text-accent">{c.status !== "communicated" ? "Record the formal communication" : "Record it again"}</summary>
            <div className="mt-2">
              <LifecycleForm step="communicate" hidden={ref} submit="Record communication" fields={[
                { name: "method", label: "How it was communicated", type: "select", required: true, options: [{ value: "", label: "Choose…" }, { value: "in_app", label: "Show it to the employee here" }, { value: "external", label: "Delivered outside the system" }] },
                { name: "message", label: "Approved message for the employee (no internal reasons)", type: "textarea", required: true, value: c.message },
                { name: "evidence", label: "Where the delivery evidence is kept", required: true, when: { field: "method", in: ["external"] } },
              ]} />
            </div>
          </details>
        ) : null}
        {hrReviewed && c.communicated_at && editable ? (
          <details>
            <summary className="min-h-11 cursor-pointer text-accent">Record a refusal or no response</summary>
            <div className="mt-2">
              <LifecycleForm step="answer" hidden={ref} submit="Record" variant="outline" testId="lc-hr-answer" fields={[
                { name: "answer", label: "What happened", type: "select", required: true, options: [{ value: "", label: "Choose…" }, { value: "refused", label: "Refused" }, { value: "no_response", label: "No response" }, { value: "delivered_externally", label: "Delivered outside the system" }] },
                { name: "note", label: "Note (required for a refusal)", type: "textarea" },
              ]} />
            </div>
          </details>
        ) : null}

        {hrReviewed && c.kind === "resignation" && editable && c.version_no > 0 && !(c.response_current && c.employee_response?.startsWith("accepted")) ? (
          <details>
            <summary className="min-h-11 cursor-pointer text-accent">The employee cannot sign in: record their written agreement</summary>
            <div className="mt-2">
              <LifecycleForm step="answer" hidden={{ ...ref, answer: "accepted_externally" }} submit="Record the agreement" variant="outline" testId="lc-written" fields={[{ name: "note", label: "Where the signed agreement is kept", required: true }]} />
            </div>
          </details>
        ) : null}
        {hrReviewed && c.kind === "resignation" && ["open", "scheduled"].includes(c.status) ? (
          <details data-testid="case-cover">
            <summary className="min-h-11 cursor-pointer text-accent">Manager cover</summary>
            <div className="mt-2 space-y-3">
              {c.cover ? <p>{c.cover.name} covers until {longDate(c.cover.until)}{c.cover.expired ? " (ended)" : ""}.</p> : <p className="text-muted-foreground">No cover recorded. The direct manager or HR answers.</p>}
              <LifecycleForm step="cover" hidden={ref} submit="Record cover" variant="outline" testId="lc-cover" fields={[
                { name: "coverEmployeeId", label: "Colleague", type: "select", required: true, options: [{ value: "", label: "Choose…" }, ...colleagues.filter((x) => x.value !== c.employee_id)] },
                { name: "until", label: "Cover applies until", type: "date", required: true },
                { name: "note", label: "Why", required: true },
              ]} />
              {c.cover && !c.cover.expired ? <LifecycleForm step="cover" hidden={{ ...ref, coverEmployeeId: "" }} submit="End the cover now" variant="outline" testId="lc-cover-end" /> : null}
            </div>
          </details>
        ) : null}

        {hrReviewed && ["open", "approved", "communicated"].includes(c.status) && c.version_no > 0 ? (
          c.not_ready ? <Alert variant="warning" data-testid="case-not-ready">Cannot be scheduled yet: {c.not_ready}</Alert>
            : <LifecycleForm step="schedule" hidden={ref} submit="Put the end of employment on the record" />
        ) : null}
        {hrReviewed && editable ? (
          <details>
            <summary className="min-h-11 cursor-pointer text-muted-foreground">Close this case without ending employment</summary>
            <div className="mt-2"><LifecycleForm step="close" hidden={ref} submit="Close the case" variant="outline" fields={[{ name: "note", label: "Why", type: "textarea", required: true }]} /></div>
          </details>
        ) : null}

        {c.events && c.events.length > 0 ? (
          <details className="rounded-md border border-border p-3" data-testid="case-history">
            <summary className="cursor-pointer font-medium">History ({c.events.length})</summary>
            <ul className="mt-2 space-y-1 text-muted-foreground">
              {c.events.map((e, i) => <li key={i}>{new Date(e.at).toLocaleDateString("en-GB", { dateStyle: "medium", timeZone: c.time_zone })} · {e.kind.replace(/_/g, " ")}{e.by ? ` · ${e.by}` : ""}{e.note ? `: ${e.note}` : ""}</li>)}
            </ul>
          </details>
        ) : null}
      </CardContent>
    </Card>
  );
}
