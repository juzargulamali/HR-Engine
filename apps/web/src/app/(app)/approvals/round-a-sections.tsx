import { momentDateText } from "@/lib/format/business-date";
import Link from "next/link";
import { dateText } from "@/lib/projects/format";
import type { createClient } from "@/lib/supabase/server";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { LoadError } from "@/components/workspace/states";
import { leaveTypeLabel } from "@/lib/leave/type-label";
import { logServerError } from "@/lib/log";
import { NOTICE_STATUS, gapWaiting, parseAttendanceGaps, type AttendanceGap, parseCorrectionNotices, parseHrFinalLeave, parsePayProgress, parseAttentionItems, waitingSince, type AttentionItem, type CorrectionNotice, type HrFinalLeave, type PayProgress } from "@/lib/roundA/data";
import { NoticeComparison } from "./notice-comparison";
import { localDateTime } from "@/lib/roundA/comparison";
import { DecisionButtons } from "./decision-buttons";
import { noticeIsMine } from "./work";
import { ApplyChangeForm, WithdrawChangeForm, AuthorisePayForm, FactsForm, CorrectionAnswerForm, CorrectionReviewForm, GapAnswerForm } from "./round-a-controls";

/** "absent" = this database has not had the update yet (nothing is said); "failed" = the read failed (said, never shown as nothing waiting). */
export type Load<T> = { state: "absent" } | { state: "failed" } | { state: "ok"; rows: T[] };
type Client = Awaited<ReturnType<typeof createClient>>;
const missing = (e: { code?: string } | null) => !!e && (e.code === "42883" || e.code === "PGRST202" || e.code === "42P01" || e.code === "PGRST205");

async function rpcList<T>(supabase: Client, fn: "hr_attendance_gap_list" | "leave_hr_final_waiting" | "hr_correction_notices_list" | "pay_change_progress" | "hr_attention_items", parse: (v: unknown) => T[] | null): Promise<Load<T>> {
  try {
    const { data, error } = await supabase.rpc(fn);
    if (missing(error)) return { state: "absent" };
    const rows = error ? null : parse(data);
    if (rows) return { state: "ok", rows };
    logServerError({ route: "/approvals", operation: `load ${fn}` }, error ?? { message: "unreadable answer" });
  } catch (e) {
    logServerError({ route: "/approvals", operation: `load ${fn}` }, { message: e instanceof Error ? e.message : String(e) });
  }
  return { state: "failed" };
}

export interface ExitCorrectionRow { id: string; employee_id: string; original_last_day: string; proposed_last_day: string; reason: string; prepared_at: string; prepared_by?: string; employees: { first_name: string; last_name: string } | null }

/** Recorded last days waiting for a CEO or CTO's approval. Read only for someone who is one. */
async function loadExitCorrections(supabase: Client, isExecutive: boolean): Promise<Load<ExitCorrectionRow>> {
  if (!isExecutive) return { state: "ok", rows: [] };
  try {
    const { data, error } = await supabase.from("employment_exit_corrections").select("id, employee_id, original_last_day, proposed_last_day, reason, prepared_at, prepared_by, employees(first_name, last_name)").eq("status", "pending").order("prepared_at");
    if (error || !data) return { state: "failed" };
    return { state: "ok", rows: data as unknown as ExitCorrectionRow[] };
  } catch {
    return { state: "failed" };
  }
}

const PROBLEM_WORDS: Record<AttentionItem["problem"], string> = { calendar_missing: "Working calendar missing", no_reviewer: "Nobody can act", overdue: "Overdue", urgent: "Urgent" };
const KIND_WORDS: Record<AttentionItem["kind"], string> = { leave: "Leave decision", payroll: "Payroll decision", record_change: "Held record change", attendance_report: "Missing attendance report" };
/** The next step the viewer is permitted to take. It grants nothing: each target page checks again. */
export function attentionNext(r: AttentionItem): { words: string; href?: string; link?: string } {
  if (r.problem === "calendar_missing") return { words: `An HR Admin for ${r.country} confirms the working calendar; the age is then counted from the original date.`, href: "/holidays", link: "Open Holidays" };
  if (r.problem === "no_reviewer") {
    if (r.kind === "record_change") return { words: "The employee cannot answer in the app. Record their written answer below, with its evidence." };
    if (r.kind === "attendance_report") return { words: "Nobody can confirm the facts of this report, so it is with HR. Record or decline it below." };
    return { words: "No active reviewer holds this step. A System Administrator restores the account or arranges authorised cover.", href: "/people-access", link: "Open people and access" };
  }
  if (r.kind === "payroll") return { words: "Ask the named reviewer, or arrange authorised cover.", href: `/payroll/${r.ref_id}`, link: "Open the run" };
  return { words: "Ask the named reviewer, or arrange authorised cover." };
}
export async function loadRoundA(supabase: Client, isExecutive: boolean) {
  const [hrLeave, notices, pay, exits, gaps, overdue] = await Promise.all([
    rpcList<HrFinalLeave>(supabase, "leave_hr_final_waiting", parseHrFinalLeave),
    rpcList<CorrectionNotice>(supabase, "hr_correction_notices_list", parseCorrectionNotices),
    rpcList<PayProgress>(supabase, "pay_change_progress", parsePayProgress),
    loadExitCorrections(supabase, isExecutive),
    rpcList<AttendanceGap>(supabase, "hr_attendance_gap_list", parseAttendanceGaps),
    rpcList<AttentionItem>(supabase, "hr_attention_items", parseAttentionItems),
  ]);
  return { hrLeave, notices, pay, exits, gaps, overdue };
}
export type RoundALoad = Awaited<ReturnType<typeof loadRoundA>>;

/** Something here waits on the viewer (or could not be read), so the page must not say nothing is waiting. */
export function roundAWaiting(load: RoundALoad): boolean {
  const some = <T,>(l: Load<T>, mine: (r: T) => boolean) => l.state === "failed" || (l.state === "ok" && l.rows.some(mine));
  return some(load.overdue, () => true) || some(load.gaps, (g) => !!(g.can_respond || g.can_resolve)) || some(load.hrLeave, () => true) || some(load.pay, (r) => r.can_authorise === true) || some(load.exits, () => true)
    || some(load.notices, (n) => !!(n.can_apply || n.can_respond || n.can_record_answer || (n.can_resolve && (n.status === "disputed" || n.status === "needs_review" || n.status === "referred"))));
}

const Failed = ({ title, what }: { title: string; what: string }) => (
  <Card><CardHeader><CardTitle>{title}</CardTitle></CardHeader><CardContent><LoadError what={what} retryHref="/approvals" note="This does not mean there is nothing waiting." /></CardContent></Card>
);
const day = (from: string, to: string) => (from === to ? from : `${from} to ${to}`);
const money = (n: number | string | null, currency: string | null) => (n === null ? "none" : `${currency ?? ""} ${Number(n).toLocaleString("en-GB")}`.trim());
const allowances = (a: Record<string, unknown> | null) => Object.entries(a ?? {}).map(([k, v]) => `${k.replace(/_/g, " ")} ${String(v)}`).join(", ") || "none";

export function RoundASections({ load, viewerUserId, timeZone = "Asia/Dubai" }: { load: RoundALoad; viewerUserId?: string; timeZone?: string }) {
  const { hrLeave, notices, pay, exits, gaps, overdue } = load;
  return (
    <>
      {overdue.state === "failed" ? <Failed title="Needs attention" what="the items that need attention" /> : overdue.state === "ok" && overdue.rows.length > 0 ? (
        <Card data-testid="needs-attention">
          <CardHeader><CardTitle>Needs attention ({overdue.rows.length})</CardTitle></CardHeader>
          <CardContent className="space-y-2 text-sm">
            <p className="text-muted-foreground">Nothing here is approved, refused or applied automatically.</p>
            <ul className="space-y-3">
              {overdue.rows.map((r) => {
                const next = attentionNext(r);
                return (
                  <li key={`${r.kind}:${r.ref_id}`} className="space-y-1 [overflow-wrap:anywhere]">
                    <p><strong className="text-warning">{PROBLEM_WORDS[r.problem]}</strong> · {KIND_WORDS[r.kind]} · {subjectWords(r.subject)}{r.date ? `, ${dateText(r.date)}` : ""}{r.waiting_for ? ` · waiting for ${r.waiting_for}` : ""} · {r.working_days === null ? "age in working days not counted" : `${r.working_days} working day${r.working_days === 1 ? "" : "s"}`}, since {momentDateText(r.since, timeZone)}</p>
                    <p>{next.words}{next.href ? <> <Link className="inline-flex min-h-11 items-center text-accent underline underline-offset-2 sm:min-h-0" href={next.href}>{next.link}</Link></> : null}</p>
                  </li>
                );
              })}
            </ul>
          </CardContent>
        </Card>
      ) : null}

      {hrLeave.state === "failed" ? <Failed title="Leave waiting for HR's decision" what="the leave waiting for HR" /> : hrLeave.state === "ok" && hrLeave.rows.length > 0 ? (
        <Card data-testid="hr-final-leave">
          <CardHeader><CardTitle>Leave waiting for HR&apos;s decision</CardTitle></CardHeader>
          <CardContent className="space-y-4">
            <p className="text-sm text-muted-foreground">The manager has confirmed cover. One decision here settles the request; refusing it ends it.</p>
            <ul className="space-y-4">
              {hrLeave.rows.map((r) => (
                <li key={r.approval_id} data-actionable className="space-y-2 rounded-md border p-3 text-sm [overflow-wrap:anywhere]">
                  <p><strong>{r.employee_name}</strong> <span className="text-muted-foreground">· {leaveTypeLabel(r.leave_type_code)} · {day(r.start_date, r.end_date)} · {Number(r.total_days)} day{Number(r.total_days) === 1 ? "" : "s"} · with HR {waitingSince(r.step_since)}</span></p>
                  <p><span className="text-muted-foreground">Why HR decides: </span>{r.reasons.map((x) => x.label).join("; ")}.</p>
                  <p><span className="text-muted-foreground">Cover confirmed by: </span>{r.manager_name ?? "name not recorded"}{r.manager_note ? `: ${r.manager_note}` : ""}</p>
                  {r.reason ? <p><span className="text-muted-foreground">Employee&apos;s reason: </span>{r.reason}</p> : null}
                  {r.finance_waiting ? <p className="text-warning">Finance also has to review an affected payroll month before this can be approved.</p> : null}
                  <DecisionButtons approvalId={r.approval_id} reasonRequired />
                </li>
              ))}
            </ul>
          </CardContent>
        </Card>
      ) : null}

      {exits.state === "failed" ? <Failed title="Corrected last days waiting for you" what="the corrected last days" /> : exits.state === "ok" && exits.rows.length > 0 ? (
        <Card data-testid="exit-corrections-waiting">
          <CardHeader><CardTitle>Corrected last days waiting for a CEO or CTO</CardTitle></CardHeader>
          <CardContent>
            <ul className="space-y-3">
              {exits.rows.map((r) => (
                <li key={r.id} data-actionable={r.prepared_by !== viewerUserId || undefined} className="space-y-1 text-sm">
                  <p><strong>{r.employees ? `${r.employees.first_name} ${r.employees.last_name}` : "Name not available"}</strong> <span className="text-muted-foreground">· recorded {r.original_last_day}, proposed {r.proposed_last_day} · waiting {waitingSince(r.prepared_at)}</span></p>
                  <p><span className="text-muted-foreground">HR&apos;s reason: </span>{r.reason}</p>
                  <Link className="inline-flex min-h-11 items-center text-accent underline underline-offset-2" href={`/employees/${r.employee_id}`}>Open the record to decide</Link>
                </li>
              ))}
            </ul>
          </CardContent>
        </Card>
      ) : null}

      {pay.state === "failed" ? <Failed title="Pay terms and their checks" what="the pay changes waiting" /> : pay.state === "ok" && pay.rows.length > 0 ? (
        <Card data-testid="pay-authority">
          <CardHeader><CardTitle>New pay terms: authorisation and Finance check</CardTitle></CardHeader>
          <CardContent>
            <ul className="space-y-4">
              {pay.rows.map((r) => (
                <li key={r.id} data-actionable={r.can_authorise === true || undefined} className="space-y-1 rounded-md border p-3 text-sm [overflow-wrap:anywhere]">
                  <p><strong>{r.employee_name}</strong> <span className="text-muted-foreground">· from {dateText(r.effective_date)} · prepared by {r.prepared_by ?? "HR"} · waiting {waitingSince(r.prepared_at)}</span></p>
                  <p>Basic: {money(r.current_base, r.currency)} → <strong>{money(r.proposed_base, r.currency)}</strong>. Allowances: {allowances(r.current_allowances)} → {allowances(r.proposed_allowances)}.</p>
                  <p><span className="text-muted-foreground">Reason: </span>{r.reason}</p>
                  <p>{r.needs_authority && !r.authorised_by
                    ? `Waiting for ${r.founder_names ?? "a CEO or CTO for all companies (none is available)"} · CEO or CTO to authorise.`
                    : `${r.authorised_by ? `Authorised by ${r.authorised_by}. ` : ""}Waiting for ${r.finance_names ?? "a Finance person who did not prepare it (none is set up)"} · Finance to check.`}</p>
                  {r.can_authorise ? <AuthorisePayForm approvalId={r.id} name={r.employee_name} /> : null}
                </li>
              ))}
            </ul>
          </CardContent>
        </Card>
      ) : null}

      {gaps.state === "failed" ? <Failed title="Missing attendance" what="the missing attendance reports" /> : gaps.state === "ok" && gaps.rows.length > 0 ? (
        <Card data-testid="attendance-gaps">
          <CardHeader><CardTitle>Missing attendance</CardTitle></CardHeader>
          <CardContent>
            <ul className="space-y-4">
              {gaps.rows.map((g) => (
                <li key={g.id} data-actionable={g.can_respond || g.can_resolve || undefined} className="space-y-1 rounded-md border p-3 text-sm [overflow-wrap:anywhere]">
                  <p><strong>{g.mine ? "Your report" : g.employee_name}</strong> <span className="text-muted-foreground">· {dateText(g.work_date)}, {g.from_time.slice(0, 5)} to {g.to_time.slice(0, 5)}{g.project_name ? ` · ${g.project_name}` : ""}</span></p>
                  <p>{g.facts}</p>
                  <p className="text-muted-foreground">{gapWaiting(g)}</p>
                  {g.route_note ? <p className="text-warning">{g.route_note}</p> : null}
                  {g.reviewer_answer?.startsWith("Not confirmed") ? <p className="text-warning">The reviewer did not confirm this report.</p> : null}
                  {g.reviewer_answer ? <p><span className="text-muted-foreground">Answer: </span>{g.reviewer_answer}</p> : null}
                  {g.resolution_note ? <p><span className="text-muted-foreground">HR: </span>{g.resolution_note}</p> : null}
                  {g.can_respond ? <GapAnswerForm gapId={g.id} canRespond /> : g.can_resolve ? <GapAnswerForm gapId={g.id} canRespond={false} /> : null}
                </li>
              ))}
            </ul>
          </CardContent>
        </Card>
      ) : null}

      <CorrectionNotices load={notices} />
    </>
  );
}

/** "Payroll 2026-12, ..." names its month in words. */
const subjectWords = (subject: string) => subject.replace(/^Payroll (\d{4})-(\d{2})\b/, (_, y: string, m: string) => `Payroll ${new Intl.DateTimeFormat("en-GB", { month: "short", year: "numeric", timeZone: "UTC" }).format(new Date(Date.UTC(Number(y), Number(m) - 1, 1)))}`);

/** The stored effect sentence, shown with the app's own date and status words. Display only: the record keeps what was written. */
const effectWords = (effect: string, applied: boolean) => (applied ? effect.replace("would change from", "changed from").replace("would be removed", "was removed") : effect).replace(/\b\d{4}-\d{2}-\d{2}\b/g, (d) => dateText(d)).replace(/\b(partial_day|not_recorded)\b/g, (w) => w.replace("_", " ")).replace(/\b(\d+)\.00 h\b/g, "$1 h");

/** Where the item stands, addressed to the reader, with the next step where the workflow has exactly one. */
const noticeStatus = (n: CorrectionNotice) => {
  if (n.status === "awaiting_employee" && n.mine) return "Waiting for your answer";
  if (n.status === "confirmed" && !n.effective && n.change_kind) return n.mine ? "You confirmed it. HR applies it next; nothing changes until then." : "Confirmed by the employee. HR applies it or withdraws it.";
  if (n.status === "confirmed" && n.mine) return "You confirmed it";
  return NOTICE_STATUS[n.status] ?? n.status;
};

export function CorrectionNotices({ load }: { load: Load<CorrectionNotice> }) {
  if (load.state === "absent") return null;
  if (load.state === "failed") return <Failed title="Changes to records" what="the changes to records" />;
  if (load.rows.length === 0) return null;
  return (
    <Card data-testid="correction-notices">
      <CardHeader><CardTitle>Changes to records</CardTitle></CardHeader>
      <CardContent>
        <ul className="space-y-4">
          {load.rows.map((n) => (
            <li key={n.id} id={`change-${n.id}`} data-actionable={noticeIsMine(n) || undefined} className="scroll-mt-16 space-y-1 rounded-md border p-3 text-sm [overflow-wrap:anywhere]">
              <p><strong>{n.mine ? "Your record" : n.employee_name}</strong> <span className="text-muted-foreground">· {n.effective ? "changed" : "proposed"} by {n.changed_by ?? "HR"} on {localDateTime(n.changed_at, n.time_zone)}</span></p>
              <p>{effectWords(n.mine ? n.effect : n.effect.replace(/^Your /, "Their "), Boolean(n.effective))}</p>
              <NoticeComparison notice={n} />
              {n.reason ? <p><span className="text-muted-foreground">Reason: </span>{n.reason}</p> : null}
              <p className="text-muted-foreground">{noticeStatus(n)}{n.resolved_by ? ` · decided by ${n.resolved_by}` : ""}</p>
              {n.response_note ? <p><span className="text-muted-foreground">Concern: </span>{n.response_note}{n.response_suggestion ? ` Suggested: ${n.response_suggestion}` : ""}</p> : null}
              {n.resolution_note ? <p><span className="text-muted-foreground">Outcome: </span>{n.resolution_note}</p> : null}
              {n.mine && !n.can_respond && ["confirmed", "cleared", "upheld", "noted"].includes(n.status) ? <p className="text-muted-foreground">Still wrong? Ask HR. This answer stays on record.</p> : null}
              {(n.facts ?? []).map((f, i) => <p key={i}><span className="text-muted-foreground">Facts from {f.by ?? "a colleague"}: </span>{f.note}</p>)}
              {n.can_apply && n.subject_id ? <ApplyChangeForm changeId={n.subject_id} noticeId={n.id} revision={n.revision} /> : null}
              {n.can_withdraw && n.subject_id ? <WithdrawChangeForm changeId={n.subject_id} noticeId={n.id} revision={n.revision} /> : null}
              {n.can_add_facts ? <FactsForm noticeId={n.id} revision={n.revision} /> : null}
              {n.can_respond || n.can_record_answer ? <CorrectionAnswerForm noticeId={n.id} revision={n.revision} offline={!!n.can_record_answer} /> : null}
              {(n.can_resolve || n.can_refer) && (n.status === "disputed" || n.status === "needs_review" || n.status === "referred" || (n.adverse && !n.effective)) ? (
                <CorrectionReviewForm noticeId={n.id} revision={n.revision} canResolve={n.can_resolve} canRefer={!!n.can_refer} />
              ) : null}
            </li>
          ))}
        </ul>
      </CardContent>
    </Card>
  );
}
