/**
 * @vitest-environment jsdom
 */
import { renderToStaticMarkup } from "react-dom/server";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { failing, fakeSupabase, row, rows, type FakeResult } from "@/test/fake-supabase";

// My Attendance Clock (fictional data): a read that fails says it could not load. It is never drawn as "Not clocked in",
// "No attendance sessions yet." or a missing card, and the parts that did load stay on the page.
vi.mock("server-only", () => ({}));
vi.mock("./clock-controls", () => ({ ClockControls: ({ isClockedIn }: { isClockedIn: boolean }) => <div data-controls={isClockedIn ? "in" : "out"} /> }));
vi.mock("./resolve-project-lead-form", () => ({ ResolveProjectLeadForm: () => <div data-lead-form /> }));
vi.mock("@/lib/attendance/lead-candidates", () => ({ loadLeadCandidates: async () => ({ leads: [], failed: false }) }));

let tables: Record<string, FakeResult | (() => FakeResult)> = {};
let rpcs: Record<string, FakeResult | (() => FakeResult)> = {};
vi.mock("@/lib/supabase/server", () => ({ createClient: async () => fakeSupabase(tables, rpcs) }));
vi.mock("../employees/[id]/personal-correction-request", () => ({
  PersonalCorrectionRequestForm: ({ only }: { only?: string }) => <div data-correction-form={only ?? "any"} />,
  MyPersonalCorrections: ({ requests }: { requests: { id: string }[] }) => <div data-my-corrections={requests.map((r) => r.id).join(",")} />,
}));
vi.mock("@/lib/auth/session", () => ({ getCurrentSession: async () => ({ userId: "u1", employeeId: "e1", email: null, fullName: "Eve", grants: [] }) }));

import AttendanceClockPage from "./page";

const OPEN = { id: "s2", clock_in_at: "2041-03-04T05:00:00Z", status: "open" };
const RECENT = [{ ...OPEN, clock_out_at: null, hr_closed_reason: null }, { id: "s1", clock_in_at: "2041-03-03T05:00:00Z", clock_out_at: "2041-03-03T13:00:00Z", status: "closed", hr_closed_reason: null }];
const SEGMENT = { id: "g2", session_id: "s2", work_mode: "office", project_name: null, project_lead_employee_id: null, segment_start: "2041-03-04T05:00:00Z", segment_end: null };
/** The page reads a table more than once; each read gets the next answer in turn. */
const inTurn = (...answers: FakeResult[]) => { let i = 0; return () => answers[Math.min(i++, answers.length - 1)]!; };
const page = async () => renderToStaticMarkup((await AttendanceClockPage()) as React.ReactElement);

beforeEach(() => {
  rpcs = {};
  tables = {
    employees: row({ company_id: "c1", country_code: "AE" }),
    attendance_sessions: inTurn(row(OPEN), rows(RECENT)),                 // the open session, then the recent sessions
    attendance_segments: inTurn(row(SEGMENT), rows([SEGMENT])),           // the open segment, then the recent sessions' segments
    recovery_credit_requests: rows([]),
  };
});

describe("My Attendance Clock: failed reads", () => {
  it("healthy: clocked in, the recent sessions listed, no load error", async () => {
    const html = await page();
    expect(html).toContain("Clocked in");
    expect(html).toContain('data-controls="in"');
    expect(html).not.toContain("Could not load");
    expect(html).not.toContain("No attendance sessions yet.");
  });

  it("a real empty record keeps its empty state and its Clock in control", async () => {
    tables = { ...tables, attendance_sessions: inTurn(row(null), rows([])), attendance_segments: rows([]) };
    const html = await page();
    expect(html).toContain("Not clocked in");
    expect(html).toContain("No attendance sessions yet.");
    expect(html).toContain('data-controls="out"');
    expect(html).not.toContain("Could not load");
  });

  it("recent sessions cannot be read: says so, never 'No attendance sessions yet.'; the clock state that loaded stays", async () => {
    tables = { ...tables, attendance_sessions: inTurn(row(OPEN), failing()) };
    const html = await page();
    expect(html).toContain("Could not load your recent sessions");
    expect(html).not.toContain("No attendance sessions yet.");
    expect(html).toContain("Clocked in");
    expect(html).toContain('data-controls="in"');
  });

  it("the open session's segment cannot be read: no 'Not clocked in' and no clock action on an unknown state", async () => {
    tables = { ...tables, attendance_segments: failing() };
    const html = await page();
    expect(html).toContain("Could not load your clock status");
    expect(html).not.toContain("Not clocked in");
    expect(html).not.toContain("data-controls");
  });

  it("an open session whose current segment reads as none: never 'Not clocked in' above Clock Out; the load error and retry, no clock action", async () => {
    tables = { ...tables, attendance_segments: inTurn(row(null), rows([SEGMENT])) };   // the read succeeds and finds no open segment
    const html = await page();
    expect(html).toContain("Could not load your clock status");
    expect(html).toContain("open session");
    expect(html).toContain('href="/attendance-clock"');
    expect(html).not.toContain("Not clocked in");
    expect(html).not.toContain("data-controls");
  });

  it("the clock state itself cannot be read: no clock action (unchanged)", async () => {
    tables = { ...tables, attendance_sessions: failing() };
    const html = await page();
    expect(html).toContain("Could not load your clock status");
    expect(html).not.toContain("data-controls");
  });

  it("the work modes of the recent sessions cannot be read: the sessions still show, with a note", async () => {
    tables = { ...tables, attendance_segments: inTurn(row(SEGMENT), failing()) };
    const html = await page();
    expect(html).toContain("Could not load the work modes of these sessions");
    expect(html).toContain("Clocked in");
    expect(html).not.toContain("No attendance sessions yet.");
  });

  it("recovery credit waiting for a project lead cannot be read: says so instead of showing nothing", async () => {
    tables = { ...tables, recovery_credit_requests: failing() };
    const html = await page();
    expect(html).toContain("Could not load recovery credit waiting for a project lead");
    expect(html).toContain('data-controls="in"');                          // clocking still works
  });
});

// HR Batch 1 round 2 (owner answer Q19): an employee proposes a correction to their own attendance from the record they already know. Fictional data.
describe("My Attendance Clock: asking for a correction (Q19)", () => {
  const request = (o: Record<string, unknown>) => ({ id: "c1", status: "waiting", next_step: "Waiting for Fictional Manager to decide.", category: "attendance", my_part: "requester", ...o });
  it("offers the attendance-only request, says who checks it and who corrects it, and lists the person's own attendance requests only", async () => {
    rpcs = { list_personal_corrections: rows([request({ id: "mine" }), request({ id: "to-decide", my_part: "decide" }), request({ id: "pay", category: "pay_input" })]) };
    const html = await page();
    expect(html).toContain('data-testid="attendance-correction-card"');
    expect(html).toContain("A clock time is wrong or missing?");
    expect(html).toMatch(/You cannot change a recorded time yourself\..*your manager checks it, and an HR Admin then corrects the record\. The original times are kept in the history\./);
    expect(html).toContain('data-correction-form="attendance"');
    expect(html).toContain('data-my-corrections="mine"');
  });
  it("with no requests yet the form is offered and no list is drawn", async () => {
    const html = await page();
    expect(html).toContain('data-correction-form="attendance"');
    expect(html).not.toContain("data-my-corrections");
  });
  it("a failed read of the requests says so (never 'none'), and the form and the clock stay", async () => {
    rpcs = { list_personal_corrections: failing() };
    const html = await page();
    expect(html).toContain("Could not load your correction requests");
    expect(html).toContain('data-correction-form="attendance"');
    expect(html).toContain("Clocked in");
  });
  it("where correction requests are not installed the card stays away and nothing else changes", async () => {
    rpcs = { list_personal_corrections: { data: null, error: { message: "not found", code: "PGRST202" }, count: null } };
    const html = await page();
    expect(html).not.toContain("attendance-correction-card");
    expect(html).toContain("Clocked in");
  });
});
