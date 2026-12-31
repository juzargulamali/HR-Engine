import { LifecycleForm, type Field } from "@/components/hr/lifecycle-form";
import { resolveCountryTimeZone } from "@enginious-hr/domain";
import { momentDateText } from "@/lib/format/business-date";
import { createClient } from "@/lib/supabase/server";
import { notInstalled } from "@/lib/hr/lifecycle";
import { longDate } from "@/lib/hr/exit";
import { Alert } from "@/components/ui/alert";
import { Badge } from "@/components/ui/badge";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { InfoHint } from "@/components/ui/info-hint";
import { LoadError } from "@/components/workspace/states";

interface Term {
  id: string; version: number; status: "active" | "superseded" | "converted" | "completed" | "ended"; start_date: string; end_date: string; paid: boolean; schedule: string; schedule_note: string | null;
  time_zone: string; access_ended: boolean; mandatory_annual: boolean; mandatory_basis: string | null; reason: string | null; exceptional: boolean | null; exceptional_reviewed: boolean; closed_on: string | null; designation: string | null;
}
interface View {
  intern: boolean; current_intern?: boolean;
  viewer: { hr: boolean; exec: boolean; finance: boolean; supervisor: boolean; subject: boolean };
  today: string; terms: Term[];
  stipend: { amount: number; currency: string; from: string } | null;
  case: { id: string; kind: "extend" | "convert"; status: string; rev: number; recommended_note: string | null; recommended_by: string | null; effective_date: string | null; proposal: Record<string, unknown> | null; prepared_by_me: boolean; decision_note: string | null } | null;
  exceptions: { id: string; days: number; reason: string; verified: boolean; recorded_by_me: boolean }[];
  issues: string[];
  apply_failed?: boolean | null;
  events: { kind: string; at: string; by: string | null; note: string | null }[];
}

const SCHEDULE: Record<string, string> = { full_time: "Full time", part_time: "Part time", flexible: "Flexible" };
const STATUS: Record<Term["status"], string> = { active: "Active", superseded: "Replaced by a later version", converted: "Converted to employment", completed: "Completed", ended: "Ended" };
const CASE_STATUS: Record<string, string> = { recommended: "Recommended by the supervisor", returned: "Returned to HR", prepared: "Waiting for a CEO or CTO", approved: "Approved, takes effect on its date", applied: "Applied", refused: "Refused", closed: "Closed" };
const ISSUE: Record<string, string> = {
  terms_missing: "No internship terms are recorded. Nothing about the dates or pay is assumed: record them.",
  supervisor_missing: "No supervisor is set. Choose a reporting manager for this intern.",
  stipend_missing: "Paid internship with no stipend recorded. Payroll cannot include it until the stipend is entered on the Compensation tab.",
  prior_loan_records: "Salary advance or loan records exist from before. They are kept as they are; no new ones can be added.",
};
const YES_NO = [{ value: "yes", label: "Paid" }, { value: "no", label: "Unpaid" }];
const SCHEDULES = Object.entries(SCHEDULE).map(([value, label]) => ({ value, label }));

/** The terms fields shared by registering and amending. */
const termFields = (t?: Term): Field[] => [
  { name: "paid", label: "Paid or unpaid", type: "select", options: YES_NO, required: true, value: t ? (t.paid ? "yes" : "no") : "yes" },
  { name: "schedule", label: "Schedule", type: "select", options: SCHEDULES, required: true, value: t?.schedule ?? "full_time" },
  { name: "scheduleNote", label: "Days and hours", value: t?.schedule_note ?? "" },
  { name: "exceptional", label: "Exceptional stipend (Finance reviews it before payroll)", type: "checkbox", value: t?.exceptional ? "1" : "" },
  { name: "mandatory", label: "A law or contract requires paid Annual Leave", type: "checkbox", value: t?.mandatory_annual ? "1" : "" },
  { name: "basis", label: "Which law or clause (only if required)", value: t?.mandatory_basis ?? "" },
];

/**
 * Internship terms and the decisions about them (rows 109 and 110). Shown to the intern, their supervisor, HR, Finance and the executives of the company; each sees only what the
 * database gives them (no stipend or HR reason reaches a supervisor). A failed read says so.
 */
export async function InternshipSection({ employeeId, isIntern, countryCode }: { employeeId: string; isIntern: boolean; countryCode?: string | null }) {
  const supabase = await createClient();
  const { data, error } = await supabase.rpc("ic_view" as never, { p_employee_id: employeeId } as never);
  if (error) {
    if (notInstalled(error) || error.code === "42501") return null;
    return isIntern ? <LoadError what="the internship terms" retryHref={`/employees/${employeeId}`} /> : null;
  }
  const v = data as unknown as View;
  if (!v?.intern) return null;
  const t = v.terms.find((x) => x.status === "active") ?? v.terms[0] ?? null;
  const active = t?.status === "active" ? t : null;
  const c = v.case;
  const openCase = c && ["recommended", "returned", "prepared", "approved"].includes(c.status) ? c : null;
  const p = openCase?.proposal ?? null;
  const exitLink = `/employees/${employeeId}`;
  return (
    <Card id="internship" data-testid="internship">
      <CardHeader>
        <CardTitle className="flex flex-wrap items-center gap-2">
          Internship
          {t ? <Badge variant={t.access_ended ? "destructive" : "secondary"}>{t.access_ended ? "Ended, awaiting a decision" : STATUS[t.status]}</Badge> : null}
          {t ? <Badge variant="outline">{t.paid ? "Paid" : "Unpaid"}</Badge> : null}
          <InfoHint label="Leave, loans and Recovery for interns">Recovery Leave and unpaid leave follow the usual approvals. No salary advance or loan is available to an intern. Recovery Leave is not paid out in money when an internship ends.</InfoHint>
        </CardTitle>
      </CardHeader>
      <CardContent className="space-y-4 text-sm">
        {v.issues.map((i) => <Alert key={i} variant="warning">{ISSUE[i] ?? i}</Alert>)}
        {t ? (
          <dl className="grid gap-x-6 gap-y-1 sm:grid-cols-2">
            <div><dt className="text-muted-foreground">Internship dates</dt><dd>{longDate(t.start_date)} to {longDate(t.end_date)}</dd></div>
            <div><dt className="text-muted-foreground">Schedule</dt><dd>{SCHEDULE[t.schedule] ?? t.schedule}{t.schedule_note ? `, ${t.schedule_note}` : ""}</dd></div>
            {v.stipend ? <div><dt className="text-muted-foreground">Monthly stipend</dt><dd>{v.stipend.amount.toLocaleString("en-GB", { minimumFractionDigits: 2 })} {v.stipend.currency}{t.exceptional && !t.exceptional_reviewed ? " (waiting for Finance review)" : ""}</dd></div> : null}
            <div><dt className="text-muted-foreground">Paid Annual Leave</dt><dd>{t.mandatory_annual ? "Required by law or contract" : "Not included"}</dd></div>
          </dl>
        ) : null}
        {t && t.status === "active" && !t.access_ended ? (
          <p>Without a decision, their own access stops at the end of {longDate(t.end_date)} ({t.time_zone} time).</p>
        ) : null}
        {t && t.status === "active" && (v.viewer.hr || v.viewer.supervisor) ? (
          <p><a className="inline-flex min-h-11 items-center text-accent underline underline-offset-2" href={`/employees/${employeeId}?tab=performance`}>Optional short assessment in Performance, before completion or conversion</a></p>
        ) : null}
        {t?.access_ended ? (
          <p className="text-muted-foreground">Their own access stopped when the end date passed. Employment has not been ended and no record was changed. HR decides: extend, convert, or complete the internship.</p>
        ) : null}

        {v.viewer.hr && v.current_intern && !active ? (
          <details open={v.issues.includes("terms_missing")}>
            <summary className="min-h-11 cursor-pointer text-accent">Record the internship terms</summary>
            <div className="mt-2"><LifecycleForm step="internRegister" hidden={{ employeeId }} submit="Record terms" fields={[
              { name: "start", label: "Start date", type: "date", required: true }, { name: "end", label: "End date", type: "date", required: true }, ...termFields(),
            ]} /></div>
          </details>
        ) : null}
        {v.viewer.hr && v.current_intern && active ? (
          <details>
            <summary className="min-h-11 cursor-pointer text-accent">Extend or change the terms</summary>
            <div className="mt-2"><LifecycleForm step="internAmend" hidden={{ employeeId, version: active.version }} submit="Save a new version" variant="outline" fields={[
              { name: "end", label: "End date", type: "date", required: true, value: active.end_date }, ...termFields(active),
              { name: "reason", label: "Why", type: "textarea", required: true },
              ...(active.access_ended ? [{ name: "restore", label: "Restore their access, which stopped when the internship ended", type: "checkbox" as const }] : []),
            ]} /></div>
          </details>
        ) : null}
        {v.viewer.finance && active?.exceptional && !active.exceptional_reviewed ? (
          <LifecycleForm step="internFinance" hidden={{ termsId: active.id }} submit="Record the stipend review" fields={[{ name: "note", label: "Finance review", required: true }]} />
        ) : null}

        {openCase ? (
          <section className="space-y-2 rounded-md border border-border p-3" data-testid="internship-case">
            <p className="font-medium">{openCase.kind === "extend" ? "Extension" : "Conversion to employment"}: {CASE_STATUS[openCase.status] ?? openCase.status}</p>
            {openCase.recommended_note ? <p className="text-muted-foreground">{openCase.recommended_by ?? "Supervisor"}: {openCase.recommended_note}</p> : null}
            {openCase.status === "approved" && v.apply_failed ? (
              <Alert variant="warning">This approved conversion could not be put in force. Nothing about the person changed. It is tried again each day.</Alert>
            ) : null}
            {openCase.status === "approved" && v.apply_failed && v.viewer.hr ? (
              <>
                <LifecycleForm step="internRetry" hidden={{ caseId: openCase.id }} submit="Try again now" fields={[]} />
                <LifecycleForm step="internReturn" hidden={{ caseId: openCase.id, rev: openCase.rev }} submit="Return to preparation" variant="outline" fields={[{ name: "note", label: "Why", required: true }]} />
              </>
            ) : null}
            {openCase.decision_note ? <p className="text-muted-foreground">Decision note: {openCase.decision_note}</p> : null}
            {p ? (
              <p>
                From {longDate(openCase.effective_date!)}: {String(p.employment_type).replace("_", " ")}, {String(p.contract_type).replace("_", " ")} contract
                {p.job_title ? `, ${String(p.job_title)}` : ""}. Salary {Number(p.salary).toLocaleString("en-GB")} {String(p.currency)}
                {Number(p.allowance) > 0 ? ` plus ${Number(p.allowance).toLocaleString("en-GB")} allowance` : ""}. Probation: {p.probation_choice === "none" ? "none" : p.probation_choice === "custom" ? `to ${String(p.probation_end)}` : `${String(p.probation_choice)} months`}.
                Service stays continuous from {longDate(v.terms[v.terms.length - 1]!.start_date)}; new entitlements start on the employment date.
              </p>
            ) : null}
            {v.viewer.exec && openCase.status === "prepared" && !openCase.prepared_by_me ? (
              <LifecycleForm step="internDecide" hidden={{ caseId: openCase.id, rev: openCase.rev }} submit="Record the decision" fields={[
                { name: "decision", label: "Decision", type: "select", required: true, options: [{ value: "", label: "Choose" }, { value: "approve", label: "Approve" }, { value: "return", label: "Return to HR" }, { value: "refuse", label: "Refuse" }] },
                { name: "note", label: "Note (needed to return or refuse)" },
              ]} />
            ) : null}
          </section>
        ) : null}

        {v.viewer.supervisor && active && (!openCase || openCase.status === "returned") ? (
          <details>
            <summary className="min-h-11 cursor-pointer text-accent">Recommend an extension or conversion</summary>
            <div className="mt-2"><LifecycleForm step="internRecommend" hidden={{ employeeId }} submit="Send to HR" fields={[
              { name: "kind", label: "Recommendation", type: "select", required: true, options: [{ value: "convert", label: "Convert to employment" }, { value: "extend", label: "Extend the internship" }] },
              { name: "note", label: "Why", type: "textarea", required: true },
            ]} /></div>
          </details>
        ) : null}

        {v.viewer.hr && active && openCase?.kind === "convert" && openCase.status !== "approved" ? (
          <details open={openCase.status !== "prepared"}>
            <summary className="min-h-11 cursor-pointer text-accent">Prepare the conversion</summary>
            <div className="mt-2"><LifecycleForm step="internPrepare" hidden={{ employeeId, rev: openCase.rev }} submit="Send to CEO or CTO" fields={[
              { name: "effective", label: "Employment starts on", type: "date", required: true, value: openCase.effective_date ?? v.today },
              { name: "employmentType", label: "Employment type", type: "select", required: true, options: [{ value: "full_time", label: "Full time" }, { value: "part_time", label: "Part time" }] },
              { name: "contractType", label: "Contract", type: "select", required: true, options: [{ value: "permanent", label: "Permanent" }, { value: "fixed_term", label: "Fixed term" }, { value: "probation", label: "Probation" }] },
              { name: "contractEnd", label: "Contract end (fixed term only)", type: "date", when: { field: "contractType", in: ["fixed_term"] } },
              { name: "jobTitle", label: "Job title" },
              { name: "salary", label: "Monthly salary", type: "number", required: true },
              { name: "allowance", label: "Monthly allowance", type: "number" },
              { name: "currency", label: "Currency", required: true, value: v.stipend?.currency ?? "" },
              { name: "probation", label: "Probation", type: "select", required: true, options: [{ value: "", label: "Choose" }, { value: "none", label: "None" }, { value: "3", label: "3 months" }, { value: "4", label: "4 months" }, { value: "5", label: "5 months" }, { value: "6", label: "6 months" }, { value: "custom", label: "Other date" }] },
              { name: "probationEnd", label: "Probation ends on", type: "date", when: { field: "probation", in: ["custom"] } },
              { name: "noticeDays", label: "Notice days", type: "number" },
            ]} /></div>
          </details>
        ) : null}

        {v.viewer.hr && active ? (
          <p>
            To complete the internship without extending or converting, record that it will not be renewed and schedule the end of employment in{" "}
            <a className="text-accent underline underline-offset-2" href={exitLink}>End of employment</a> on this profile. Once it takes effect, issue the internship certificate from Letters.
          </p>
        ) : null}

        {v.viewer.hr || v.viewer.finance ? (
          <section className="space-y-2">
            {v.exceptions.map((x) => (
              <div key={x.id} className="rounded-md border border-border p-3">
                <p>Recovery exception: {x.days} day(s). {x.reason} <Badge variant="outline">{x.verified ? "Verified by Finance" : "Waiting for Finance"}</Badge></p>
                {v.viewer.finance && !x.verified && !x.recorded_by_me ? <LifecycleForm step="internVerify" hidden={{ exceptionId: x.id }} submit="Verify" variant="outline" fields={[{ name: "note", label: "Finance note", required: true }]} /> : null}
              </div>
            ))}
            {v.viewer.hr ? (
              <details>
                <summary className="min-h-11 cursor-pointer text-accent">Record an exceptional Recovery arrangement</summary>
                <div className="mt-2"><LifecycleForm step="internException" hidden={{ employeeId }} submit="Record" variant="outline" fields={[
                  { name: "days", label: "Days", type: "number", required: true }, { name: "reason", label: "What was agreed, and why", type: "textarea", required: true },
                ]} /></div>
              </details>
            ) : null}
          </section>
        ) : null}

        {v.viewer.hr && v.events.length > 0 ? (
          <details>
            <summary className="min-h-11 cursor-pointer text-accent">History ({v.terms.length} version{v.terms.length === 1 ? "" : "s"} of the terms)</summary>
            <ul className="mt-2 space-y-1 text-muted-foreground">
              {v.events.map((x, i) => <li key={i}>{momentDateText(x.at, resolveCountryTimeZone(countryCode))}: {x.kind.replace(/_/g, " ")}{x.by ? ` by ${x.by}` : ""}{x.note ? `. ${x.note}` : ""}</li>)}
              {v.terms.map((x) => <li key={x.id}>Version {x.version}: {longDate(x.start_date)} to {longDate(x.end_date)}, {STATUS[x.status].toLowerCase()}{x.reason ? `. ${x.reason}` : ""}</li>)}
            </ul>
          </details>
        ) : null}
      </CardContent>
    </Card>
  );
}
