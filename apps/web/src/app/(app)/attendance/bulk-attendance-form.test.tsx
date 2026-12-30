/**
 * @vitest-environment jsdom
 */
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

// MOCKED: the server action (history, retry and access are proven in packages/rls-tests/test/attendance_register_history_and_rejection_reason.rls.test.ts).
const save = vi.fn(async (..._a: unknown[]) => ({ error: null, creditedCount: 0, needsPolicyReviewCount: 0 }));
vi.mock("@/lib/actions/attendance", () => ({ bulkRecordAttendance: (...a: unknown[]) => save(...a) }));

import { BulkAttendanceForm } from "./bulk-attendance-form";

const row = (id: string, name: string, existing: boolean) => ({ employeeId: id, name, status: existing ? "present" : "not_recorded", workMode: null, hoursWorked: existing ? "8.00" : null, isClockedIn: false, presenceConflict: null, existingEntry: existing });
const form = () => render(<BulkAttendanceForm workDate="2027-01-04" rows={[row("e1", "Fictional One", true), row("e2", "Fictional Two", false)]} isRecoveryDay={false} />);
const set = (label: string, value: string) => fireEvent.change(screen.getByLabelText(label), { target: { value } });
afterEach(() => { cleanup(); save.mockClear(); });

describe("manual register", () => {
  it("names every control with its person and sends nothing for a row put back as it was", () => {
    form();
    for (const n of ["Fictional One", "Fictional Two"]) for (const l of [`Status for ${n}`, `Work mode for ${n}`, `Hours for ${n}`]) expect(screen.getByLabelText(l)).toBeTruthy();
    set("Hours for Fictional One", "7");
    set("Hours for Fictional One", "8");
    fireEvent.click(screen.getByText("Save all"));
    expect(screen.getByText(/Nothing to save/)).toBeTruthy();
    expect(save).not.toHaveBeenCalled();
  });

  it("a first entry needs no reason; changing a stored one does", async () => {
    form();
    set("Status for Fictional Two", "present");
    expect(screen.queryByTestId("register-reason")).toBeNull();
    set("Status for Fictional One", "absent");
    fireEvent.click(screen.getByText("Save all"));
    expect(screen.getByText(/Give the reason for changing/)).toBeTruthy();
    expect(save).not.toHaveBeenCalled();
    set("Reason for changing the existing entry of Fictional One", "Manager confirmed");
    fireEvent.click(screen.getByText("Save all"));
    await waitFor(() => expect(save).toHaveBeenCalled());
    const sent = (save.mock.calls[0]![0] as { rows: { employeeId: string; reason?: string }[] }).rows;
    expect(sent.map((r) => [r.employeeId, r.reason])).toEqual([["e1", "Manager confirmed"], ["e2", undefined]]);
  });

  it("a first entry recording an absence asks for a reason, keeps what was typed, and sends it", async () => {
    form();
    set("Status for Fictional Two", "absent");
    fireEvent.click(screen.getByText("Save all"));
    expect(screen.getByText(/Give the reason for recording an absence/)).toBeTruthy();
    expect((screen.getByLabelText("Status for Fictional Two") as HTMLSelectElement).value).toBe("absent");
    expect(save).not.toHaveBeenCalled();
    set("Reason for the entry of Fictional Two", "Weekend roster check");
    fireEvent.click(screen.getByText("Save all"));
    await waitFor(() => expect(save).toHaveBeenCalled());
    expect((save.mock.calls[0]![0] as { rows: { employeeId: string; reason?: string }[] }).rows).toMatchObject([{ employeeId: "e2", reason: "Weekend roster check" }]);
  });

});
