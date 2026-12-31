/**
 * @vitest-environment jsdom
 */
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

// MOCKED: the server action (history, retry and access are proven in packages/rls-tests/test/attendance_register_history_and_rejection_reason.rls.test.ts).
const save = vi.fn(async (..._a: unknown[]) => ({ error: null, creditedCount: 0, needsPolicyReviewCount: 0 }));
vi.mock("@/lib/actions/attendance", () => ({ bulkRecordAttendance: (...a: unknown[]) => save(...a) }));

import { BulkAttendanceForm } from "./bulk-attendance-form";
import { clearDrafts } from "@/lib/forms/memory-drafts";

const row = (id: string, name: string, existing: boolean) => ({ employeeId: id, name, status: existing ? "present" : "not_recorded", workMode: null, hoursWorked: existing ? "8.00" : null, isClockedIn: false, presenceConflict: null, existingEntry: existing });
const ONE = row("e1", "Fictional One", true);
const TWO = row("e2", "Fictional Two", false);
type Ctx = { userId?: string; companyId?: string; workDate?: string };
const view = (rows: (typeof ONE)[] = [ONE, TWO], c: Ctx = {}) => <BulkAttendanceForm userId={c.userId ?? "u1"} companyId={c.companyId ?? "co1"} workDate={c.workDate ?? "2027-01-04"} rows={rows} isRecoveryDay={false} />;
const form = (rows?: (typeof ONE)[], c?: Ctx) => render(view(rows, c));
const value = (label: string) => (screen.getByLabelText(label) as HTMLInputElement).value;
const set = (label: string, value: string) => fireEvent.change(screen.getByLabelText(label), { target: { value } });
afterEach(() => { cleanup(); save.mockClear(); clearDrafts(); });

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

// A filter change draws the register afresh (FilterResults is keyed by date, Show and name): unmount then render is what the page does.
describe("unsaved edits through a filter change", () => {
  const typeForOne = () => {
    set("Hours for Fictional One", "6");
    set("Status for Fictional One", "partial_day");
    set("Reason for changing the existing entry of Fictional One", "Left early");
  };

  it("comes back with hours, status and reason after being filtered out and back", () => {
    form();
    typeForOne();
    cleanup();
    form([TWO]);
    expect(screen.getByTestId("register-hidden-drafts").textContent).toMatch(/1 unsaved change/);
    cleanup();
    form();
    expect([value("Hours for Fictional One"), value("Status for Fictional One"), value("Reason for changing the existing entry of Fictional One")]).toEqual(["6", "partial_day", "Left early"]);
  });

  it("saves only the visible change while another is hidden, never lending it the hidden row's reason", async () => {
    form();
    typeForOne();
    cleanup();
    form([TWO]);
    set("Status for Fictional Two", "absent");
    expect(value("Reason for the entry of Fictional Two")).toBe("");
    set("Reason for the entry of Fictional Two", "Called in");
    fireEvent.click(screen.getByText("Save all"));
    await waitFor(() => expect(screen.getByText(/^Saved\./)).toBeTruthy());
    expect(save).toHaveBeenCalledTimes(1);
    expect((save.mock.calls[0]![0] as { rows: unknown[] }).rows).toEqual([{ employeeId: "e2", status: "absent", workMode: undefined, hoursWorked: undefined, reason: "Called in" }]);
    cleanup();
    form();
    expect([value("Hours for Fictional One"), value("Reason for changing the existing entry of Fictional One")]).toEqual(["6", "Left early"]);
  });

  it("never shows a draft for another date, company or signed-in user", () => {
    form();
    typeForOne();
    for (const other of [{ workDate: "2027-01-05" }, { companyId: "co2" }, { userId: "u2" }]) {
      cleanup();
      form([ONE, TWO], other);
      expect([value("Hours for Fictional One"), value("Status for Fictional One")]).toEqual(["8.00", "present"]);
      expect(screen.queryByTestId("register-reason")).toBeNull();
    }
    cleanup();
    form();
    expect(value("Hours for Fictional One")).toBe("6");
  });

  it("keeps the draft after a refused save and warns before the page is closed only while something is unsaved", async () => {
    const closing = () => { const e = new Event("beforeunload", { cancelable: true }); window.dispatchEvent(e); return e.defaultPrevented; };
    form();
    expect(closing()).toBe(false);
    typeForOne();
    expect(closing()).toBe(true);
    save.mockResolvedValueOnce({ error: "Could not save attendance. Nothing was changed. Please try again." } as never);
    fireEvent.click(screen.getByText("Save all"));
    await waitFor(() => expect(screen.getByText(/Could not save attendance/)).toBeTruthy());
    cleanup();
    form();
    expect(value("Hours for Fictional One")).toBe("6");
    fireEvent.click(screen.getByText("Save all"));
    await waitFor(() => expect(screen.getByText(/^Saved\./)).toBeTruthy());
    expect(closing()).toBe(false);
  });

  it("says when the stored entry changed after the draft was typed", () => {
    form();
    set("Hours for Fictional One", "6");
    cleanup();
    form([{ ...ONE, hoursWorked: "7.00" }, TWO]);
    expect(value("Hours for Fictional One")).toBe("6");
    expect(screen.getByTestId("register-changed-e1").textContent).toMatch(/changed since/);
  });
});
