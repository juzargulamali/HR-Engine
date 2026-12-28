// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";

vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh: vi.fn(), push: vi.fn() }), usePathname: () => "/", useSearchParams: () => new URLSearchParams() }));
const saveInput = vi.fn();
vi.mock("../media/file-preview-dialog", () => ({ FilePreviewDialog: (p: { target: { fileId: string } | null }) => (p.target ? <div role="dialog">preview {p.target.fileId}</div> : null) }));
vi.mock("../media/file-attachments", () => ({ FileAttachments: (p: { targetId: string }) => <button type="button">Attach files to {p.targetId}</button> }));
vi.mock("@/lib/actions/projectsInputs", () => ({ saveInput: (...a: unknown[]) => saveInput(...a), receiveInput: vi.fn(), decideInput: vi.fn(), addInputFeedback: vi.fn(), removeInput: vi.fn() }));
import { InputsPanel } from "./inputs-panel";
import type { DeliveryPlan } from "@/lib/projects/delivery-plan/model";
import { EMPTY_EXTRAS, type OsInput } from "@/lib/projects/delivery-plan/os";

HTMLDialogElement.prototype.showModal = function showModal(this: HTMLDialogElement) { this.setAttribute("open", ""); };
HTMLDialogElement.prototype.close = function close(this: HTMLDialogElement) { this.removeAttribute("open"); };
afterEach(() => { cleanup(); saveInput.mockReset(); });

const plan = { rev: 1, can_manage: true, my_sections: [], delegations: [], items: [{ id: "it1", key: "A-1", zone: "", title: "Welcome wall", specs: null, owner_id: null, owner_name: null, needed_by: null, image_file_id: null, released_at: null, version: 1, sort_order: 1, lines: [] }], corrections: [], changes: [] } as unknown as DeliveryPlan;
const inp = (o: Partial<OsInput>): OsInput => ({ id: o.id ?? "i", item_id: "it1", line_id: null, title: "T", destination: "Home screen", format: "SVG", responsible_kind: "client", responsible_org: "Fictional Client", follow_up_owner_id: "u", follow_up_owner_name: "Fictional Lee", deadline: "2027-03-10", status: "requested", received_version: 0, received_at: null, outstanding_question: null, decided_at: null, decision_note: null, assigned_task_id: null, version: 3, received_file_id: null, received_file_hidden: false, events: [], ...o });
const show = (inputs: OsInput[], over: Partial<Parameters<typeof InputsPanel>[0]> = {}) => render(<InputsPanel projectId="p1" plan={plan} extras={{ ...EMPTY_EXTRAS, inputs }} members={[{ id: "u", name: "Fictional Lee" }]} userId="u" readOnly={false} today="2027-03-05" {...over} />);

describe("InputsPanel", () => {
  it("late first, then open, then closed; says who acts next and what is missing", () => {
    show([inp({ id: "c", title: "Closed one", status: "accepted" }), inp({ id: "o", title: "Open one", deadline: "2027-04-01" }), inp({ id: "l", title: "Late one", deadline: "2027-02-01" })]);
    expect(screen.getAllByRole("heading", { level: 4 }).map((h) => h.textContent)).toEqual(["Late one", "Open one", "Closed one"]);
    const late = within(screen.getByTestId("input-l"));
    expect(late.getByText("Late")).toBeTruthy();
    expect(late.getByTestId("input-next-action").textContent).toBe("Waiting for Fictional Client by 2027-02-01. Fictional Lee follows up.");
    expect(late.getByTestId("input-next").textContent).toMatch(/Who acts next: Fictional Client/);
    expect(late.getByTestId("input-missing").textContent).toMatch(/Nothing received yet/);
    expect(within(screen.getByTestId("input-c")).queryByTestId("input-missing")).toBeNull();
    expect(screen.getByTestId("inputs-late").textContent).toBe("1 late");
  });
  it("shows the record, the timeline newest first, the task link and Worker D's slot", () => {
    show([inp({ id: "r", status: "received", received_version: 2, received_at: "2027-03-01T08:00:00Z", assigned_task_id: "t9", outstanding_question: null, events: [
      { id: "e1", kind: "requested", body: "Logo", version_no: null, task_id: null, at: "2027-02-01T08:00:00Z", by_name: "Fictional Lee", file_id: null },
      { id: "e2", kind: "received", body: "Sent by email", version_no: 2, task_id: null, at: "2027-03-01T08:00:00Z", by_name: "Fictional Lee", file_id: null }] })],
      { canAttach: true });
    const c = within(screen.getByTestId("input-r"));
    expect(c.getByText("Open the task").getAttribute("href")).toBe("/projects/p1/work?task=t9");
    expect(c.getByText(/version 2, /)).toBeTruthy();
    const items = c.getAllByRole("listitem").filter((li) => /Requested|Received/.test(li.textContent ?? "") && li.closest("ol"));
    expect(items[0]!.textContent).toMatch(/^Received/);
    expect(c.getByRole("button", { name: "Attach files to r" })).toBeTruthy();
    expect(c.getByTestId("input-next-action").textContent).toMatch(/Received: accept it/);
    expect(c.queryByRole("button", { name: /^Remove/ })).toBeNull();      // something was received: not removable
  });
  it("Remove only when nothing was received and the person manages; read-only hides every control; item filter", () => {
    show([inp({ id: "a", title: "Mine" }), inp({ id: "b", title: "Other", item_id: "it2" })], { itemId: "it1" });
    expect(screen.queryByText("Other")).toBeNull();
    expect(screen.getByRole("button", { name: "Remove Mine" })).toBeTruthy();
    cleanup();
    show([inp({})], { readOnly: true });
    expect(screen.queryByRole("button")).toBeNull();
    cleanup();
    show([], { itemId: "it1" });
    expect(screen.getByTestId("inputs-empty").textContent).toMatch(/No input has been requested for this activation/);
  });
  it("each dialog open has its own client key; a retry of one open keeps it; a stale refusal keeps the typed text", async () => {
    saveInput.mockResolvedValue({ error: "This was changed by someone else. Reload the page to see the latest version; what you typed is still in the form." });
    show([inp({ id: "a", title: "Mine" })]);
    const open = () => { fireEvent.click(screen.getByTestId("input-request")); return screen.getByRole("dialog"); };
    let d = open();
    const k1 = (within(d).getByTestId("client-key") as HTMLInputElement).value;
    fireEvent.change(within(d).getByLabelText("What is needed"), { target: { value: "Arabic logo, vector" } });
    fireEvent.click(within(d).getByRole("button", { name: "Request input" }));
    await waitFor(() => expect(saveInput).toHaveBeenCalledTimes(1));
    await waitFor(() => expect(within(d).getByRole("alert").textContent).toMatch(/changed by someone else/));
    expect((within(d).getByLabelText("What is needed") as HTMLInputElement).value).toBe("Arabic logo, vector");
    fireEvent.click(within(d).getByRole("button", { name: "Request input" }));
    await waitFor(() => expect(saveInput).toHaveBeenCalledTimes(2));
    expect((saveInput.mock.calls[1]![1] as FormData).get("clientKey")).toBe(k1);
    fireEvent.click(within(d).getByRole("button", { name: "Close" }));
    d = open();
    expect((within(d).getByTestId("client-key") as HTMLInputElement).value).not.toBe(k1);
  });
  it("an edit refused because someone else saved first keeps the draft, holds Save until the saved version was read, then saves against it", async () => {
    saveInput.mockResolvedValueOnce({ error: "This was changed by someone else. Reload the page to see the latest version; what you typed is still in the form." }).mockResolvedValue({ error: null, notice: "Input saved." });
    const view = show([inp({ id: "a", title: "Mine", format: "PNG", version: 1 })]);
    fireEvent.click(screen.getByRole("button", { name: "Edit Mine" }));
    const d = screen.getByRole("dialog");
    const format = () => within(d).getByLabelText("Required format") as HTMLInputElement;
    const save = () => within(d).getByRole("button", { name: "Save" }) as HTMLButtonElement;
    const sent = (n: number) => (saveInput.mock.calls[n]![1] as FormData).get("expectedVersion");
    fireEvent.change(format(), { target: { value: "my draft" } });
    fireEvent.click(save());
    await waitFor(() => expect(within(d).getByRole("alert").textContent).toMatch(/Someone else saved this input first/));
    expect(format().value).toBe("my draft");
    expect(save().disabled).toBe(true);
    view.rerender(<InputsPanel projectId="p1" plan={plan} extras={{ ...EMPTY_EXTRAS, inputs: [inp({ id: "a", title: "Mine", format: "their value", version: 2 })] }} members={[{ id: "u", name: "Fictional Lee" }]} userId="u" readOnly={false} today="2027-03-05" />);
    expect(save().disabled).toBe(true);                     // a background refresh alone never unlocks it
    fireEvent.click(within(d).getByRole("button", { name: "Show the saved version" }));
    await waitFor(() => expect(within(d).getByTestId("input-saved-now").textContent).toContain("their value"));
    expect(format().value).toBe("my draft");
    fireEvent.click(within(d).getByRole("button", { name: "I have checked it, let me save" }));
    fireEvent.click(save());
    await waitFor(() => expect(saveInput).toHaveBeenCalledTimes(2));
    expect([sent(0), sent(1)]).toEqual(["1", "2"]);
  });
});
