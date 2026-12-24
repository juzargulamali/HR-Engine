/**
 * @vitest-environment jsdom
 */
import { renderToStaticMarkup } from "react-dom/server";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { failing, fakeSupabase, rows, type FakeResult } from "@/test/fake-supabase";

vi.mock("server-only", () => ({}));
vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));
vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh: vi.fn(), push: vi.fn() }), usePathname: () => "/alerts", useSearchParams: () => new URLSearchParams(), redirect: vi.fn() }));
vi.mock("./acknowledge-item-form", () => ({ AcknowledgeItemForm: ({ kind }: { kind: string }) => <span data-testid="ack-form">{kind}</span> }));
vi.mock("@/components/workspace/list-memory", () => ({ RememberList: () => null }));
vi.mock("@/components/workspace/list-toolbar", () => ({ ListToolbar: () => null }));
let tables: Record<string, FakeResult | (() => FakeResult)> = {};
let rpcs: Record<string, FakeResult | (() => FakeResult)> = {};
let grants: { role: string; companyId: string | null; countryCode: string | null }[] = [];
vi.mock("@/lib/supabase/server", () => ({ createClient: async () => fakeSupabase(tables, rpcs) }));
vi.mock("@/lib/auth/session", () => ({ getCurrentSession: async () => ({ userId: "u1", employeeId: "e1", email: null, fullName: "Hana", grants }) }));

import { getBusinessDateString, resolveCountryTimeZone } from "@enginious-hr/domain";
import AlertsPage from "./page";

// The page judges "today" in the business time zone (Dubai by default), not UTC. Count days from that same date, or the expected wording is a day out between 20:00 and 24:00 UTC.
const day = (n: number) => {
  const [y, m, d] = getBusinessDateString(resolveCountryTimeZone(null)).split("-").map(Number);
  return new Date(Date.UTC(y!, m! - 1, d! + n)).toISOString().slice(0, 10);
};
const render = async (sp: Record<string, string> = {}) => renderToStaticMarkup(await AlertsPage({ searchParams: Promise.resolve(sp) }));

beforeEach(() => {
  grants = [{ role: "hr_admin", companyId: "c1", countryCode: null }];
  tables = {
    employees: rows([
      { id: "e2", first_name: "Omar", last_name: "Ali", company_id: "c1", country_code: "AE" },
      { id: "e3", first_name: "Lena", last_name: "Nowak", company_id: "c2", country_code: "PL" },
    ]),
    companies: rows([{ id: "c1", legal_name: "Aurora Trading" }, { id: "c2", legal_name: "Birch Works" }]),
    employment_contracts: rows([]), employee_documents: rows([]), identity_documents: rows([]), attendance_records: rows([]), recovery_windows: rows([]),
    recovery_alerts: rows([]), hr_queue_acknowledgements: rows([]), ai_drafts: rows([]),
  };
  rpcs = { recovery_scheduler_status: { data: { stale: false, open_failures: 0, windows_policy_active: false, scheduler_ready: { ready: true, reasons: [] } }, error: null } };
});

describe("Alerts page: the HR work queue", () => {
  it("a successful read with nothing due says so", async () => {
    expect(await render()).toContain("Nothing needs attention right now.");
  });

  it("a failed read is an error that names the part, never 'Nothing needs attention'", async () => {
    tables = { ...tables, employment_contracts: failing() };
    const html = await render();
    expect(html).toContain("Could not load part of the alerts (contracts)");
    expect(html).toContain("Try again");
    expect(html).not.toContain("Nothing needs attention right now.");
  });

  it("a failed Recovery Leave alerts read and a failed attendance read are named too", async () => {
    tables = { ...tables, recovery_alerts: failing(), attendance_records: failing() };
    const html = await render();
    expect(html).toContain("attendance exceptions");
    expect(html).toContain("recovery alerts");
  });

  it("groups items into Needs action, Due soon and Acknowledged, each with employee, company, issue, date, who acts next and one direct action", async () => {
    tables = {
      ...tables,
      employee_documents: rows([{ id: "d1", employee_id: "e2", document_type: "visa", expiry_date: day(-3), created_at: "2026-01-01T00:00:00Z" }]),
      employment_contracts: rows([{ id: "k1", employee_id: "e2", contract_type: "probation", end_date: null, probation_end_date: day(10) }]),
      attendance_records: rows([{ id: "a1", employee_id: "e2", work_date: day(-1) }]),
      hr_queue_acknowledgements: rows([{ kind: "attendance", source_id: "a1", source_date: day(-1), acknowledged_at: new Date().toISOString(), note: "Checking with the line manager" }]),
    };
    const html = await render();
    expect(html).toContain('data-testid="queue-needs_action"');
    expect(html).toContain("Omar Ali");
    expect(html).toContain("Aurora Trading");
    expect(html).toContain("Visa expired");
    expect(html).toContain("3 days ago");
    expect(html).toContain("Acts next: You (HR Admin)");
    // the one direct action opens the shared Add document form for a renewal, with the employee and document already chosen, and knows it came from the queue
    expect(html).toContain("/employees/e2?tab=documents&amp;add=employee%3Avisa&amp;renew=1&amp;docId=d1&amp;from=alerts");
    expect(html).toContain("Probation review is due in 10 days");
    expect(html).toContain('data-testid="queue-due_soon"');
    // an acknowledged item is still listed, still says it is open, and keeps its link to the register on that employee and date
    expect(html).toContain("Manual entry and clock records differ");
    expect(html).toContain("Checking with the line manager");
    expect(html).toContain("Still open until the record is fixed");
    expect(html).toContain(`/attendance?companyId=c1&amp;date=${day(-1)}&amp;filter=needs_review&amp;employee=e2&amp;from=alerts`);
  });

  it("acknowledging controls are offered to HR Admin of that company only; a CEO sees the items they can read (contracts) and who acts next, with no Mark as seen", async () => {
    // A CEO's database read returns contracts (not employee or identity documents, and not attendance records); the fake returns what the test gives it, so a contract is used here.
    tables = { ...tables, employment_contracts: rows([{ id: "k1", employee_id: "e2", contract_type: "fixed_term", end_date: day(10), probation_end_date: null }]) };
    expect(await render()).toContain('data-testid="ack-form"');
    grants = [{ role: "ceo", companyId: "c1", countryCode: null }];
    const html = await render();
    expect(html).toContain("fixed term contract ends in 10 days");
    expect(html).toContain("Acts next: HR Admin of Aurora Trading");
    expect(html).not.toContain('data-testid="ack-form"');
  });

  it("an identity document's number never appears in the queue", async () => {
    tables = { ...tables, identity_documents: rows([{ id: "i1", employee_id: "e2", document_type: "passport", expiry_date: day(-1), created_at: "2026-01-01T00:00:00Z", document_number: "X1234567" }]) };
    const html = await render();
    expect(html).toContain("Passport expired");
    expect(html).not.toContain("X1234567");
  });

  it("a renewed document (a newer row with a later date) is no longer in the queue", async () => {
    tables = { ...tables, employee_documents: rows([
      { id: "old", employee_id: "e2", document_type: "visa", expiry_date: day(-30), created_at: "2026-01-01T00:00:00Z" },
      { id: "new", employee_id: "e2", document_type: "visa", expiry_date: day(400) , created_at: "2026-06-01T00:00:00Z"},
    ]) };
    expect(await render()).toContain("Nothing needs attention right now.");
  });

  it("a newer document with no expiry date clears the type; a newer one with a shorter expiry is judged on its own date", async () => {
    tables = { ...tables, employee_documents: rows([
      { id: "old", employee_id: "e2", document_type: "visa", expiry_date: day(-30), created_at: "2026-01-01T00:00:00Z" },
      { id: "undated", employee_id: "e2", document_type: "visa", expiry_date: null, created_at: "2026-06-01T00:00:00Z" },
    ]) };
    expect(await render()).toContain("Nothing needs attention right now.");
    tables = { ...tables, employee_documents: rows([
      { id: "long", employee_id: "e2", document_type: "visa", expiry_date: day(400), created_at: "2026-01-01T00:00:00Z" },
      { id: "short", employee_id: "e2", document_type: "visa", expiry_date: day(-2), created_at: "2026-06-01T00:00:00Z" },
    ]) };
    expect(await render()).toContain("Visa expired");
  });

  it("the company filter narrows the queue and the empty state of a filter says so", async () => {
    grants = [{ role: "hr_admin", companyId: "c1", countryCode: null }, { role: "hr_admin", companyId: "c2", countryCode: null }];
    tables = { ...tables, employee_documents: rows([{ id: "d1", employee_id: "e3", document_type: "visa", expiry_date: day(-3), created_at: "2026-01-01T00:00:00Z" }]) };
    expect(await render({ company: "c2" })).toContain("Lena Nowak");
    const html = await render({ company: "c1" });
    expect(html).not.toContain("Lena Nowak");
    expect(html).toContain("No items match these filters.");
  });

  it("an AI suggestion needing a decision is listed for HR Admin with a link to the existing review screen and none of its content", async () => {
    tables = { ...tables, ai_drafts: rows([{ id: "dr1", entity_type: "leave_ledger", proposed_action: "adjust_balance", created_by_agent: "helper", created_at: new Date().toISOString() }]) };
    const html = await render();
    expect(html).toContain("AI suggestion waiting for a decision: adjust balance on leave ledger");
    expect(html).toContain("/ai-suggestions?from=alerts#draft-dr1");
  });

  it("when the processor is late, one line says alerts may be late and points to Administration (the diagnostics are not here)", async () => {
    rpcs = { recovery_scheduler_status: { data: { stale: true, open_failures: 0, windows_policy_active: true, scheduler_ready: { ready: false, reasons: ["x"] }, database_fingerprint: "abc123" }, error: null } };
    const html = await render();
    expect(html).toContain("Background processing");
    expect(html).not.toContain("abc123");
    expect(html).not.toContain("Database fingerprint");
  });
});

// HR Batch 1 round 2 (owner answers Q11, Q12): a waiting leave request the app has no validated rule for is on HR's existing work list. Fictional data.
describe("Alerts page: leave requests listed for HR", () => {
  const late = { id: "lr1", employee_id: "e2", leave_type_code: "annual", start_date: day(-12), end_date: day(-12), half_day_start: false, half_day_end: false, created_at: `${day(-2)}T06:00:00Z` };
  it("a request sent more than seven days after its first day is under Needs action, with the person, why, who acts and a link to their leave; it has no Mark as seen", async () => {
    tables = { ...tables, leave_requests: rows([late]) };
    const html = await render();
    expect(html).toContain('data-testid="queue-needs_action"');
    expect(html).toContain("Omar Ali");
    expect(html).toContain("sent 10 days after its first day, more than seven days back, so HR handles it");
    expect(html).toContain("/employees/e2?tab=leave");
    expect(html).toContain("Leave request for HR");
    expect(html).not.toContain('data-testid="ack-form"');
    expect(html).not.toContain("Nothing needs attention right now.");
  });
  it("the Leave requests filter shows only those; a request sent in time is not listed at all", async () => {
    tables = { ...tables, leave_requests: rows([late, { ...late, id: "lr2", start_date: day(3), end_date: day(3) }]), employee_documents: rows([{ id: "d1", employee_id: "e2", document_type: "visa", expiry_date: day(-3), created_at: "2026-01-01T00:00:00Z" }]) };
    const html = await render({ type: "leave" });
    expect(html).toContain("more than seven days back");
    expect(html).not.toContain("Visa expired");
    expect(html.split("Leave request waiting").length - 1).toBe(1);
  });
  it("a failed read of the waiting requests is named, never shown as nothing to do", async () => {
    tables = { ...tables, leave_requests: failing() };
    const html = await render();
    expect(html).toContain("leave requests");
    expect(html).not.toContain("Nothing needs attention right now.");
  });
});
