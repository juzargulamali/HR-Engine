/**
 * @vitest-environment jsdom
 */
import { afterEach, describe, expect, it, vi } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { fakeSupabase } from "@/test/fake-supabase";

vi.mock("server-only", () => ({}));
const decidePayChange = vi.fn();
const withdrawPayChange = vi.fn();
const recordEmploymentChange = vi.fn();
vi.mock("@/lib/actions/employmentChanges", () => ({
  decidePayChange: (...a: unknown[]) => decidePayChange(...a),
  withdrawPayChange: (...a: unknown[]) => withdrawPayChange(...a),
  recordEmploymentChange: (...a: unknown[]) => recordEmploymentChange(...a),
}));

import type { PayChangeApproval } from "@/lib/hr/pay-change-approvals";
import { PayChangeApprovalsCard, loadPayChangeApprovals } from "./pay-change-approvals";
import { ChangeEmploymentForm } from "./change-employment-form";

// HR Batch 1 round 2 (Q24): a pay change is prepared by one authorised person and approved by another. Fictional data.
const base: PayChangeApproval = {
  id: "a1", employee_id: "e1", employee_name: "Fictional Technician", company_name: "Fictional Alpha LLC", kind: "change", new_job_title: null, currency: "AED",
  current_effective_from: "2024-01-01", current_base_salary: 5000, current_allowances: { housing: 1000, other: 100 },
  proposed_effective_date: "2026-11-16", proposed_base_salary: 5600, proposed_allowances: { housing: 1000, other: 250 }, basic_difference: 600, allowance_difference: 150,
  reason: "Annual review, agreed uplift", status: "waiting", stale: false, prepared_by_name: "Fictional First HR", prepared_at: "2026-11-15T09:00:00Z", decided_by_name: null, decision_note: null,
  approvers: ["Fictional Finance", "Fictional Second HR"], resolvers: ["Fictional Admin"], approved_payroll_runs: [], my_part: "approve",
  next_step: "Waiting for a second authorised person to approve: Fictional Finance, Fictional Second HR. Nothing changes until then.",
};
type Client = Parameters<typeof loadPayChangeApprovals>[0];
const load = (result: { data: unknown; error: { message: string; code?: string } | null }, employeeId?: string) => loadPayChangeApprovals(fakeSupabase({}, { list_pay_change_approvals: result }) as unknown as Client, employeeId);
const html = async (rowsIn: PayChangeApproval[], showEmployee = false) => renderToStaticMarkup(<PayChangeApprovalsCard load={await load({ data: rowsIn, error: null }, "e1")} showEmployee={showEmployee} retryHref="/employees/e1?tab=employment" />);

afterEach(() => { cleanup(); decidePayChange.mockReset(); withdrawPayChange.mockReset(); recordEmploymentChange.mockReset(); });

describe("pay changes waiting for a second person", () => {
  it("the second person sees what is on record, what is proposed, the difference, the date, the reason, who prepared it and the next step, with Approve and Decline", async () => {
    const out = await html([base]);
    for (const text of ["Pay change", "Waiting for a second person", "basic 5,000.00 AED, allowances 1,100.00 AED, from 1 Jan 2024", "basic 5,600.00 AED, allowances 1,250.00 AED",
      "basic +600.00 AED; allowances +150.00 AED", "16 Nov 2026", "Annual review, agreed uplift", "Fictional First HR on 15 Nov 2026",
      "Waiting for a second authorised person to approve: Fictional Finance, Fictional Second HR. Nothing changes until then.", "You can approve or decline this.", "Approve", "Decline"]) expect(out).toContain(text);
    expect(out).not.toContain("Withdraw");
    expect(out).not.toContain("Nobody can approve yet");
  });

  it("the person who prepared it is told they cannot approve it and may withdraw it; a viewer gets no control", async () => {
    const mine = await html([{ ...base, my_part: "prepared" }]);
    expect(mine).toContain("You prepared this, so you cannot approve it. You can withdraw it.");
    expect(mine).toContain("Withdraw");
    expect(mine).not.toContain(">Approve<");
    const view = await html([{ ...base, my_part: "view", new_job_title: "Supervisor" }]);
    expect(view).toContain("Job title and pay change");
    expect(view).toContain("job title: Supervisor");
    expect(view).toContain("You can see this but cannot decide it.");
    expect(view).not.toContain(">Approve<");
    expect(view).not.toContain("Withdraw");
  });

  it("with one authorised person only, it says nobody can approve yet and who can resolve it", async () => {
    const next = "Nobody else can approve this for Fictional Beta LLC yet: no second HR Admin or Finance holder exists apart from the person who prepared it and the employee. A System Administrator (Fictional Admin) can give the HR Admin or Finance role for this company to a named alternate in People & Access, HR roles. Nothing changes until then.";
    const out = await html([{ ...base, my_part: "prepared", approvers: [], next_step: next }]);
    expect(out).toContain("Nobody can approve yet");
    expect(out).toContain("A System Administrator (Fictional Admin) can give the HR Admin or Finance role for this company to a named alternate in People &amp; Access, HR roles.");
  });

  it("a change whose pay moved since cannot be approved (Decline only), an approved payroll run is named as untouched, and decided ones show their outcome without controls", async () => {
    const stale = await html([{ ...base, stale: true, next_step: "Pay for this employee changed after this was prepared, so it can no longer be approved as it stands. Fictional First HR withdraws it and prepares it again." }]);
    expect(stale).toContain("it cannot be approved as it stands. You can decline it.");
    expect(stale).not.toContain(">Approve<");
    expect(stale).toContain(">Decline<");
    const payroll = await html([{ ...base, approved_payroll_runs: [{ run_id: "r1", period_month: 11, period_year: 2026 }] }]);
    expect(payroll).toContain("Approved payroll already covers this period (November 2026). Approving this change does not alter an approved payroll run");
    const decided = await html([{ ...base, status: "applied", my_part: "view", decided_by_name: "Fictional Finance", next_step: "Approved by Fictional Finance. In force from 16 Nov 2026." }, { ...base, id: "a2", kind: "correction", status: "declined", my_part: "view", next_step: "Declined by Fictional Finance: The letter says 5,500. Nothing was changed." }]);
    expect(decided).toContain("Approved, in force");
    expect(decided).toContain("Correction to a pay record");
    expect(decided).toContain("Declined by Fictional Finance: The letter says 5,500. Nothing was changed.");
    expect(decided).not.toContain(">Approve<");
    expect(decided).not.toContain("You can see this but cannot decide it.");
  });

  it("on Approvals each one names the employee and company and links to the record", async () => {
    const out = await html([base], true);
    expect(out).toContain("Pay changes waiting for a second person");
    expect(out).toContain("Fictional Technician");
    expect(out).toContain("Fictional Alpha LLC");
    expect(out).toContain('href="/employees/e1?tab=employment"');
  });

  it("a failed read says it could not load and never shows nothing waiting; not installed and nothing to show draw nothing", async () => {
    const failed = renderToStaticMarkup(<PayChangeApprovalsCard load={await load({ data: null, error: { message: "down", code: "XX000" } })} showEmployee retryHref="/approvals" />);
    expect(failed).toMatch(/could not be loaded|Couldn|could not load/i);
    expect(failed).toContain("This is a problem loading the list, not an empty list.");
    const garbled = renderToStaticMarkup(<PayChangeApprovalsCard load={await load({ data: { not: "a list" }, error: null })} showEmployee retryHref="/approvals" />);
    expect(garbled).toContain("This is a problem loading the list, not an empty list.");
    expect(renderToStaticMarkup(<PayChangeApprovalsCard load={await load({ data: null, error: { message: "no function", code: "PGRST202" } })} showEmployee retryHref="/approvals" />)).toBe("");
    expect(renderToStaticMarkup(<PayChangeApprovalsCard load={await load({ data: [], error: null })} showEmployee retryHref="/approvals" />)).toBe("");
  });

  it("the note typed for a decision stays in the box when the decision is refused, and the refusal is shown", async () => {
    decidePayChange.mockResolvedValue({ error: "Enter a short reason for declining (at least 5 characters)." });
    render(<PayChangeApprovalsCard load={{ state: "ok", approvals: [base] }} showEmployee={false} retryHref="/x" />);
    const note = screen.getByLabelText("Note (needed to decline)") as HTMLInputElement;
    fireEvent.change(note, { target: { value: "no" } });
    fireEvent.click(screen.getByRole("button", { name: "Decline" }));
    await waitFor(() => expect(screen.getByText("Enter a short reason for declining (at least 5 characters).")).toBeTruthy());
    expect(note.value).toBe("no");
    const sent = Object.fromEntries((decidePayChange.mock.calls[0]![1] as FormData).entries());
    expect(sent).toMatchObject({ approvalId: "a1", employeeId: "e1", decision: "declined", note: "no" });
  });

  it("withdrawing asks first, so a stray tap withdraws nothing", () => {
    render(<PayChangeApprovalsCard load={{ state: "ok", approvals: [{ ...base, my_part: "prepared" }] }} showEmployee={false} retryHref="/x" />);
    fireEvent.click(screen.getByRole("button", { name: "Withdraw" }));
    expect(withdrawPayChange).not.toHaveBeenCalled();
    expect(screen.getByRole("button", { name: "Yes, withdraw it" })).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Keep it" }));
    expect(screen.getByRole("button", { name: "Withdraw" })).toBeTruthy();
  });
});

describe("the change form: a pay change is sent for approval", () => {
  const form = {
    employeeId: "e1", employeeName: "Fictional Technician", companyName: "Fictional Alpha LLC", today: "2026-11-16", hireDate: "2024-01-01",
    currentJobTitle: "Technician", currentBasic: 5000, currentOther: 500, currency: "AED",
    canChangeTitle: true, canSchedule: true, leadWith: "pay" as const, firstSalary: false, startOpen: false,
  };

  it("says before saving that nothing changes until a second person approves, asks for the reason, and keeps everything typed when the save is refused", async () => {
    recordEmploymentChange.mockResolvedValue({ error: "A pay change for this employee is already waiting for a second person's approval. It must be approved, declined or withdrawn before another is prepared." });
    render(<ChangeEmploymentForm {...form} />);
    expect(screen.getByLabelText("Note (optional)")).toBeTruthy();
    fireEvent.change(screen.getByLabelText("New basic salary"), { target: { value: "5600" } });
    const submit = screen.getByRole("button", { name: "Send for approval" }) as HTMLButtonElement;
    expect(submit.disabled).toBe(true);                                              // no reason yet
    expect(screen.getByTestId("change-employment-effect").textContent).toMatch(/Sent for approval: nothing changes until a second authorised person approves it\. Then it takes effect at once\. Changes pay only\./);
    const reason = screen.getByLabelText("Reason for the pay change") as HTMLInputElement;
    fireEvent.change(reason, { target: { value: "Annual review, agreed uplift" } });
    expect(submit.disabled).toBe(false);
    fireEvent.click(submit);
    await waitFor(() => expect(screen.getByText(/already waiting for a second person's approval/)).toBeTruthy());
    expect((screen.getByLabelText("New basic salary") as HTMLInputElement).value).toBe("5600");
    expect((screen.getByLabelText("Reason for the pay change") as HTMLInputElement).value).toBe("Annual review, agreed uplift");
    expect(Object.fromEntries((recordEmploymentChange.mock.calls[0]![1] as FormData).entries())).toMatchObject({ newBasicSalary: "5600", note: "Annual review, agreed uplift" });
  });

  it("a later date says it is applied on that day once approved; a title-only change is saved at once as before; the result is shown as waiting, not as in force", async () => {
    recordEmploymentChange.mockResolvedValue({ error: null, saved: { status: "awaiting_approval", message: "Sent for approval. Nothing has changed yet: the new pay (from 1 Dec 2026) takes effect only after a second authorised person approves it (Fictional Finance)." } });
    render(<ChangeEmploymentForm {...form} />);
    fireEvent.change(screen.getByLabelText("New job title"), { target: { value: "Lead" } });
    expect(screen.getByRole("button", { name: "Save change" })).toBeTruthy();
    expect(screen.getByTestId("change-employment-effect").textContent).toMatch(/saved and in force now/);
    fireEvent.change(screen.getByLabelText("New basic salary"), { target: { value: "5600" } });
    fireEvent.change(screen.getByLabelText("Effective date"), { target: { value: "2026-12-01" } });
    expect(screen.getByTestId("change-employment-effect").textContent).toMatch(/Then it takes effect on 1 Dec 2026, applied automatically that day\. Changes the job title and pay together\./);
    fireEvent.change(screen.getByLabelText("Reason for the pay change"), { target: { value: "Promotion agreed" } });
    fireEvent.click(screen.getByRole("button", { name: "Send for approval" }));
    await waitFor(() => expect(screen.getByTestId("change-employment-saved").textContent).toMatch(/^Sent for approval\. Nothing has changed yet/));
  });
});
