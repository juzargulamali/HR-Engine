import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { ChangeHistory, ScheduledChanges } from "./career-history-section";
import type { CareerEventRow } from "@/lib/hr/changes";

const ev = (id: string, date: string, applied: string | null, over: Partial<CareerEventRow> = {}): CareerEventRow => ({
  id, effective_date: date, event_type: "promotion", previous_job_title: "Technician", new_job_title: "Lead Technician", previous_base_salary: 5000, new_base_salary: 6500, currency: "AED", note: "Annual review", applied_at: applied, ...over,
});

describe("scheduled changes and history", () => {
  it("a scheduled change says when it takes effect and that it is not in force yet; nothing scheduled says so", () => {
    const html = renderToStaticMarkup(<ScheduledChanges events={[ev("s1", "2027-02-01", null)]} />);
    expect(html).toContain("Takes effect on 1 Feb 2027");
    expect(html).toContain("Not in force yet");
    expect(html).toContain("Job title: Technician → Lead Technician");
    expect(html).toContain("Basic salary: 5000 → 6500 AED");
    expect(renderToStaticMarkup(<ScheduledChanges events={[]} />)).toContain("No changes are scheduled.");
  });
  it("history lists applied changes with before and after, and an empty history says so", () => {
    const html = renderToStaticMarkup(<ChangeHistory events={[ev("h1", "2026-01-01", "2026-01-01T00:00:00Z")]} />);
    expect(html).toContain("Promotion");
    expect(html).toContain("Lead Technician");
    expect(html).toContain("6500");
    expect(renderToStaticMarkup(<ChangeHistory events={[]} />)).toContain("No promotions, title changes, or salary changes recorded yet.");
  });
  it("a job-only change shows no salary line", () => {
    const html = renderToStaticMarkup(<ScheduledChanges events={[ev("s2", "2027-02-01", null, { new_base_salary: null, previous_base_salary: null })]} />);
    expect(html).not.toContain("Basic salary");
  });
  it("a change the daily job held back says so with its reason and nothing was changed; an HR Admin gets a cancel control, anyone else does not", () => {
    const held = ev("s3", "2027-02-01", null, { conflict_reason: "Pay changed after this change was scheduled (the current pay has been in force since 2026-11-10). It was not applied." });
    const hr = renderToStaticMarkup(<ScheduledChanges events={[held]} employeeId="11111111-1111-4111-8111-111111111111" />);
    expect(hr).toContain("Held for review");
    expect(hr).toContain("Pay changed after this change was scheduled");
    expect(hr).toContain("Nothing was changed");
    expect(hr).toContain("Cancel this held change");
    const other = renderToStaticMarkup(<ScheduledChanges events={[held]} />);
    expect(other).toContain("Held for review");
    expect(other).not.toContain("Cancel this");
    const plain = renderToStaticMarkup(<ScheduledChanges events={[ev("s4", "2027-02-01", null)]} employeeId="11111111-1111-4111-8111-111111111111" />);
    expect(plain).not.toContain("Held for review");
    expect(plain).toContain("Cancel this change");
  });
  it("history marks a cancelled change as never applied", () => {
    const html = renderToStaticMarkup(<ChangeHistory events={[ev("h2", "2027-02-01", null, { dismissed_at: "2026-11-16T09:00:00Z" })]} />);
    expect(html).toContain("Cancelled, never applied");
  });
});

// HR Batch 1, row 93 (audit PEOPLE-13): a scheduled change the daily run missed is said to be overdue, not left reading as merely "not in force yet".
// HR Batch 1 round 2 (Q24): a pay change that waits for its second authorised person is held, and says why in its own words.
describe("a pay change waiting for approval", () => {
  it("is marked as waiting for approval, not as a conflict to cancel and redo, and is not called overdue", () => {
    const waiting = ev("s7", "2027-02-01", null, { conflict_reason: "Waiting for a second authorised person to approve this pay change. Nothing changes until then." });
    const html = renderToStaticMarkup(<ScheduledChanges events={[waiting]} employeeId="11111111-1111-4111-8111-111111111111" today="2027-02-03" />);
    expect(html).toContain("Waiting for approval");
    expect(html).toContain("Waiting for a second authorised person to approve this pay change. Nothing changes until then. Who can approve it is shown under the pay changes on this tab.");
    expect(html).not.toContain("Held for review");
    expect(html).not.toContain("record the change again from today");
    expect(html).not.toContain("Overdue");
    expect(html).toContain("Cancel this held change");   // an HR Admin can still cancel it; that closes its approval
  });
});

describe("an overdue scheduled change", () => {
  it("says Overdue once the employee's own calendar day has reached its date, and not before", () => {
    const late = renderToStaticMarkup(<ScheduledChanges events={[ev("s9", "2027-02-01", null)]} today="2027-02-03" />);
    expect(late).toContain('data-testid="overdue-s9"');
    expect(late).toContain("should have been in force since 1 Feb 2027");
    expect(late).toContain("Nothing has changed yet");
    const onTheDay = renderToStaticMarkup(<ScheduledChanges events={[ev("s9", "2027-02-01", null)]} today="2027-02-01" />);
    expect(onTheDay).toContain('data-testid="overdue-s9"');
    const before = renderToStaticMarkup(<ScheduledChanges events={[ev("s9", "2027-02-01", null)]} today="2027-01-31" />);
    expect(before).not.toContain("Overdue");
    expect(renderToStaticMarkup(<ScheduledChanges events={[ev("s9", "2027-02-01", null)]} />)).not.toContain("Overdue");
  });

  it("a held change keeps its own words (held for review) and is not also called overdue", () => {
    const html = renderToStaticMarkup(<ScheduledChanges events={[ev("s8", "2027-02-01", null, { conflict_reason: "Pay changed after this was scheduled." })]} today="2027-02-03" />);
    expect(html).toContain("Held for review");
    expect(html).not.toContain('data-testid="overdue-s8"');
  });
});

