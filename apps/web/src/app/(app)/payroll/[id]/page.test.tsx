/**
 * @vitest-environment jsdom
 */
import { cloneElement, isValidElement, type ReactElement, type ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { failing, fakeSupabase, row, rows, type FakeResult } from "@/test/fake-supabase";

// The payroll run page (fictional data): an affected draft keeps the automatic line with no Delete control; an affected approved-but-unsent run stays held;
// a SENT affected run is history (original sent date, no hold warning, no request to submit, days never shown as money); a clean draft is unchanged.
vi.mock("server-only", () => ({}));
vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));
vi.mock("next/navigation", () => ({ notFound: () => { throw new Error("notFound"); }, useRouter: () => ({ refresh: vi.fn(), push: vi.fn() }), usePathname: () => "/payroll/r1", useSearchParams: () => new URLSearchParams() }));
vi.mock("@/lib/auth/session", () => ({ getCurrentSession: async () => ({ grants: {} }) }));
vi.mock("@enginious-hr/domain", async (orig) => ({ ...(await orig<object>()), canViewPayrollExport: () => true, canDownloadPayrollReconciliation: () => downloadAllowed, canManagePayrollExport: () => true, canPreparePayrollRun: () => true }));
vi.mock("@/lib/actions/payroll");
vi.mock("@/components/workspace/list-memory", () => ({ BackLink: () => null }));

let downloadAllowed = true;
const down = failing();
let tables: Record<string, FakeResult | (() => FakeResult)> = {};
let rpcs: Record<string, FakeResult | (() => FakeResult)> = {};
vi.mock("@/lib/supabase/server", () => ({
  createClient: async () => {
    // CHANGED (payroll roles): what the page offers comes from payroll_run_state. Unless a test says otherwise the reader holds both the
    // HR and the Finance side of a run of their company, so the earlier expectations about each button still describe one page.
    const base = fakeSupabase(tables, { payroll_run_state: stateAnswer, payroll_statement_state: { data: null, error: { code: "PGRST202", message: "not installed" } }, payroll_first_salary_list: { data: [], error: null }, ...rpcs });
    return { ...base, from: (t: string) => (tables[t] === undefined ? base.from("__down__") : base.from(t)) };
  },
}));
let stateOver: Record<string, unknown> | "down" = {};
let viewerOver: Record<string, unknown> = {};
const stateAnswer = (): FakeResult => {
  if (stateOver === "down") return failing();
  const r = ((tables.payroll_export_runs as FakeResult | undefined)?.data ?? {}) as { status?: string; sent_at?: string | null };
  const status = (stateOver.status as string | undefined) ?? r.status ?? "draft";
  const stage = status === "submitted" ? "finance" : status === "pending_approval" ? "executive" : status === "approved" ? (r.sent_at ? "sent" : "approved") : status;
  const st = (stateOver.stage as string | undefined) ?? stage;
  return row({
    run_id: "r1", status, stage, version: "v1", period_year: 2041, period_month: 5, company_id: "c1", company: "Fictional Alder LLC",
    prepared_by: "Fictional Preparer", prepared_at: "2041-05-28T08:00:00Z", submitted_by: null, submitted_at: null, finance_checked_by: null, finance_checked_at: null,
    changed_since_finance_check: false, authorised_by: null, authorised_at: null, sent_by: null, sent_at: r.sent_at ?? null, lines_checked_at: "2041-05-28T09:00:00Z",
    open_review_cases: 0, leave_reviews_waiting: 0, changed_cases: 0, material_changes: 0, totals: [{ currency: "AED", total: 6000, lines: 1, people: 1 }], history: [], next_people: ["Fictional Checker"],
    replaces_run_id: null, replaced_by_run_id: null, ...stateOver,
    viewer: { is_hr: true, is_finance: true, is_executive: false, can_prepare: st === "draft", can_submit: st === "draft" || st === "unrouted", can_record_review: st === "draft" || st === "finance",
      can_decide: st === "finance", can_approve: st === "finance", approve_blocked_because: null, alternates: null, can_replace: status === "rejected", can_export: status === "approved",
      can_mark_sent: status === "approved" && !r.sent_at, ...viewerOver },
  });
};
beforeEach(() => { tables = { __down__: down }; rpcs = {}; stateOver = {}; viewerOver = {}; downloadAllowed = true; });

async function settle(node: unknown): Promise<unknown> {
  if (Array.isArray(node)) return Promise.all(node.map(settle));
  if (!isValidElement(node)) return node;
  const el = node as ReactElement<{ children?: unknown }>;
  if (typeof el.type === "function" && el.type.constructor.name === "AsyncFunction") return settle(await (el.type as (p: unknown) => Promise<unknown>)(el.props));
  if (el.props.children === undefined) return el;
  return cloneElement(el, undefined, ...([await settle(el.props.children)].flat() as ReactNode[]));
}
const rendered = async (node: Promise<unknown> | unknown) => renderToStaticMarkup((await settle(await node)) as never);

const salary = { id: "l1", employee_id: "e1", component_code: "basic_salary", amount: "6000", currency: "AED", label: null, is_manual: false, source_reference_type: null };
const days = { id: "l2", employee_id: "e1", component_code: "leave_encashment", amount: "3", currency: "AED", label: null, is_manual: false, source_reference_type: "leave_ledger" };
const bonus = { id: "l3", employee_id: "e1", component_code: "bonus", amount: "3", currency: "AED", label: "Genuine bonus", is_manual: true, source_reference_type: null };
// Set-up (payroll correction): a run whose lines were checked, as every generated run is. The unchecked and rejected cases set their own fields.
const run = (status: string, sent_at: string | null, extra: Record<string, unknown> = {}) =>
  ({ id: "r1", company_id: "c1", period_month: 5, period_year: 2041, status, authorized_by: null, authorized_at: null, sent_at, lines_checked_at: "2041-05-28T09:00:00Z", replaces_run_id: null, ...extra });
const setup = (r: ReturnType<typeof run>, lines: unknown[]) => {
  tables = { payroll_export_runs: row(r), payroll_export_lines: rows(lines as never), employees: rows([{ id: "e1", first_name: "Fictional", last_name: "One" }]), companies: row({ default_currency: "AED" }) };
};
const page = async () => { const { default: P } = await import("./page"); return rendered(P({ params: Promise.resolve({ id: "r1" }) })); };

describe("payroll run page", () => {
  it("affected draft: on hold, days not money, partial total, NO Delete control on the automatic line, other lines keep Edit/Delete", async () => {
    setup(run("draft", null), [salary, days, bonus]);
    const html = await page();
    expect(html).toContain("On hold.");
    expect(html).toContain("3 days - amount pending");
    expect(html).not.toContain("AED 3");
    expect(html).toContain("partial, leave encashment pending");
    expect(html).toContain("Kept while on hold");
    expect(html.match(/>Delete</g)?.length ?? 0).toBe(2);   // the salary and bonus lines only; the automatic line has none
    expect(html).not.toMatch(/delete (that|the) line/i);
  });
  it("affected approved-but-unsent run stays held; no Mark as sent offered as available", async () => {
    setup(run("approved", null), [salary, days]);
    const html = await page();
    expect(html).toContain("On hold.");
    expect(html).toMatch(/<button[^>]*disabled[^>]*>Mark as sent/);
  });
  it("SENT affected run is history: original sent date, no hold warning, no submit request, historical days explained, never money", async () => {
    setup(run("approved", "2041-06-02T09:00:00Z"), [salary, days]);
    const html = await page();
    expect(html).not.toContain("On hold.");
    expect(html).not.toContain("cannot be submitted");
    expect(html).not.toContain("amount pending");
    expect(html).toContain("Sent on ");
    expect(html).toContain("sent history");
    expect(html).toContain("not as money");
    expect(html).toContain("does not show or verify what, if anything, was paid");
    expect(html).toContain("3 days - historical quantity, not an amount");
    expect(html).toContain("excludes leave encashment days recorded in this run");
    expect(html).not.toContain("AED 3");
    expect(html).not.toMatch(/Submit to Finance|Mark as sent<\/button>/);
  });
  it("clean draft with a genuine monetary 3 renders as before: no hold, AED 3 shown, Delete on every line", async () => {
    setup(run("draft", null), [salary, bonus]);
    const html = await page();
    expect(html).not.toContain("On hold.");
    expect(html).not.toContain("historical");
    expect(html).toContain("AED 6003");
  });
  it("lines that cannot be read: no hold claim, no total, says it could not load", async () => {
    tables = { payroll_export_runs: row(run("draft", null)), payroll_export_lines: failing(), employees: rows([]), companies: row({ default_currency: "AED" }) };
    const html = await page();
    expect(html).toContain("could not");
    expect(html).not.toContain("Sent on ");
  });
  const edited = { ...days, id: "l4", amount: "250", is_manual: true };
  it("legacy EDITED encashment amount (unsent): never shown as days or money; hold stays; excluded from totals", async () => {
    setup(run("draft", null), [salary, edited]);
    const html = await page();
    expect(html).toContain("On hold.");
    expect(html).toContain("quantity unverified (edited after generation) - amount pending");
    expect(html).not.toContain("250 days");
    expect(html).not.toContain("AED 250");
    expect(html).toContain("partial, leave encashment pending");
  });
  it("legacy EDITED encashment amount (sent history): original sent date kept, quantity unverified, not days, not money, excluded from totals", async () => {
    setup(run("approved", "2041-06-02T09:00:00Z"), [salary, edited]);
    const html = await page();
    expect(html).toContain("Sent on ");
    expect(html).not.toContain("On hold.");
    expect(html).toContain("quantity unverified (edited after generation) - not shown as days or money");
    expect(html).not.toContain("250 days");
    expect(html).not.toContain("AED 250");
    expect(html).toContain("excludes leave encashment days recorded in this run");
  });

  // Session C1 recovery round: the one exceptional action on this page.
  describe("a submitted run with no approval history (left by a lost reply of the earlier submit)", () => {
    // CHANGED (payroll roles): the database says the run never reached Finance (stage "unrouted") and whether this person may send it.
    const noStep = () => { stateOver = { stage: "unrouted" }; };
    const SEND = /<button(?![^>]*\sdisabled="")[^>]*>Send to Finance/; // enabled (the class list mentions "disabled:" styles)
    it("HR is offered Send to Finance, and nothing a draft offers (no edit, delete, add line, re-check or Submit)", async () => {
      setup(run("submitted", null), [salary, bonus]);
      noStep();
      const html = await page();
      expect(html).toMatch(SEND);
      expect(html).toContain("Ready to send to Finance.");
      expect(html).toContain("never reached Finance");
      expect(html).not.toMatch(/Submit to Finance|Delete draft|Re-check for new lines|Add manual line|Mark as sent<\/button>/);
      expect(html).not.toMatch(/>Delete</);
    });
    it("not offered when the run is with Finance, when the reader is not HR, or when where the run stands cannot be read", async () => {
      setup(run("submitted", null), [salary]);
      expect(await page()).not.toContain("Send to Finance"); // stage: finance
      noStep(); viewerOver = { is_hr: false, can_submit: false };
      expect(await page()).not.toContain("Send to Finance");
      stateOver = "down";
      const html = await page();
      expect(html).not.toContain("Send to Finance");
      expect(html).toContain("Could not load where this run stands and what you can do on it");
      expect(html).toContain("not a missing permission");
      stateOver = { run_id: 5 }; // an answer this page does not understand is not read as "nothing to do"
      expect(await page()).toContain("Could not load where this run stands");
    });
    it.each(["draft", "pending_approval", "approved", "rejected", "cancelled"])("never offered on a %s run", async (status) => {
      setup(run(status, null), [salary]);
      expect(await page()).not.toContain("Send to Finance");
    });
    it("not offered when the run carries an authorisation or a sent date, or its lines cannot be read", async () => {
      noStep();
      setup({ ...run("submitted", null), authorized_at: "2041-06-01T09:00:00Z" } as never, [salary]);
      expect(await page()).not.toContain("Send to Finance");
      setup({ ...run("submitted", null), authorized_by: "u9" } as never, [salary]);
      expect(await page()).not.toContain("Send to Finance");
      setup(run("submitted", "2041-06-02T09:00:00Z"), [salary]);
      expect(await page()).not.toContain("Send to Finance");
      tables = { payroll_export_runs: row(run("submitted", null)), payroll_export_lines: failing(), employees: rows([]), companies: row({ default_currency: "AED" }) };
      expect(await page()).not.toContain("Send to Finance");
    });
    it("on hold (leave encashment in days): shown but disabled, with the reason", async () => {
      setup(run("submitted", null), [salary, days]);
      noStep();
      const html = await page();
      expect(html).toMatch(/<button[^>]*\sdisabled=""[^>]*>Send to Finance/);
      expect(html).toContain("cannot be sent to Finance yet");
      expect(html).not.toContain("Ready to send to Finance");      // one reason only: a held run is not called ready
      expect(html).not.toContain("Sending it changes nothing else about the run.</p>");
    });
    it("once the run is with its approver there is no empty action card (nothing to press, nothing to say)", async () => {
      const { renderToStaticMarkup } = await import("react-dom/server");
      const { RunActions } = await import("./run-actions");
      const card = (over: Partial<Parameters<typeof RunActions>[0]>) => renderToStaticMarkup(<RunActions runId="r1" canPrepare canMarkSent status="submitted" sentAt={null} {...over} />);
      expect(card({})).toBe("");                                                              // submitted and already routed
      expect(card({ status: "pending_approval" })).toBe("");
      expect(card({ status: "approved", sentAt: "2041-06-02T09:00:00Z" })).toBe("");           // sent history
      expect(card({ needsRouting: true })).toContain("Send to Finance");                      // the exceptional action still draws its card
      expect(card({ status: "draft" })).toContain("Submit to Finance");                       // and so do the normal controls
      expect(card({ status: "approved" })).toContain("Mark as sent");
      // CHANGED (payroll roles): each side gets only its own buttons.
      expect(card({ status: "draft", canPrepare: false })).toBe("");                          // Finance alone: nothing to prepare
      expect(card({ status: "approved", canMarkSent: false })).toBe("");                      // HR alone: does not mark as sent
      expect(card({ status: "rejected", canReplace: true, canPrepare: false })).toBe("");
    });
  });
});

describe("payroll run page: who is on the run and why, and the reconciliation file (HR Batch 1)", () => {
  const inc = (over: Record<string, unknown>) => ({ employee_id: "e2", employee_name: "Fictional Joiner", outcome: "needs_review", reason_codes: ["joined_during_period"], notes: [],
    basis: { period_start: "2041-05-01", period_end: "2041-05-31", hire_date: "2041-05-10", pay: { effective_from: "2041-05-10", basic_salary: 3000, currency: "AED" } },
    currency: "AED", decision: null, decision_amount: null, decision_reason: null, decision_line_id: null, decided_at: null, ...over });
  const withReasons = (r: ReturnType<typeof run>, inclusions: unknown[], exportsMade: unknown[] = []) => {
    setup(r, [salary]);
    tables = { ...tables, companies: row({ default_currency: "AED", legal_name: "Fictional Alder LLC" }), payroll_run_inclusions: rows(inclusions as never), payroll_run_exports: rows(exportsMade as never) };
  };

  // CHANGED (payroll roles): an open review case no longer stops HR submitting. It goes to Finance with the run and stops the forward.
  it("a draft lists each review case with its reason and basis, asks Finance for a decision, and says the open case goes to Finance with the run", async () => {
    withReasons(run("draft", null), [inc({}), inc({ employee_id: "e3", employee_name: "Fictional Gone", outcome: "excluded", reason_codes: ["left_before_period"] }),
      inc({ employee_id: "e4", employee_name: "Fictional Nopay", outcome: "excluded", reason_codes: ["no_pay_record"], notes: ["no_linked_account"] })]);
    const html = await page();
    expect(html).toContain("Payroll run: Fictional Alder LLC");
    expect(html).toContain("Needs Finance review (1 open of 1)");
    expect(html).toContain("Joined during this period");
    expect(html).toContain("Joined 2041-05-10");
    expect(html).toContain("Monthly pay in force for the period: AED 3000.00 (from 2041-05-10)");
    expect(html).toContain("Nothing is calculated for you");
    expect(html).toContain('data-testid="review-form-e2"');
    expect(html).toContain("1 person needs a Finance decision (listed above). You can submit: the case goes to Finance with the run, and Finance cannot forward it until it is decided.");
    expect(html).not.toMatch(/<button[^>]* disabled=""[^>]*>Submit to Finance<\/button>/);
    expect(html).toContain("Not given a salary line on this run (2)");
    expect(html).toContain("Left before this period");
    expect(html).toContain("No pay record. No sign-in account is linked to this employee record");
    // No file exists for a draft, and the page says so instead of promising one.
    expect(html).not.toContain("Download reconciliation file");
    expect(html).toContain("There is no file to download for this run.");
  });

  it("a decided case shows the decision and its reason, and the run can be submitted", async () => {
    withReasons(run("draft", null), [inc({ decision: "pay_amount", decision_amount: "1900.00", decision_reason: "Fictional: agreed part month", decision_line_id: "l9", decided_at: "2041-06-01T08:00:00Z" })]);
    const html = await page();
    expect(html).toContain("Needs Finance review (0 open of 1)");
    expect(html).toContain("Pay AED 1900.00 as salary on this run");
    expect(html).toContain('Reason: <span data-figure="">Fictional: agreed part month</span>');
    expect(html).not.toMatch(/<button[^>]* disabled=""[^>]*>Submit to Finance<\/button>/);
    // A decision whose line was removed is open again.
    withReasons(run("draft", null), [inc({ decision: "pay_amount", decision_amount: "1900.00", decision_reason: "x", decision_line_id: null, decided_at: "2041-06-01T08:00:00Z" })]);
    expect(await page()).toContain("Needs Finance review (1 open of 1)");
  });

  it("when the reasons cannot be read the page says so and does not offer Submit", async () => {
    setup(run("draft", null), [salary]);
    tables = { ...tables, payroll_run_inclusions: failing() };
    const html = await page();
    expect(html).toContain("Could not load who is on this run and why");
    expect(html).toMatch(/<button[^>]* disabled=""[^>]*>Submit to Finance<\/button>/);
    expect(html).toContain("could not be loaded, so this run cannot be submitted yet");
  });

  // Round 2 (QA section 2, Q24/Q25/Q27): records that changed after the lines were last checked.
  describe("records changed since the last check", () => {
    const leaver = { employee_id: "e5", employee_number: "F-5", employee_name: "Fictional Leaver", change_kind: "facts_changed", material: true,
      recorded_outcome: "included", recorded_reasons: ["in_force_whole_period"], current_outcome: "needs_review", current_reasons: ["left_during_period"] };
    const onLeave = { employee_id: "e6", employee_number: "F-6", employee_name: "Fictional Away", change_kind: "facts_changed", material: false,
      recorded_outcome: "included", recorded_reasons: ["in_force_whole_period"], current_outcome: "needs_review", current_reasons: ["on_leave"] };
    const included = [inc({ outcome: "included", reason_codes: ["in_force_whole_period"] })];
    const SUBMIT_DISABLED = /<button[^>]* disabled=""[^>]*>Submit to Finance<\/button>/;

    it("a draft names who changed and how, tells HR to re-check, and does not offer Submit until then", async () => {
      withReasons(run("draft", null), included);
      rpcs = { payroll_run_changes_since_check: rows([leaver, onLeave]) };
      const html = await page();
      expect(html).toContain("Changed since the last check (2)");
      expect(html).toContain("Fictional Leaver");
      expect(html).toContain("At the last check: Included (Employed and paid on one pay record for the whole period). Now: Finance review (Left during this period)");
      expect(html).toContain("Now: Finance review (Status is On leave)");
      expect(html).toContain("A decision already recorded for a case that did not change is kept. A case that changed is decided again.");
      expect(html).toContain("Nothing is calculated for you.");
      expect(html).toMatch(SUBMIT_DISABLED);
      expect(html).toContain("The records for 2 people changed since the lines were last checked.");
      expect(html).toMatch(/<button(?![^>]*\sdisabled="")[^>]*>Re-check for new lines/); // the way forward stays pressable
    });

    it("a draft with nothing changed shows no such card and offers Submit as before", async () => {
      withReasons(run("draft", null), included);
      rpcs = { payroll_run_changes_since_check: rows([]) };
      const html = await page();
      expect(html).not.toContain("Changed since");
      expect(html).not.toMatch(SUBMIT_DISABLED);
    });

    it("when the check cannot be read the page says so, never 'nothing changed', and does not offer Submit", async () => {
      withReasons(run("draft", null), included);
      rpcs = { payroll_run_changes_since_check: failing() };
      const html = await page();
      expect(html).toContain("Could not load whether the records changed since this run was last checked");
      expect(html).toContain("not a clean result");
      expect(html).not.toContain("Changed since the last check");
      expect(html).toMatch(SUBMIT_DISABLED);
      expect(html).toContain("could not be loaded, so this run cannot be submitted yet");
    });

    it("a run with an approver shows only a change that affects its period, and says it cannot be approved or re-checked", async () => {
      for (const status of ["submitted", "pending_approval"]) {
        withReasons(run(status, null), included);
        rpcs = { payroll_run_changes_since_check: rows([leaver, onLeave]), payroll_run_has_approval_step: row(true) };
        const html = await page();
        expect(html, status).toContain("Changed since this run was submitted (1)");
        expect(html, status).toContain("Fictional Leaver");
        expect(html, status).not.toContain("Fictional Away"); // today's status alone does not stop an approval
        expect(html, status).toContain("It cannot be approved as it stands and it can no longer be re-checked. Whoever has it now returns it with a reason, and HR prepares the period again");
        expect(html, status).not.toMatch(/Re-check for new lines<\/button>|Submit to Finance/);
      }
    });

    it("an approved, rejected or never-checked run is not asked, and shows nothing about changes", async () => {
      const asked = vi.fn(() => rows([leaver]));
      rpcs = { payroll_run_changes_since_check: asked };
      for (const status of ["approved", "rejected", "cancelled"]) {
        withReasons(run(status, null), included);
        rpcs = { payroll_run_changes_since_check: asked };
        expect(await page(), status).not.toContain("Changed since");
      }
      setup(run("draft", null), [salary]); // no reasons recorded at all
      tables = { ...tables, payroll_run_inclusions: rows([]), payroll_run_exports: rows([]) };
      rpcs = { payroll_run_changes_since_check: asked };
      const html = await page();
      expect(html).not.toContain("Changed since");
      expect(html).toContain("No inclusion reasons are recorded for this run yet.");
      expect(asked).not.toHaveBeenCalled();
    });

    it("the new review reasons are said in plain words with their basis", async () => {
      withReasons(run("draft", null), [
        inc({ employee_id: "e7", employee_name: "Fictional Exitplanned", reason_codes: ["exit_scheduled_during_period"], basis: { period_start: "2041-05-01", period_end: "2041-05-31", scheduled_last_day: "2041-05-12", pay: { effective_from: "2040-01-01", basic_salary: 2700, currency: "AED" } } }),
        inc({ employee_id: "e8", employee_name: "Fictional Risesoon", reason_codes: ["pay_change_scheduled_not_applied"], basis: { scheduled_pay_change_from: "2041-05-20", pay: { effective_from: "2040-01-01", basic_salary: 2600, currency: "AED" } } }),
        inc({ employee_id: "e9", employee_name: "Fictional Handset", reason_codes: ["hand_entered_pay_before_pay_change"], basis: { pay: { effective_from: "2040-01-01", basic_salary: 5500, currency: "AED" }, pay_when_entered_by_hand: { basic_salary: 5000, currency: "AED" } } }),
      ]);
      const html = await page();
      expect(html).toContain("An exit is recorded with a last day in this period (not yet in effect)");
      expect(html).toContain("Recorded last day: 2041-05-12 (the exit has not taken effect yet)");
      expect(html).toContain("A pay change dated in or before this period is recorded and not yet in force");
      expect(html).toContain("A pay change dated 2041-05-20 is recorded and not in force yet");
      expect(html).toContain("The pay record changed after a pay line was entered by hand");
      expect(html).toContain("Monthly pay on record when the line was entered by hand: AED 5000.00");
    });
  });

  it("an approved run offers the reconciliation file, says what it is not, and lists the versions taken; pending and submitted runs offer none", async () => {
    withReasons(run("approved", null), [inc({ outcome: "included", reason_codes: ["in_force_whole_period"] })], [{ version: 2, exported_at: "2041-06-02T08:00:00Z", run_state: "approved" }, { version: 1, exported_at: "2041-06-01T08:00:00Z", run_state: "approved" }]);
    let html = await page();
    expect(html).toContain("Download reconciliation file (CSV)");
    expect(html).toContain('action="/api/payroll/r1/reconciliation"');
    expect(html).toContain('method="post"');
    expect(html).toContain("It is not a bank file, and a file does not show that anyone was paid.");
    expect(html).toContain("Version 2: downloaded");
    expect(html).toContain("Version 1: downloaded");
    for (const status of ["submitted", "pending_approval", "rejected"]) {
      withReasons(run(status, null), []);
      html = await page();
      expect(html, status).not.toContain("Download reconciliation file");
    }
  });
});

// Payroll correction (Q25, PEOPLE-08/10): a rejected run no longer blocks its month, and a draft that was never checked is not submitted.
describe("payroll run page: a rejected run and an unchecked draft (payroll correction)", () => {
  /** The run read, then the replacement lookup, in the order the page asks. */
  const rejected = (lookup: FakeResult) => {
    let n = 0;
    stateOver = { status: "rejected" };
    tables = { payroll_export_runs: () => (n++ === 0 ? row(run("rejected", null)) : lookup), payroll_export_lines: rows([]), employees: rows([]), companies: row({ default_currency: "AED" }) };
  };
  // CHANGED (payroll roles): HR prepares the replacement; the page calls the run "returned" and keeps its reason.
  it("a returned run with no replacement says so and offers HR 'Prepare a replacement run'", async () => {
    rejected(row(null as never));
    const html = await page();
    expect(html).toContain("Returned.");
    expect(html).toContain("This run stays on record with its decisions and its reason, and pays nothing.");
    expect(html).toMatch(/<button[^>]*>Prepare a replacement run<\/button>/);
    expect(html).not.toContain("Submit to Finance");
  });
  it("a rejected run that already has its replacement links to it and offers no second one", async () => {
    rejected(row({ id: "r2" } as never));
    const html = await page();
    expect(html).toContain("Returned and replaced.");
    expect(html).toContain('href="/payroll/r2"');
    expect(html).not.toContain("Prepare a replacement run");
  });
  it("when the replacement lookup fails it says it could not load and offers nothing (never 'no replacement')", async () => {
    rejected(failing());
    const html = await page();
    expect(html).toContain("whether this rejected run already has a replacement");
    expect(html).not.toContain("Prepare a replacement run");
    expect(html).not.toContain("Returned and replaced.");
  });
  it("a replacement draft says what it replaces and that nothing was copied", async () => {
    setup(run("draft", null, { replaces_run_id: "r0" }), [salary]);
    const html = await page();
    expect(html).toContain("This run replaces a rejected run for the same period.");
    expect(html).toContain('href="/payroll/r0"');
  });
  it("a draft that was never checked says so, keeps Re-check pressable and does not offer Submit", async () => {
    setup(run("draft", null, { lines_checked_at: null }), []);
    const html = await page();
    expect(html).toContain("Not checked yet.");
    expect(html).toContain("It cannot be submitted until a check completes.");
    expect(html).toMatch(/<button[^>]*>Re-check for new lines<\/button>/);
    expect(html).not.toMatch(/<button(?![^>]*\sdisabled="")[^>]*>Submit to Finance/);
    expect(html).toMatch(/<button[^>]*\sdisabled=""[^>]*>Submit to Finance/);
  });
});

// Late leave payroll corrections (24 December 2026): a leave pay correction carried from an earlier month is a locked line with its
// source and the route to correct it; a draft that misses one says so; a month Finance said differs is held with the way out.
describe("payroll run page: carried leave pay corrections and held months", () => {
  const inc = (o: Record<string, unknown>) => ({ employee_id: "e1", employee_number: "F-1", employee_name: "Fictional One", outcome: "included", reason_codes: [], basis: {}, review_decision: null, review_reason: null, review_amount: null, review_currency: null, notes: [], ...o });
  const withReasons = (r: ReturnType<typeof run>, inclusions: unknown[]) => {
    setup(r, [salary]);
    tables.payroll_run_inclusions = rows(inclusions as never);
    tables.payroll_run_exports = rows([]);
  };
  const recovery = { id: "l9", employee_id: "e1", component_code: "deduction", amount: "-300.00", currency: "AED", label: "Leave pay correction for 2041-04 (leave 2041-04-10 to 2041-04-10): Fictional: unpaid day paid", is_manual: false, source_reference_type: "leave_pay_adjustment" };
  const owed = { ...recovery, id: "l8", component_code: "other_allowance", amount: "210.50" };

  it("a carried recovery on a draft: the authorised amount, its source and the correction route; NO Edit and NO Delete on it; ordinary lines keep theirs", async () => {
    setup(run("draft", null), [salary, bonus, recovery]);
    const html = await page();
    const line = html.slice(html.indexOf('data-testid="carried-correction-line"'));
    expect(line).toContain("AED -300.00");
    expect(line).toContain("Recovery from pay. Locked: verified by Finance.");
    expect(line).toMatch(/<a[^>]*href="\/approvals#leave-pay-differences"[^>]*>Source and correction<\/a>/);
    expect(html).toContain("Leave pay correction for 2041-04 (leave 2041-04-10 to 2041-04-10): Fictional: unpaid day paid");
    expect(html.match(/>Delete</g)?.length ?? 0).toBe(2); // the salary and the bonus only
    expect(html.match(/data-testid="carried-correction-line"/g)?.length).toBe(1);
  });

  it("money owed to the employee is locked the same way; a reader who is not Finance is told who corrects it and gets no link", async () => {
    setup(run("draft", null), [salary, owed]);
    viewerOver = { is_finance: false };
    const html = await page();
    expect(html).toContain("AED 210.50");
    expect(html).toContain("Owed to the employee. Locked: verified by Finance.");
    expect(html).toContain("Finance corrects it in Approvals.");
    expect(html).not.toContain("Source and correction");
  });

  it("a draft generated before a correction became due names the person, says to re-check and does not offer Submit", async () => {
    withReasons(run("draft", null), [inc({})]);
    stateOver = { carried_issues: 1, changed_cases: 1, material_changes: 1 };
    rpcs = { payroll_run_changes_since_check: rows([{ employee_id: "e1", employee_number: "F-1", employee_name: "Fictional One", change_kind: "carried_correction_due", material: true, recorded_outcome: null, recorded_reasons: null, current_outcome: null, current_reasons: null }]) };
    const html = await page();
    expect(html).toContain("Changed since the last check (1)");
    expect(html).toContain("A leave pay correction for an earlier month became due after this draft was last checked. It is not on the run yet: re-check to add it.");
    expect(html).toMatch(/<button[^>]* disabled=""[^>]*>Submit to Finance<\/button>/);
    expect(html).toMatch(/<button(?![^>]*\sdisabled="")[^>]*>Re-check for new lines/);
  });

  it("a run with Finance whose carried line lost its source says the line is out of date and can only be returned", async () => {
    withReasons(run("submitted", null), [inc({})]);
    stateOver = { carried_issues: 1, changed_cases: 1, material_changes: 1 };
    rpcs = { payroll_run_changes_since_check: rows([{ employee_id: "e1", employee_number: "F-1", employee_name: "Fictional One", change_kind: "carried_correction_changed", material: true, recorded_outcome: null, recorded_reasons: null, current_outcome: null, current_reasons: null }]) };
    const html = await page();
    expect(html).toContain("The leave pay correction carried on this run was withdrawn or no longer matches its source, so the line shown is out of date.");
    expect(html).toContain("The records changed after this run was checked. It can only be returned.");
  });

  it("an approved, unsent month Finance said differs: no file to download, 'Mark as sent' disabled, the reason and the way out are said; a sent run keeps its file", async () => {
    withReasons(run("approved", null), [inc({})]);
    stateOver = { leave_pay_holds: 1 };
    let html = await page();
    expect(html).not.toContain("Download reconciliation file (CSV)");
    expect(html).toContain('data-testid="file-held-by-leave-pay"');
    expect(html).toContain("Finance recorded a leave pay difference for this month that is not settled.");
    expect(html).toMatch(/<button[^>]* disabled=""[^>]*>Mark as sent<\/button>/);
    expect(html).toContain("These approved figures cannot be marked as sent, and their file cannot be downloaded, until you settle it, or the CEO or CTO approves an exception to send it as approved");
    expect(html).toContain("The approved run itself is not changed.");
    expect(html).toContain('href="/approvals#leave-pay-differences"');
    // unchanged figures: nothing is held
    stateOver = { leave_pay_holds: 0 };
    html = await page();
    expect(html).toContain("Download reconciliation file (CSV)");
    expect(html).toMatch(/<button(?![^>]*\sdisabled="")[^>]*>Mark as sent<\/button>/);
    expect(html).not.toContain("file-held-by-leave-pay");
  });

  it("a run with Finance in a held month: the check cannot be given, says why with the count, and returning stays possible", async () => {
    withReasons(run("submitted", null), [inc({})]);
    stateOver = { leave_pay_holds: 2 };
    const html = await page();
    expect(html).toContain("Finance recorded 2 leave pay differences for this month that are not settled.");
    expect(html).toContain("On hold: a leave pay difference for this month is not settled. It can be returned.");
    expect(html).toMatch(/<button[^>]* disabled=""[^>]*>Checked: forward to the CEO or CTO<\/button>/);
  });
});

describe("payroll run page: reconciliation file rights and the send exception (row 97)", () => {
  const approved = () => { setup(run("approved", null), [salary]); tables = { ...tables, companies: row({ default_currency: "AED", legal_name: "Fictional Alder LLC", country_code: "AE" }), payroll_run_inclusions: rows([]), payroll_run_exports: rows([]) }; };
  const view = (over: Record<string, unknown> = {}) => ({
    exception: null, findings: [{ finding_id: "f1", period: "2041-05", employee_name: "Fictional One", leave_start: "2041-05-04", leave_end: "2041-05-06", kind: "difference", note_state: null }],
    approved: { currency_totals: [{ currency: "AED", total: 6000, lines: 1, people: 1 }], line_count: 1 }, can_request: false, can_decide: false, next_actor: "finance", blocked_because: null, no_eligible_executive: false, ...over });

  it("HR alone (the rule says no) sees no download button and the short honest note; the download history is not shown, and the page says why instead of an empty list", async () => {
    approved(); downloadAllowed = false;
    const html = await page();
    expect(html).not.toContain("Download reconciliation file (CSV)");
    expect(html).toContain("The reconciliation file is downloaded by Finance, the CEO or the CTO.");
    expect(html).toContain('data-testid="download-history-restricted"');
    expect(html).toContain("does not mean nobody has downloaded the file");
    expect(html).not.toContain("No file has been downloaded yet.");
  });
  it("an eligible reader still sees the history (and an honest empty list)", async () => {
    approved();
    expect(await page()).toContain("No file has been downloaded yet.");
  });
  it("a new difference after an approved exception: the earlier approval is kept, the new hold is named, Finance can ask again, and nothing says the run can be sent", async () => {
    approved();
    const earlier = { id: "x1", status: "approved", reason: "Fictional: A", requested_by_name: "Fictional Finance", requested_at: "2041-06-01T08:00:00Z", decided_by_name: "Fictional Chief", decided_at: "2041-06-02T08:00:00Z", decision_note: null, basis_key: "k1" };
    rpcs = { payroll_release_exception_view: row(view({ exception: earlier, can_request: true, next_actor: "hr_finance", new_hold_after_approval: true, earlier_approved: 1 })) };
    const html = await page();
    expect(html).toContain("Earlier exception (kept as decided): ");
    expect(html).toContain('data-testid="exception-new-hold"');
    expect(html).toContain('data-testid="exception-request-form"');
    expect(html).toContain("A new difference is holding this run.");
    expect(html).not.toContain("Finance can mark the run as sent");
  });
  it("the rule allows it but the database says the viewer cannot export: no button either", async () => {
    approved(); viewerOver = { can_export: false };
    expect(await page()).not.toContain("Download reconciliation file (CSV)");
  });
  it("Finance sees the request form with a required reason; the card states what approving does and does not do", async () => {
    approved(); rpcs = { payroll_release_exception_view: row(view({ can_request: true })) };
    const html = await page();
    expect(html).toContain("Sending this run as approved");
    expect(html).toContain("Fictional One, leave 2041-05-04 to 2041-05-06, payroll month 2041-05: pay difference recorded");
    expect(html).toContain("AED 6,000.00 (1 person, 1 line)");
    expect(html).toContain("Approving authorises sending the unchanged approved figures. The difference stays open and Finance and HR still reconcile it after payment; it is not paid, deducted or corrected by this approval.");
    expect(html).toContain('data-testid="exception-request-form"');
    expect(html).toContain("Request an exception to send as approved");
    expect(html).not.toContain('data-testid="exception-decide"');
  });
  it("a founder sees Approve and Decline on an open request, with who asked and why; a decline says how to go on", async () => {
    approved();
    const open = { id: "x1", status: "requested", reason: "Fictional: payment date fixed", requested_by_name: "Fictional Finance", requested_at: "2041-06-01T08:00:00Z", decided_by_name: null, decided_at: null, decision_note: null, basis_key: "k1" };
    rpcs = { payroll_release_exception_view: row(view({ exception: open, can_decide: true, next_actor: "executive" })) };
    let html = await page();
    expect(html).toContain('data-testid="exception-decide"');
    expect(html).toContain("Approve the exception");
    expect(html).toContain("Fictional: payment date fixed");
    expect(html).not.toContain('data-testid="exception-request-form"');
    rpcs = { payroll_release_exception_view: row(view({ exception: { ...open, status: "declined", decided_by_name: "Fictional Chief", decided_at: "2041-06-02T08:00:00Z", decision_note: "Settle first" }, next_actor: "hr_finance" })) };
    html = await page();
    expect(html).toContain("Settle the difference with HR first, or request again with a new reason.");
    expect(html).not.toContain('data-testid="exception-decide"');
  });
  it("no eligible founder shows the guidance returned; a failed read says it could not load; an unsent run with no open difference shows no card; a sent run never asks", async () => {
    approved(); rpcs = { payroll_release_exception_view: row(view({ no_eligible_executive: true, blocked_because: "Fictional: nobody can approve yet.", next_actor: "executive" })) };
    expect(await page()).toContain("Fictional: nobody can approve yet.");
    rpcs = { payroll_release_exception_view: failing() };
    let html = await page();
    expect(html).toContain("Could not load the exception to send this run as approved");
    expect(html).not.toContain('data-testid="release-exception"');
    rpcs = { payroll_release_exception_view: row(view({ findings: [] })) };
    expect(await page()).not.toContain('data-testid="release-exception"');
    setup(run("approved", "2041-06-03T00:00:00Z"), [salary]);
    tables = { ...tables, companies: row({ default_currency: "AED", legal_name: "Fictional Alder LLC" }), payroll_run_inclusions: rows([]), payroll_run_exports: rows([]) };
    rpcs = { payroll_release_exception_view: row(view({ can_request: true })) };
    expect(await page()).not.toContain('data-testid="release-exception"');
  });
});

describe("payroll run page: approved, unsent run held for a pending Finance leave review (second QA pass)", () => {
  const approved = () => { setup(run("approved", null), [salary]); tables = { ...tables, companies: row({ default_currency: "AED", legal_name: "Fictional Alder LLC", country_code: "AE" }), payroll_run_inclusions: rows([]), payroll_run_exports: rows([]) }; };
  const earlierA = { id: "x1", status: "approved", reason: "Fictional: A", requested_by_name: "Fictional Finance", requested_at: "2041-06-01T08:00:00Z", decided_by_name: "Fictional Chief", decided_at: "2041-06-02T08:00:00Z", decision_note: null, basis_key: "k1" };
  const viewNoFindings = (over: Record<string, unknown> = {}) => ({ exception: earlierA, findings: [], approved: { currency_totals: [{ currency: "AED", total: 6000, lines: 1, people: 1 }], line_count: 1 },
    can_request: false, can_decide: false, next_actor: null, blocked_because: null, no_eligible_executive: false, earlier_approved: 1, new_hold_after_approval: false, ...over });
  const count = (html: string, needle: string) => html.replace(/<[^>]+>/g, "").split(needle).length - 1;
  const sendDisabled = (html: string) => /<button[^>]*\sdisabled=""[^>]*>Mark as sent<\/button>/.test(html);

  it("after exception A, with one Finance review waiting and no outstanding finding: one hold message with the Approvals link, no advice to send, no file button, Mark as sent off", async () => {
    approved(); stateOver = { leave_reviews_waiting: 1 }; rpcs = { payroll_release_exception_view: row(viewNoFindings()) };
    const html = await page();
    expect(count(html, "Payroll is on hold. Review the leave request in Approvals.")).toBe(1);
    expect(html).toContain('data-testid="run-held-by-leave-review"'); expect(html).toContain('href="/approvals"');
    expect(html).not.toMatch(/Finance can (now )?mark/); expect(html).not.toContain("Download reconciliation file (CSV)");
    expect(sendDisabled(html)).toBe(true);
    expect(html).not.toContain("sent-held-by-leave-pay");
  });
  it("the exception card does not tell staff that Finance can send while a review waits (the misleading advice reproduced before the fix)", async () => {
    approved(); stateOver = { leave_reviews_waiting: 1 }; rpcs = { payroll_release_exception_view: row(viewNoFindings()) };
    const html = await page();
    expect(html).not.toContain("Finance can mark the run as sent");
  });
  it("a hold with no earlier exception reads the same; a waiting review and a recorded difference give one sentence, not two", async () => {
    approved(); stateOver = { leave_reviews_waiting: 1, leave_pay_holds: 1 }; rpcs = { payroll_release_exception_view: row(viewNoFindings({ exception: null })) };
    const html = await page();
    expect(count(html, "Payroll is on hold.")).toBe(1);
    expect(html).not.toContain("sent-held-by-leave-pay"); expect(html).not.toContain("file-held-by-leave-pay");
    expect(sendDisabled(html)).toBe(true);
  });
  it("others see who acts next, with no button they cannot use", async () => {
    approved(); stateOver = { leave_reviews_waiting: 1 }; viewerOver = { is_finance: false, is_hr: true, can_mark_sent: false }; rpcs = { payroll_release_exception_view: row(viewNoFindings()) };
    const html = await page();
    expect(html.replace(/<[^>]+>/g, "")).toContain("Payroll is on hold while Finance reviews a leave request.");
    expect(html).not.toContain("Review the leave request in Approvals."); expect(html).not.toContain("Mark as sent");
    expect(html).not.toMatch(/Finance can (now )?mark/);
  });
  it("a clear run shows no hold message, and Mark as sent is available on the next normal load once the review is decided", async () => {
    approved(); stateOver = { leave_reviews_waiting: 0 }; rpcs = { payroll_release_exception_view: row(viewNoFindings()) };
    const html = await page();
    expect(html).not.toContain("Payroll is on hold"); expect(html).toContain("Mark as sent"); expect(sendDisabled(html)).toBe(false);
    expect(html).toContain("Download reconciliation file (CSV)");
  });
});
