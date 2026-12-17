// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";

vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh: vi.fn(), push: vi.fn() }), usePathname: () => "/projects/p1/delivery", useSearchParams: () => new URLSearchParams() }));
vi.mock("@/lib/actions/projectsDeliveryPlan", () => ({
  saveDeliverable: vi.fn(), removeDeliverable: vi.fn(), savePlanLine: vi.fn(), removePlanLine: vi.fn(), delegatePlanSection: vi.fn(), releaseDeliveryPlan: vi.fn(),
  raisePlanCorrection: vi.fn(), decidePlanCorrection: vi.fn(), decidePlanChange: vi.fn(), addPlanSequence: vi.fn(), seedPlanScope: vi.fn(), reconcilePlanTask: vi.fn(), addPlanLines: vi.fn(), reorderPlanLines: vi.fn(),
}));
import { LineDialog, type LineValues } from "./delivery-forms";

HTMLDialogElement.prototype.showModal = function showModal(this: HTMLDialogElement) { this.setAttribute("open", ""); };
HTMLDialogElement.prototype.close = function close(this: HTMLDialogElement) { this.removeAttribute("open"); };
afterEach(cleanup);

const members = [{ id: "u-old", name: "Fictional Old Owner" }, { id: "u-new", name: "Fictional New Owner" }, { id: "u-other", name: "Fictional Other" }];
// The plan line keeps what it had at release (u-old, 2027-03-10); the task was reassigned and moved later on Work.
const base: LineValues = { id: "l1", version: 3, section: "content", description: "Storyboard", qty: null, inv_item_id: null, assignee_id: "u-old", needed_by: "2027-03-10", start_date: "2027-03-01", notes: "n", released: true, booked: false };
const task = { assignee_id: "u-new", due_date: "2027-03-24", start_date: "2027-03-15" };

const open = (line: LineValues) => {
  render(<LineDialog projectId="p1" itemId="i1" line={line} sections={[line.section]} members={members} stock={[]} stockFailed={false} />);
  fireEvent.click(screen.getByRole("button", { name: "Edit" }));
  const dialog = screen.getByRole("dialog");
  return { dialog, form: dialog.querySelector("form")! };
};
const field = (form: HTMLFormElement, name: string) => (new FormData(form).get(name) as string | null);

describe("line edit form: the owner and dates of a released line come from its task", () => {
  it("a released line whose task was reassigned and moved shows the task's owner and dates, not the stale plan values", () => {
    const { form } = open({ ...base, task });
    expect(field(form, "assigneeId")).toBe("u-new");
    expect(field(form, "neededBy")).toBe("2027-03-24");
    expect(field(form, "startDate")).toBe("2027-03-15");
  });

  it("a notes-only change tells the save what the form showed, so the owner and dates are not sent as changes", () => {
    const { form } = open({ ...base, task });
    fireEvent.change(form.querySelector("#dl-notes")!, { target: { value: "new note" } });
    expect(field(form, "notes")).toBe("new note");
    const fd = new FormData(form);
    expect([fd.get("assigneeId"), fd.get("initialAssigneeId")]).toEqual(["u-new", "u-new"]);
    expect([fd.get("neededBy"), fd.get("initialNeededBy")]).toEqual(["2027-03-24", "2027-03-24"]);
    expect([fd.get("startDate"), fd.get("initialStartDate")]).toEqual(["2027-03-15", "2027-03-15"]);
  });

  it("a deliberate owner change differs from what the form showed", () => {
    const { form } = open({ ...base, task });
    fireEvent.change(form.querySelector("#dl-assignee")!, { target: { value: "u-other" } });
    const fd = new FormData(form);
    expect(fd.get("assigneeId")).toBe("u-other");
    expect(fd.get("initialAssigneeId")).toBe("u-new");
  });

  it("an unreleased line keeps the plan values and sends no 'what was shown' marker", () => {
    const { form } = open({ ...base, released: false, task });
    expect(field(form, "assigneeId")).toBe("u-old");
    expect(field(form, "neededBy")).toBe("2027-03-10");
    expect(field(form, "initialAssigneeId")).toBeNull();
  });

  it("a released line with no task keeps the plan values and sends no marker", () => {
    const { form } = open({ ...base, task: null });
    expect(field(form, "assigneeId")).toBe("u-old");
    expect(field(form, "neededBy")).toBe("2027-03-10");
    expect(field(form, "initialNeededBy")).toBeNull();
  });
});

describe("line edit form: a task owner who is no longer a project member", () => {
  it("keeps the current owner selected, so a notes-only save does not submit a blank owner", () => {
    const { form } = open({ ...base, task: { ...task, assignee_id: "u-gone" } });
    expect(field(form, "assigneeId")).toBe("u-gone");
    expect(field(form, "initialAssigneeId")).toBe("u-gone");
    expect(screen.getAllByText("Current owner (no longer on this project)").length).toBeGreaterThan(0);
    // the person is preserved, not offered as a new choice to anyone else: members are unchanged
    expect(form.querySelectorAll("#dl-assignee option").length).toBe(members.length + 2);
  });
});
