import { describe, expect, it, vi } from "vitest";
vi.mock("server-only", () => ({}));
import { sectionActions } from "@/app/(app)/approvals/my-actions";
import { SimplificationSections, waitingOnOthers } from "@/app/(app)/approvals/simplification-sections";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { directIsMine, simplificationActions, type DirectClaim, type FounderCover, type LeaveStep, type Simplification } from "./simplification";

const claim = (over: Partial<DirectClaim>): DirectClaim => ({
  claim_id: "c1", version: 1, claimant_name: "Sam Claimant", mine: false, category: "travel", purpose: null, expense_date: "2027-01-01", amount: 40, currency: "AED", receipts: 1, stage: "cleared",
  held: null, unsure: false, reference: null, paid_on: null, proof_id: null, paid: false, payment_id: null, approver_name: "Ana Approver", reconcile_reason: null, finance_names: "Fin Second", reversal: null,
  can_clear: false, can_reserve: false, can_proof: false, can_release: false, can_unsure: false, can_confirm: false, can_reconcile: false, can_evidence: false,
  can_report_reversal: false, can_review_reversal: false, can_route: false, can_route_direct: false, ...over,
});
const reversal = (status: "reported" | "confirmed") => ({ id: "r1", status, amount: 40, reversed_on: "2027-01-01", reason: "Returned by the bank", prepared_by: "Pat Preparer", partial: false });
const cover: FounderCover = { approval_id: "a1", request_id: "l1", employee_name: "Hana HR", leave_type_code: "sick", start_date: "2027-01-04", end_date: "2027-01-05", with_name: "Ana Approver", step_since: "2027-01-01T00:00:00Z", working_days: 6, urgent: false, founders: [{ employee_id: "e1", name: "Ben Founder" }], can_move: true, mine: false };
const step: LeaveStep = { approval_id: "a1", request_id: "l1", employee_name: "Hana HR", leave_type_code: "sick", start_date: "2027-01-04", end_date: "2027-01-05", total_days: 2, step_since: "2027-01-01T00:00:00Z", manager_name: "Ana Approver", working_days: 6, urgent: false, ordinary: true, calendar_missing: false, can_decide: false };
const load = (direct: DirectClaim[] = [], founderCover: FounderCover[] = [], leaveSteps: LeaveStep[] = []): Simplification => ({
  ownFinish: { state: "ok", data: { open_shifts: [], items: [] } }, leaveSteps: { state: "ok", data: leaveSteps }, founderCover: { state: "ok", data: founderCover }, direct: { state: "ok", data: direct }, settlementPayments: { state: "ok", data: [] },
});

describe("reimbursement payments to confirm", () => {
  it("one task for each person, whatever the number of claims, opening the question", () => {
    const actions = simplificationActions({ ...load(), settlementPayments: { state: "ok", data: [{ employee_id: "e9", employee_name: "Lee Leaver", claims: 3 }] } });
    expect(actions).toEqual([{ key: "settlement-payment:e9", title: "Reimbursement payment to confirm: Lee Leaver", since: null, href: "/employees/e9?tab=compensation#settlement-payment" }]);
    const drawn = renderToStaticMarkup(createElement(SimplificationSections, { load: { ...load(), settlementPayments: { state: "ok", data: [{ employee_id: "e9", employee_name: "Lee Leaver", claims: 3 }] } }, today: "2027-01-02" }));
    expect(drawn.match(/Reimbursement payment to confirm: /g)).toHaveLength(1);
    const failed = renderToStaticMarkup(createElement(SimplificationSections, { load: { ...load(), settlementPayments: { state: "failed" } }, today: "2027-01-02" }));
    expect(failed).toContain("Reimbursement payments to confirm");
  });
});

describe("payment states say who acts now", () => {
  const waiting = (c: DirectClaim) => waitingOnOthers(load([c]));
  it("a completed direct payment is not waiting for anyone", () => {
    expect(waiting(claim({ paid: true, payment_id: "p1", can_report_reversal: true }))).toEqual([]);
  });
  it("a reversal is either this person's one task or waiting with the real next actor, never payroll", () => {
    for (const mine of [claim({ reversal: reversal("reported"), can_review_reversal: true }), claim({ reversal: reversal("confirmed"), can_route: true })]) {
      expect(directIsMine(mine)).toBe(true);
      expect(waiting(mine)).toEqual([]);
      expect(simplificationActions(load([mine]))).toHaveLength(1);
    }
    expect(waiting(claim({ reversal: reversal("reported") }))[0]).toMatchObject({ who: "Fin Second", next: "Check the bank reversal" });
    expect(waiting(claim({ reversal: reversal("confirmed") }))[0]).toMatchObject({ who: "Fin Second", next: "Choose how it is paid again" });
  });
  it("an uncertain transfer waits with independent Finance, and an unsure claimant has no compulsory task", () => {
    expect(waiting(claim({ held: "reserved", unsure: true, reconcile_reason: "unsure" }))[0]).toMatchObject({ who: "Fin Second", next: "Check the bank and record what happened" });
    expect(directIsMine(claim({ mine: true, held: "reserved", unsure: true, can_proof: true }))).toBe(false);
    expect(waiting(claim({ held: "reserved" }))[0]).toMatchObject({ who: "Sam Claimant", next: "Record the payment proof" });
    expect(waiting(claim({}))[0]).toMatchObject({ who: "Payroll" });
  });
});

describe("cover that can only move a leave decision", () => {
  const actions = (l: Simplification) => simplificationActions(l);
  it("counts once for the substitute and is not also listed as waiting", () => {
    const l = load([], [cover], [step]);
    expect(actions(l)).toEqual([expect.objectContaining({ key: "approval:a1", href: "/approvals#founder-cover" })]);
    expect(waitingOnOthers(l)).toEqual([]);
  });
  it("is one entry when the same person can also decide it, and clears once moved", () => {
    expect(actions(load([], [cover], [{ ...step, can_decide: true }]))).toHaveLength(1);
    expect(actions(load([], [{ ...cover, can_move: false }]))).toEqual([]);
  });
  it("reaches the shared list behind the badge, My Day and the Approvals count", () => {
    const empty = { payrollToDecide: [], roundA: { hrLeave: null, pay: null, exits: null, gaps: null, notices: null }, personalCorrections: null, payChanges: null, leaveChanges: null, leaveWaitingOnHr: null, leaveSecondReviews: null, leavePayDifferences: null, payrollSendExceptions: { state: "ok", rows: [] }, leaveAdvanceRechecks: null, recoveryCreditsWaiting: null, workOnLeave: [] };
    expect(sectionActions({ ...empty, simplification: load([], [cover]) } as unknown as Parameters<typeof sectionActions>[0], "u1").map((a) => a.key)).toEqual(["approval:a1"]);
  });
});
