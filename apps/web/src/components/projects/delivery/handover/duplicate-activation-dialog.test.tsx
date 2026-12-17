// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";

vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh: vi.fn(), push: vi.fn() }), usePathname: () => "/projects/p1/delivery", useSearchParams: () => new URLSearchParams() }));
const duplicateActivationStructure = vi.fn();
vi.mock("@/lib/actions/projectsDuplicate", () => ({ duplicateActivationStructure: (...a: unknown[]) => duplicateActivationStructure(...a) }));
import { DuplicateActivationDialog } from "./duplicate-activation-dialog";
import type { DpItem } from "@/lib/projects/delivery-plan/model";

HTMLDialogElement.prototype.showModal = function showModal(this: HTMLDialogElement) { this.setAttribute("open", ""); };
HTMLDialogElement.prototype.close = function close(this: HTMLDialogElement) { this.removeAttribute("open"); };
afterEach(() => { cleanup(); duplicateActivationStructure.mockReset(); });

const ADA = "66666666-6666-4666-8666-666666666666";
const item = (over: Partial<DpItem> = {}): DpItem => ({
  id: "i1", key: "D001", zone: "Entrance", title: "Welcome wall", specs: "3 m x 2 m", qty: 2, owner_id: ADA, owner_name: "Ada Fixture", needed_by: null, image_file_id: "f1", released_at: "2027-01-01T00:00:00Z", version: 2, sort_order: 0,
  lines: [
    { id: "l1", key: "L0001", section: "hardware", description: "LED panels", qty: 24, inv_item_id: "s1", assignee_id: null, assignee_name: null, needed_by: null, notes: null, released_at: "2027-01-01T00:00:00Z", version: 1, task: null, equipment: null },
    { id: "l2", key: "L0002", section: "content", description: "Welcome animation", qty: null, inv_item_id: null, assignee_id: "b", assignee_name: "Ben Sample", needed_by: null, notes: null, released_at: null, version: 1, task: null, equipment: null },
  ], ...over,
});
const members = [{ id: ADA, name: "Ada Fixture" }, { id: "b", name: "Ben Sample" }];
const open = (o: Partial<{ canManage: boolean; readOnly: boolean; item: DpItem }> = {}) => {
  render(<DuplicateActivationDialog projectId="p1" item={o.item ?? item()} members={members} canManage={o.canManage ?? true} readOnly={o.readOnly ?? false} />);
  fireEvent.click(screen.getByRole("button", { name: "Copy structure" }));
  return screen.getByRole("dialog");
};

describe("DuplicateActivationDialog", () => {
  it("draws nothing for a person who cannot create activations, or on a finished project", () => {
    render(<DuplicateActivationDialog projectId="p1" item={item()} members={members} canManage={false} readOnly={false} />);
    expect(screen.queryByRole("button", { name: "Copy structure" })).toBeNull();
    cleanup();
    render(<DuplicateActivationDialog projectId="p1" item={item()} members={members} canManage readOnly />);
    expect(screen.queryByRole("button", { name: "Copy structure" })).toBeNull();
  });
  it("says what is copied and what is NOT, before anything is made", () => {
    const d = open();
    expect((within(d).getByLabelText("Name of the copy") as HTMLInputElement).value).toBe("Welcome wall (copy)");
    const copied = within(d).getByTestId("dup-copied").textContent!;
    expect(copied).toMatch(/Zone Entrance\. Specifications\. Quantity 2\. 2 requirements as drafts \(Hardware, Content\)/);
    expect(copied).toMatch(/Hardware: LED panels x 24/);
    const not = within(d).getByTestId("dup-not-copied").textContent!;
    for (const w of ["approvals", "holds and reservations", "equipment requests and stock links", "files and the reference image", "tasks", "the released state", "client inputs", "output versions", "verification", "history"]) expect(not).toContain(w);
    expect(duplicateActivationStructure).not.toHaveBeenCalled();
  });
  it("offers each name to keep, unticked: nobody is assigned unless the person confirms", () => {
    const d = open();
    const boxes = within(d).getAllByRole("checkbox") as HTMLInputElement[];
    expect(boxes.map((b) => b.checked)).toEqual([false, false]);
    expect(within(d).getByText("Keep Ada Fixture (owner)")).toBeTruthy();
    expect(within(d).getByText("Keep Ben Sample")).toBeTruthy();
  });
  it("sends the key, the chosen name and only the ticked names; the retry carries a higher attempt and the SAME key", async () => {
    duplicateActivationStructure.mockResolvedValueOnce({ error: "The save did not finish in time." }).mockResolvedValueOnce({ error: null, notice: "Copied “Welcome wall” as “Welcome wall (copy)”: 2 of 2 requirements added as drafts." });
    const d = open();
    fireEvent.change(within(d).getByLabelText("Name of the copy"), { target: { value: "Welcome wall (copy of)" } });
    fireEvent.click(within(d).getByLabelText(/Keep Ben Sample/));
    fireEvent.click(within(d).getByRole("button", { name: "Create the copy" }));
    await waitFor(() => expect(duplicateActivationStructure).toHaveBeenCalledTimes(1));
    await within(d).findByRole("alert");
    fireEvent.click(within(d).getByRole("button", { name: "Create the copy" }));
    await waitFor(() => expect(duplicateActivationStructure).toHaveBeenCalledTimes(2));
    const [a, b] = duplicateActivationStructure.mock.calls.map((c) => c[1] as FormData);
    expect(a!.get("clientKey")).toBeTruthy();
    expect(a!.get("clientKey")).toBe(b!.get("clientKey"));
    expect([a!.get("attempt"), b!.get("attempt")]).toEqual(["1", "2"]);
    expect(a!.get("title")).toBe("Welcome wall (copy of)");
    expect(a!.get("projectId")).toBe("p1"); expect(a!.get("itemId")).toBe("i1");
    expect(a!.getAll("keepName")).toEqual(["b"]);
    expect(await screen.findByTestId("dup-notice")).toBeTruthy();
    expect(screen.getByTestId("dup-notice").textContent).toMatch(/2 of 2 requirements added as drafts/);
  });
  it("a double submit sends one request while it is pending", async () => {
    let finish: (v: unknown) => void = () => {};
    duplicateActivationStructure.mockImplementation(() => new Promise((r) => { finish = r; }));
    const d = open();
    const btn = within(d).getByRole("button", { name: "Create the copy" });
    fireEvent.click(btn); fireEvent.click(btn);
    await waitFor(() => expect(duplicateActivationStructure).toHaveBeenCalledTimes(1));
    await act(async () => { finish({ error: null, notice: "Copied." }); });
    expect(duplicateActivationStructure).toHaveBeenCalledTimes(1);
  });
  it("a refusal stays in the dialog in words", async () => {
    duplicateActivationStructure.mockResolvedValue({ error: "An activation called “Welcome wall (copy)” already exists in Entrance. Choose another name for the copy." });
    const d = open();
    fireEvent.click(within(d).getByRole("button", { name: "Create the copy" }));
    expect((await within(d).findByRole("alert")).textContent).toMatch(/already exists in Entrance/);
  });
  it("an activation with no requirements and no names still copies, and says so plainly", () => {
    const d = open({ item: item({ lines: [], owner_id: null, owner_name: null, specs: null, qty: null }) });
    expect(within(d).getByTestId("dup-copied").textContent).toMatch(/0 requirements as drafts/);
    expect(within(d).queryByTestId("dup-names")).toBeNull();
  });
});
