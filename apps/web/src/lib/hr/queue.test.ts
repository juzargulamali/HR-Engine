import { describe, expect, it } from "vitest";
import { KIND_LABEL, QUEUE_GROUPS, ackKey, aiSuggestionItems, attendanceHref, attendanceItems, contractItems, countByState, documentItems, exitItems, isAcknowledgeable, leaveReviewItems, makeViewer, recoveryAlertItems, scheduledChangeItems, sortItems, whenPhrase, type ExitQueueRow } from "./queue";

const TODAY = "2026-11-16";
const day = (n: number) => new Date(Date.parse(`${TODAY}T00:00:00Z`) + n * 86_400_000).toISOString().slice(0, 10);
const d = (id: string, type: string, expiry: string | null, employee = "e1", createdAt = "2026-01-01T00:00:00Z") => ({ id, employee_id: employee, document_type: type, expiry_date: expiry, created_at: createdAt });
const ctx = (over: Partial<Parameters<typeof contractItems>[1]> = {}, hrFor: string[] = ["c1"]) => ({
  today: TODAY, viewer: makeViewer((c) => hrFor.includes(c)),
  employees: new Map([["e1", { name: "Omar Ali", companyId: "c1" }], ["e2", { name: "Lena Nowak", companyId: "c2" }]]),
  companies: new Map([["c1", "Aurora Trading"], ["c2", "Birch Works"]]), acks: new Map(), ...over,
});

describe("HR queue model", () => {
  it("one phrase for a date: past, today, future", () => {
    expect(whenPhrase(-3, "expire")).toBe("expired 3 days ago");
    expect(whenPhrase(-1, "end")).toBe("ended 1 day ago");
    expect(whenPhrase(0, "expire")).toBe("expires today");
    expect(whenPhrase(12, "expire")).toBe("expires in 12 days");
    expect(whenPhrase(0, "be due")).toBe("is due today");
  });

  it("documents: expired needs action, expiring soon is due soon, far-off and undated are not in the queue", () => {
    const items = documentItems("employee_document", [
      d("a", "visa", day(-3), "e1"),
      d("b", "labor_card", day(20), "e1"),
      d("c", "certificate", day(200), "e1"),
      d("d", "other", null, "e1"),
    ], ctx());
    expect(items.map((i) => [i.sourceId, i.state, i.urgency])).toEqual([["a", "needs_action", "overdue"], ["b", "due_soon", "due_soon"]]);
    expect(items[0]!.issue).toBe("Visa expired: expired 3 days ago");
  });

  it("the CURRENT version of a type is the newest row, and expiry is judged on that row only: a renewal with a LATER date clears the type", () => {
    const rows = [d("old", "visa", day(-30), "e1", "2026-01-01T00:00:00Z"), d("new", "visa", day(400), "e1", "2026-06-01T00:00:00Z")];
    expect(documentItems("employee_document", rows, ctx())).toEqual([]);
    expect(documentItems("employee_document", [...rows].reverse(), ctx())).toEqual([]); // the order the rows arrive in does not matter
  });

  it("a NEWER document with a SHORTER expiry decides: it can expire sooner than the earlier one and is flagged on its own date", () => {
    const rows = [d("old", "visa", day(400), "e1", "2026-01-01T00:00:00Z"), d("newer", "visa", day(-5), "e1", "2026-06-01T00:00:00Z")];
    for (const order of [rows, [...rows].reverse()]) {
      const items = documentItems("employee_document", order, ctx());
      expect(items.map((i) => [i.sourceId, i.state, i.dueDate])).toEqual([["newer", "needs_action", day(-5)]]);
    }
    const soon = documentItems("employee_document", [d("old", "visa", day(400), "e1", "2026-01-01T00:00:00Z"), d("newer", "visa", day(20), "e1", "2026-06-01T00:00:00Z")], ctx());
    expect(soon.map((i) => [i.sourceId, i.state])).toEqual([["newer", "due_soon"]]);
  });

  it("a NEWER document with NO expiry date is the current version: it clears the type, even when an earlier version had expired", () => {
    const rows = [d("old", "visa", day(-30), "e1", "2026-01-01T00:00:00Z"), d("newer", "visa", null, "e1", "2026-06-01T00:00:00Z")];
    for (const order of [rows, [...rows].reverse()]) expect(documentItems("employee_document", order, ctx())).toEqual([]);
    // the reverse: a NEWER row with a date over an earlier undated one is judged on its date
    const dated = documentItems("employee_document", [d("old", "visa", null, "e1", "2026-01-01T00:00:00Z"), d("newer", "visa", day(-2), "e1", "2026-06-01T00:00:00Z")], ctx());
    expect(dated.map((i) => i.sourceId)).toEqual(["newer"]);
  });

  it("the same rule on both stores and across people: a removed newest row falls back to the previous one, a tie goes to the later id, and two people's rows are never mixed", () => {
    const removed = { ...d("gone", "visa", day(400), "e1", "2026-06-01T00:00:00Z"), deleted_at: "2026-06-02T00:00:00Z" };
    expect(documentItems("employee_document", [d("kept", "visa", day(-4), "e1", "2026-01-01T00:00:00Z"), removed], ctx()).map((i) => i.sourceId)).toEqual(["kept"]);
    const tie = documentItems("identity_document", [d("a", "passport", day(-4), "e1", "2026-03-01T00:00:00Z"), d("b", "passport", day(300), "e1", "2026-03-01T00:00:00Z")], ctx());
    expect(tie).toEqual([]);
    const two = documentItems("identity_document", [d("p1", "passport", day(-4), "e1", "2026-01-01T00:00:00Z"), d("p2", "passport", day(300), "e2", "2026-06-01T00:00:00Z")], ctx());
    expect(two.map((i) => i.sourceId)).toEqual(["p1"]);
  });

  it("an acknowledgement belongs to one date: it moves the item to Acknowledged, keeps it open, and stops applying when the date changes", () => {
    const acked = new Map([[ackKey("employee_document", "a", day(-3)), { at: "2026-11-15T10:00:00Z", note: "Renewal booked" }]]);
    const [i] = documentItems("employee_document", [d("a", "visa", day(-3), "e1")], ctx({ acks: acked }));
    expect(i).toMatchObject({ state: "acknowledged", urgency: "overdue", canAcknowledge: false, acknowledged: { note: "Renewal booked" } });
    const [moved] = documentItems("employee_document", [d("a", "visa", day(-1), "e1")], ctx({ acks: acked }));
    expect(moved).toMatchObject({ state: "needs_action", canAcknowledge: true });
  });

  it("acknowledging is offered only to HR Admin of the item's company; everyone else is told who acts next", () => {
    const rows = [d("a", "visa", day(-3), "e2")];
    expect(documentItems("employee_document", rows, ctx({}, ["c1"]))[0]).toMatchObject({ canAcknowledge: false, actsNext: "HR Admin of Birch Works" });
    expect(documentItems("employee_document", rows, ctx({}, ["c2"]))[0]).toMatchObject({ canAcknowledge: true, actsNext: "You (HR Admin)" });
  });

  it("an employee outside the viewer's read is never listed (the employees read decides)", () => {
    expect(documentItems("employee_document", [d("a", "visa", day(-3), "ghost")], ctx())).toEqual([]);
  });

  it("contract end and probation use the 30-day horizon; probation due today is overdue, a contract ending in 40 days is not listed", () => {
    const items = contractItems([
      { id: "k1", employee_id: "e1", contract_type: "fixed_term", end_date: day(10), probation_end_date: day(0) },
      { id: "k2", employee_id: "e1", contract_type: "fixed_term", end_date: day(40), probation_end_date: null },
    ], ctx());
    expect(items.map((i) => [i.kind, i.state])).toEqual([["contract_end", "due_soon"], ["probation", "needs_action"]]);
    expect(items[1]!.issue).toBe("Probation review is due today");
    expect(items[0]!.href).toBe("/employees/e1?tab=employment");
  });

  it("attendance exceptions open the register on that company, date and employee, filtered to what needs review", () => {
    const [a, w] = attendanceItems([{ id: "r1", employee_id: "e1", work_date: day(-1) }], [{ id: "w1", employee_id: "e1", starting_local_date: day(-2) }], ctx());
    expect(a).toMatchObject({ kind: "attendance", state: "needs_action", issue: "Manual entry and clock records differ" });
    expect(a!.href).toBe(attendanceHref("c1", day(-1), "e1"));
    expect(new URL(`http://x${a!.href}`).searchParams.get("employee")).toBe("e1");
    expect(w!.issue).toBe("Recovery window waiting for HR verification");
  });

  it("recovery alerts keep their own acknowledgement: open needs action, acknowledged is listed as seen", () => {
    const items = recoveryAlertItems([
      { id: "x1", company_id: "c1", employee_id: "e1", alert_type: "long_work", triggered_at: "2026-11-15T10:00:00Z", status: "open", acknowledged_at: null, acknowledgement_note: null },
      { id: "x2", company_id: "c1", employee_id: "e1", alert_type: "window_rollover", triggered_at: "2026-11-14T10:00:00Z", status: "acknowledged", acknowledged_at: "2026-11-15T09:00:00Z", acknowledgement_note: "Spoke to them" },
    ], ctx(), (t) => t, (iso) => iso.slice(0, 10));
    expect(items.map((i) => [i.sourceId, i.state, i.canAcknowledge])).toEqual([["x1", "needs_action", true], ["x2", "acknowledged", false]]);
  });

  it("an open missed-clock alert links to Resolve on the exact open session only when that session was already running; others keep the plain link", () => {
    const rows = [
      { id: "x1", company_id: "c1", employee_id: "e1", alert_type: "long_work", triggered_at: "2026-11-15T10:00:00Z", status: "open" as const, acknowledged_at: null, acknowledgement_note: null },
      { id: "x2", company_id: "c1", employee_id: "e1", alert_type: "window_rollover", triggered_at: "2026-11-14T10:00:00Z", status: "acknowledged" as const, acknowledged_at: "2026-11-15T09:00:00Z", acknowledgement_note: null },
    ];
    const open = { id: "sess-old", clockIn: "2026-11-14T05:00:00Z" };
    const lookup = (employee: string, at: string) => (employee === "e1" && Date.parse(open.clockIn) <= Date.parse(at) ? open.id : null);
    const [a, b] = recoveryAlertItems(rows, ctx(), (t) => t, (iso) => iso.slice(0, 10), lookup);
    expect(a!.href).toContain("&resolve=sess-old");
    expect(a!.actionLabel).toBe("Resolve the open session");
    expect(b!.href).not.toContain("resolve=");
    // A session that started AFTER the alert fired is a newer session: no Resolve link.
    const [late] = recoveryAlertItems(rows.slice(0, 1), ctx(), (t) => t, (iso) => iso.slice(0, 10), (e, at) => (Date.parse("2026-11-15T12:00:00Z") <= Date.parse(at) ? "newer" : null));
    expect(late!.href).not.toContain("resolve=");
  });

  it("AI suggestions carry no payload and link to the existing review screen at that draft", () => {
    const [i] = aiSuggestionItems([{ id: "d1", entity_type: "leave_ledger", proposed_action: "adjust_balance", created_by_agent: "helper", created_at: "2026-11-16T08:00:00Z" }], ctx());
    expect(i).toMatchObject({ state: "needs_action", href: "/ai-suggestions#draft-d1", canAcknowledge: false, actsNext: "HR Admin or System Administrator" });
    expect(JSON.stringify(i)).not.toContain("helper");
  });

  it("sorts needs action first, most overdue first, and counts by state", () => {
    const items = sortItems([
      ...documentItems("employee_document", [d("a", "visa", day(-1), "e1"), d("b", "other", day(-9), "e1"), d("c", "certificate", day(5), "e1")], ctx()),
    ]);
    expect(items.map((i) => i.sourceId)).toEqual(["b", "a", "c"]);
    expect(countByState(items)).toEqual({ needs_action: 2, due_soon: 1, acknowledged: 0 });
  });
});

// HR Batch 1, row 93 (audit PEOPLE-13): an overdue end of employment and an overdue scheduled job or pay change are in the queue, judged from their own dates.
describe("HR queue: overdue ends of employment and scheduled changes", () => {
  const NOW = `${TODAY}T10:00:00.000Z`;
  const todayFor = (id: string) => (id === "e2" ? day(1) : TODAY); // e2's country is already on the next calendar day
  const exit = (over: Partial<ExitQueueRow> = {}): ExitQueueRow => ({ id: "x1", employee_id: "e1", last_day: day(-1), access_cutoff_at: `${TODAY}T00:00:00.000Z`, status: "scheduled", access_applied_at: null, access_blocker: null, closed_by_rehire_at: null, ...over });

  it("an exit whose last day has passed and that was not applied is overdue; so is its access cutoff", () => {
    const items = exitItems([exit()], ctx(), todayFor, NOW);
    expect(items.map((i) => [i.key, i.state, i.urgency, i.canAcknowledge])).toEqual([["employment_exit:x1:effect", "needs_action", "overdue", false], ["employment_exit:x1:access", "needs_action", "overdue", false]]);
    expect(items[0]!.issue).toBe(`End of employment overdue: the last day was ${day(-1)} and it has not been applied`);
    expect(items[0]!.href).toBe("/employees/e1");
    expect(items[0]!.actsNext).toBe("You (HR Admin)");
    expect(items[1]!.issue).toContain("Access cutoff overdue");
  });

  it("on the last day itself nothing is overdue: the person is still employed, and a cutoff still ahead is not due", () => {
    expect(exitItems([exit({ last_day: TODAY, access_cutoff_at: `${day(1)}T00:00:00.000Z` })], ctx(), todayFor, NOW)).toEqual([]);
  });

  it("the employee's own calendar day decides: the same last day is overdue for the country already on the next day", () => {
    const rows = [exit({ id: "a", employee_id: "e1", last_day: TODAY, access_cutoff_at: `${day(5)}T00:00:00.000Z` }), exit({ id: "b", employee_id: "e2", last_day: TODAY, access_cutoff_at: `${day(5)}T00:00:00.000Z` })];
    expect(exitItems(rows, ctx({}, ["c1", "c2"]), todayFor, NOW).map((i) => i.key)).toEqual(["employment_exit:b:effect"]);
  });

  it("an exit in force with access already dealt with, a cancelled one and one closed by a rehire are not in the queue", () => {
    const rows = [
      exit({ id: "done", status: "effective", access_applied_at: NOW }),
      exit({ id: "cancelled", status: "cancelled" }),
      exit({ id: "rehired", status: "effective", closed_by_rehire_at: NOW }),
    ];
    expect(exitItems(rows, ctx(), todayFor, NOW)).toEqual([]);
  });

  it("a blocker the database recorded BEFORE the cutoff is shown as due soon, names the reason and the System Administrator, and cannot be acknowledged away", () => {
    const items = exitItems([exit({ last_day: day(20), access_cutoff_at: `${day(3)}T00:00:00.000Z`, access_blocker: "they are the only active CEO of Aurora Trading" })], ctx(), todayFor, NOW);
    expect(items.map((i) => [i.key, i.state, i.urgency, i.canAcknowledge, i.actsNext, i.dueDate])).toEqual([["employment_exit:x1:access_ahead", "due_soon", "due_soon", false, "System Administrator", day(3)]]);
    expect(items[0]!.issue).toBe("Resolve before the access cutoff: they are the only active CEO of Aurora Trading");
    // with no blocker recorded, a cutoff still ahead is not in the queue
    expect(exitItems([exit({ last_day: day(20), access_cutoff_at: `${day(3)}T00:00:00.000Z` })], ctx(), todayFor, NOW)).toEqual([]);
  });

  it("access the database could not remove names the reason and that a System Administrator acts next", () => {
    const [i] = exitItems([exit({ status: "effective", access_blocker: "they are the only active CEO of Aurora Trading" })], ctx(), todayFor, NOW);
    expect(i!.issue).toBe("Access not removed at the cutoff: they are the only active CEO of Aurora Trading");
    expect(i!.actsNext).toBe("System Administrator");
  });

  it("an exit for an employee the viewer cannot see is left out", () => {
    expect(exitItems([exit({ employee_id: "nobody" })], ctx(), todayFor, NOW)).toEqual([]);
  });

  it("a scheduled change whose date has arrived and is not in force is overdue; a later one is not; a held one says it was held", () => {
    const items = scheduledChangeItems([
      { id: "late", employee_id: "e1", effective_date: day(-2), conflict_reason: null },
      { id: "today", employee_id: "e1", effective_date: TODAY },
      { id: "future", employee_id: "e1", effective_date: day(1) },
      { id: "held", employee_id: "e1", effective_date: day(-1), conflict_reason: "Pay changed after this was scheduled." },
      { id: "other-day", employee_id: "e2", effective_date: day(1) },
    ], ctx({}, ["c1"]), todayFor);
    expect(items.map((i) => i.sourceId)).toEqual(["late", "today", "held", "other-day"]);
    expect(items[0]).toMatchObject({ kind: "scheduled_change", state: "needs_action", urgency: "overdue", days: -2, canAcknowledge: false, href: "/employees/e1?tab=employment", actsNext: "You (HR Admin)" });
    expect(items[0]!.issue).toBe(`Scheduled job or pay change overdue: due ${day(-2)} and not applied`);
    expect(items[2]!.issue).toContain("held for review");
    expect(items[3]!.actsNext).toBe("HR Admin of Birch Works");
  });

  it("both kinds have a label and a filter group, so Alerts and My Day list them", () => {
    expect(KIND_LABEL.employment_exit).toBe("End of employment");
    expect(KIND_LABEL.scheduled_change).toBe("Job or pay change");
    expect(QUEUE_GROUPS.filter((g) => g.kinds.includes("employment_exit") || g.kinds.includes("scheduled_change")).map((g) => g.value)).toEqual(["exits", "changes"]);
  });
});

// HR Batch 1 round 2 (owner answers Q11, Q12). Waiting leave requests the app has no validated rule for are kept in front of HR on the existing work list.
// Nothing is decided or blocked here: these tests prove what is listed, what is not, and what the row says. Fictional data.
describe("leave requests listed for HR (Q11, Q12)", () => {
  const lr = (id: string, start: string, sent: string, o: Partial<{ employee_id: string; end_date: string; half_day_start: boolean; half_day_end: boolean; leave_type_code: string }> = {}) =>
    ({ id, employee_id: "e1", leave_type_code: "annual", start_date: start, end_date: start, half_day_start: false, half_day_end: false, created_at: `${sent}T09:00:00Z`, ...o });
  const sentOn = (iso: string) => iso.slice(0, 10);
  const nobody = () => ({ countryCode: "AE", probationEnd: null });

  it("Q12: sent up to seven days after its first day is an ordinary correction and is NOT listed; eight days or more is listed for HR with the count", () => {
    const items = leaveReviewItems([lr("same", day(-2), day(-2)), lr("seven", day(-10), day(-3)), lr("eight", day(-11), day(-3)), lr("future", day(5), day(-1))], ctx(), sentOn, nobody);
    expect(items.map((i) => i.sourceId)).toEqual(["eight"]);
    const i = items[0]!;
    expect(i.kind).toBe("leave_review");
    expect(i.issue).toBe(`Leave request waiting (annual, ${day(-11)}): sent 8 days after its first day, more than seven days back, so HR handles it (it needs HR's agreement on Approvals)`);
    expect([i.state, i.urgency, i.canAcknowledge, i.actsNext]).toEqual(["needs_action", "attention", false, "You (HR Admin)"]);
    expect(i.href).toBe("/employees/e1?tab=leave");
    expect(isAcknowledgeable("leave_review")).toBe(false); // it cannot be marked as seen away: it goes when the request is decided or withdrawn
  });

  it("Q12: lateness is judged on the day it was SENT by the person's own calendar, so an old request that was sent in time never becomes late by waiting", () => {
    expect(leaveReviewItems([lr("old", day(-40), day(-41))], ctx(), sentOn, nobody)).toEqual([]);
    // 21:30 UTC is already the next day in Dubai: eight days back there, seven by UTC
    const dubai = (iso: string) => new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Dubai", year: "numeric", month: "2-digit", day: "2-digit" }).format(new Date(iso));
    const row = { ...lr("edge", "2026-11-01", "2026-11-08"), created_at: "2026-11-08T21:30:00Z" };
    expect(leaveReviewItems([row], ctx(), dubai, nobody).map((i) => i.sourceId)).toEqual(["edge"]);
    expect(leaveReviewItems([row], ctx(), sentOn, nobody)).toEqual([]);
  });

  it("Q11: dates inside the probation period are listed (the app checks no probation rule); dates after it are not; unknown probation raises nothing", () => {
    const person = (id: string) => ({ countryCode: "AE", probationEnd: id === "e1" ? day(10) : null });
    const items = leaveReviewItems([lr("in", day(10), day(0)), lr("after", day(11), day(0)), lr("other", day(3), day(0), { employee_id: "e2" })], ctx(), sentOn, person);
    expect(items.map((i) => i.sourceId)).toEqual(["in"]);
    expect(items[0]!.issue).toMatch(new RegExp(`inside the probation period \\(to ${day(10)}\\), so it needs HR's agreement on Approvals as well as its reviewer's decision`));
  });

  it("Q11: a half-day in Poland is listed (never approved or charged, hours not counted); a full day in Poland and a half-day elsewhere are not", () => {
    const person = (id: string) => ({ countryCode: id === "e2" ? "PL" : "AE", probationEnd: null });
    const items = leaveReviewItems([
      lr("pl-half", day(3), day(0), { employee_id: "e2", half_day_end: true }), lr("pl-full", day(4), day(0), { employee_id: "e2" }), lr("ae-half", day(3), day(0), { half_day_start: true }),
    ], ctx({}, ["c1"]), sentOn, person);
    expect(items.map((i) => i.sourceId)).toEqual(["pl-half"]);
    expect(items[0]!.issue).toMatch(/a half-day in Poland cannot be approved or charged, because the app does not count scheduled hours/);
    expect(items[0]!.actsNext).toBe("HR Admin of Birch Works"); // the viewer is not HR Admin for that company
  });

  it("one row per request with every reason; a person the viewer cannot read and the viewer's own request are left out", () => {
    const person = () => ({ countryCode: "PL", probationEnd: day(30) });
    const rows = [lr("all", day(-20), day(-1), { end_date: day(-19), half_day_start: true }), lr("ghost", day(-20), day(-1), { employee_id: "e9" }), lr("mine", day(-20), day(-1), { employee_id: "e2" })];
    const items = leaveReviewItems(rows, ctx(), sentOn, person, "e2");
    expect(items.map((i) => i.sourceId)).toEqual(["all"]);
    expect(items[0]!.issue.split("; ")).toHaveLength(3);
    expect(items[0]!.issue).toContain(`${day(-20)} to ${day(-19)}`);
  });

  it("has its own group on Alerts and My Day", () => {
    expect(KIND_LABEL.leave_review).toBe("Leave request for HR");
    expect(QUEUE_GROUPS.find((g) => g.value === "leave")).toEqual({ value: "leave", label: "Leave requests for HR", kinds: ["leave_review"] });
  });
});
