// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";

vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh: vi.fn(), push: vi.fn() }), usePathname: () => "/projects/p1/delivery", useSearchParams: () => new URLSearchParams() }));
vi.mock("@/lib/actions/projectsDeliveryPlan", () => ({
  saveDeliverable: vi.fn(), removeDeliverable: vi.fn(), savePlanLine: vi.fn(), removePlanLine: vi.fn(), delegatePlanSection: vi.fn(), releaseDeliveryPlan: vi.fn(),
  raisePlanCorrection: vi.fn(), decidePlanCorrection: vi.fn(), decidePlanChange: vi.fn(), addPlanSequence: vi.fn(), seedPlanScope: vi.fn(), reconcilePlanTask: vi.fn(), addPlanLines: vi.fn(), reorderPlanLines: vi.fn(),
}));
const previewPastedLines = vi.fn();
const confirmPastedLines = vi.fn();
vi.mock("@/lib/actions/projectsQuickAddPaste", () => ({ previewPastedLines: (...a: unknown[]) => previewPastedLines(...a), confirmPastedLines: (...a: unknown[]) => confirmPastedLines(...a) }));
import { addPlanLines } from "@/lib/actions/projectsDeliveryPlan";
import { QuickAddDialog } from "./quick-add-dialog";

HTMLDialogElement.prototype.showModal = function showModal(this: HTMLDialogElement) { this.setAttribute("open", ""); };
HTMLDialogElement.prototype.close = function close(this: HTMLDialogElement) { this.removeAttribute("open"); };
afterEach(cleanup);

const LONG = "Fictional Alexandria Konstantinopoulos-Wickramasinghe, Senior Interactive Content Designer";
const members = [{ id: "u1", name: "Fictional Cara" }, { id: "u2", name: LONG }];
const open = (sections: ("hardware" | "content")[] = ["hardware"]) => {
  render(<QuickAddDialog projectId="p1" itemId="i1" sections={sections} members={members} milestones={[]} activationOwner="Fictional Eli" />);
  fireEvent.click(screen.getByRole("button", { name: "Quick add" }));
  return screen.getByRole("dialog");
};

describe("Quick add: the form", () => {
  it("is a wide dialog with five empty rows; hardware rows have a quantity and no chain option, and every field has a visible or accessible name", () => {
    const d = open();
    expect(d.className).toMatch(/w-\[min\(60rem,/);
    expect(within(d).getAllByRole("row").filter((r) => r.getAttribute("data-testid")?.startsWith("qa-row-"))).toHaveLength(5);
    for (const f of ["name", "quantity", "owner", "start", "due"]) expect(within(d).getByLabelText(new RegExp(`Row 1 ${f}`))).toBeTruthy();
    expect(within(d).queryByLabelText(/each row waits/i)).toBeNull();
    expect((within(d).getByLabelText("Row 1 owner") as HTMLSelectElement).options[0]!.text).toBe("No owner");
  });

  it("a work section hides quantity, offers the sequence option, and names the activation owner as the default", () => {
    const d = open(["content"]);
    expect(within(d).queryByLabelText("Row 1 quantity")).toBeNull();
    expect(within(d).getByLabelText(/Each row waits for the one above/)).toBeTruthy();
    expect((within(d).getByLabelText("Row 1 owner") as HTMLSelectElement).options[0]!.text).toBe("Use activation owner (Fictional Eli)");
    const data = new FormData(d.querySelector("form")!);
    expect(data.getAll("rowName")).toHaveLength(5);
    expect(data.getAll("rowQty")).toHaveLength(5);                         // the lists stay the same length whatever the section, so row n is always row n
    expect(data.get("section")).toBe("content");
  });

  it("a pasted list lands in the rows, keeps what was already typed, and a chosen owner is readable in full", () => {
    const d = open();
    fireEvent.change(within(d).getByLabelText("Row 1 name"), { target: { value: "Already typed" } });
    fireEvent.change(within(d).getByLabelText("Row 1 owner"), { target: { value: "u2" } });
    expect(within(d).getByTestId("qa-owner-name-0").textContent).toBe(`Assigned to ${LONG}`);
    fireEvent.click(within(d).getByText("Paste a list"));
    fireEvent.change(within(d).getByLabelText(/One requirement per line/), { target: { value: "Batak unit\t4\nPower distribution box x 2\nFlight case" } });
    fireEvent.click(within(d).getByRole("button", { name: "Put these in the rows below" }));
    expect(within(d).getByTestId("qa-note").textContent).toMatch(/^3 rows added below/);
    const data = new FormData(d.querySelector("form")!);
    expect(data.getAll("rowName")).toEqual(["Already typed", "Batak unit", "Power distribution box", "Flight case"]);
    expect(data.getAll("rowQty")).toEqual(["", "4", "2", ""]);
    expect(data.getAll("rowOwner")).toEqual(["u2", "", "", ""]);           // the typed row kept its owner
  });

  it("removing a row keeps the others' names, owners and dates", () => {
    const d = open(["content"]);
    fireEvent.change(within(d).getByLabelText("Row 3 name"), { target: { value: "Storyboard" } });
    fireEvent.change(within(d).getByLabelText("Row 3 owner"), { target: { value: "u1" } });
    fireEvent.change(within(d).getByLabelText("Row 3 due"), { target: { value: "2027-04-08" } });
    fireEvent.click(within(d).getByRole("button", { name: "Remove row 1" }));
    expect((within(d).getByLabelText("Row 2 name") as HTMLInputElement).value).toBe("Storyboard");
    expect((within(d).getByLabelText("Row 2 owner") as HTMLSelectElement).value).toBe("u1");
    expect((within(d).getByLabelText("Row 2 due") as HTMLInputElement).value).toBe("2027-04-08");
  });
});

const counts = { additions: 1, matches: 1, duplicates: 1, invalid: 0, protected: 1 };
const row = (n: number, status: string, label: string, message = "", over: Record<string, unknown> = {}) => ({ row: n, label, status, section: "hardware", issues: message ? [{ column: "description", message }] : [], payload: status === "add" ? { description: label, qty: 2 } : null, language: null, matchKey: null, blocking: false, ...over });
const previewOf = (over: Record<string, unknown> = {}) => ({
  ok: true, rev: 5, itemLabel: "Welcome wall",
  plan: { headerRow: false, columns: ["description", "qty"], truncated: false, counts, blocking: 0, problems: [], groups: [], rows: [
    row(1, "add", "Flight case"), row(2, "match", "Batak unit", "Already in the plan as L0001. It is left as it is"), row(3, "duplicate", "Flight case", "The same requirement as row 1. It is added once"), row(4, "protected", "Power box", "L0002 is already released. It is not changed from here"),
  ], ...over },
});
const openPaste = () => {
  const d = open();
  fireEvent.click(within(d).getByRole("button", { name: "Paste from a spreadsheet" }));
  fireEvent.change(within(d).getByLabelText("Pasted rows"), { target: { value: "Flight case\t2\nBatak unit\t4" } });
  return d;
};

describe("Quick add: paste from a spreadsheet", () => {
  afterEach(() => { previewPastedLines.mockReset(); confirmPastedLines.mockReset(); });

  it("is a second way to add, the typed rows stay as they were, and the help says what is not supported", () => {
    const d = open();
    expect(within(d).getByRole("button", { name: "Type or paste a list" }).getAttribute("aria-pressed")).toBe("true");
    fireEvent.click(within(d).getByRole("button", { name: "Paste from a spreadsheet" }));
    expect(within(d).getByTestId("qa-paste-panel").textContent).toMatch(/formulas, colours, merged cells and pictures are not read/);
    expect(within(d).queryByLabelText("Row 1 name")).toBeNull();
    fireEvent.click(within(d).getByRole("button", { name: "Type or paste a list" }));
    expect(within(d).getByLabelText("Row 1 name")).toBeTruthy();
  });
  it("can be switched off by the caller, which leaves the dialog exactly as before", () => {
    render(<QuickAddDialog projectId="p1" itemId="i1" sections={["hardware"]} members={members} milestones={[]} pasteFromSpreadsheet={false} />);
    fireEvent.click(screen.getByRole("button", { name: "Quick add" }));
    expect(screen.queryByRole("button", { name: "Paste from a spreadsheet" })).toBeNull();
  });
  it("one labelled column choice per pasted column; Preview is off until something is pasted", () => {
    const d = open();
    fireEvent.click(within(d).getByRole("button", { name: "Paste from a spreadsheet" }));
    expect((within(d).getByRole("button", { name: "Preview" }) as HTMLButtonElement).disabled).toBe(true);
    fireEvent.change(within(d).getByLabelText("Pasted rows"), { target: { value: "a\tb\tc" } });
    expect(within(d).getAllByLabelText(/^Column \d/)).toHaveLength(3);
    expect((within(d).getByLabelText("Column 1") as HTMLSelectElement).value).toBe("description");
    expect((within(d).getByLabelText("Column 3") as HTMLSelectElement).value).toBe("ignore");
  });
  it("Preview sends the text, the column order and the section; it shows the counts and every skipped row with its reason; nothing is confirmed yet", async () => {
    previewPastedLines.mockResolvedValue(previewOf());
    const d = openPaste();
    fireEvent.change(within(d).getByLabelText("Column 2"), { target: { value: "qty" } });
    fireEvent.click(within(d).getByRole("button", { name: "Preview" }));
    await waitFor(() => expect(within(d).getByTestId("qp-preview")).toBeTruthy());
    expect(previewPastedLines).toHaveBeenCalledWith({ projectId: "p1", itemId: "i1", text: "Flight case\t2\nBatak unit\t4", columns: ["description", "qty"], firstRowIsHeader: null, defaultSection: "hardware", milestoneId: undefined });
    expect(within(d).getByTestId("qp-count-add").textContent).toBe("1");
    expect(within(d).getByTestId("qp-count-match").textContent).toBe("1");
    expect(within(d).getByTestId("qp-count-dup").textContent).toBe("1");
    expect(within(d).getByTestId("qp-count-protected").textContent).toBe("1");
    expect(within(d).getByTestId("qp-row-2").textContent).toMatch(/Already in the plan as L0001/);
    expect(within(d).getByTestId("qp-row-4").textContent).toMatch(/already released/);
    expect(confirmPastedLines).not.toHaveBeenCalled();
    expect(within(d).getByRole("button", { name: "Confirm: add 1 requirement" })).toBeTruthy();
  });
  it("shows an invalid cell with its row and column message, and Confirm stays off while a problem blocks the paste", async () => {
    previewPastedLines.mockResolvedValue(previewOf({ blocking: 1, counts: { ...counts, invalid: 1 }, rows: [row(2, "invalid", "Wall", "", { blocking: true, issues: [{ column: "qty", message: '"many" is not a quantity' }] })] }));
    const d = openPaste();
    fireEvent.click(within(d).getByRole("button", { name: "Preview" }));
    await waitFor(() => expect(within(d).getByTestId("qp-row-2")).toBeTruthy());
    expect(within(d).getByTestId("qp-row-2").textContent).toMatch(/Row 2.*Wall.*Cannot use.*Quantity: "many" is not a quantity/);
    expect((within(d).getByRole("button", { name: /Confirm|Nothing new/ }) as HTMLButtonElement).disabled).toBe(true);
    expect(within(d).getByText(/1 problem stops this paste/)).toBeTruthy();
  });
  it("Confirm sends the previewed revision once even if pressed twice, then shows the notice and nothing is typed twice", async () => {
    previewPastedLines.mockResolvedValue(previewOf());
    let finish: (v: unknown) => void = () => {};
    confirmPastedLines.mockImplementation(() => new Promise((r) => { finish = r; }));
    const d = openPaste();
    fireEvent.click(within(d).getByRole("button", { name: "Preview" }));
    const confirm = await within(d).findByRole("button", { name: /Confirm: add 1 requirement/ });
    fireEvent.click(confirm); fireEvent.click(confirm);
    await waitFor(() => expect(confirmPastedLines).toHaveBeenCalledTimes(1));
    fireEvent.click(confirm);
    expect(confirmPastedLines).toHaveBeenCalledTimes(1);
    expect(confirmPastedLines.mock.calls[0]![0]).toMatchObject({ rev: 5, projectId: "p1", itemId: "i1" });
    await act(async () => { finish({ ok: true, added: 1, existing: 0, notice: "1 new requirement added; 3 were already in the plan or repeated, so nothing was added twice." }); });
    await waitFor(() => expect(screen.getByRole("status").textContent).toMatch(/nothing was added twice/));
  });
  it("a stale plan is said in words and asks for a new preview; a failed read says it could not load", async () => {
    previewPastedLines.mockResolvedValue(previewOf());
    confirmPastedLines.mockResolvedValue({ ok: false, stale: true, error: "The plan changed after this preview. Nothing was added. Preview the paste again." });
    const d = openPaste();
    fireEvent.click(within(d).getByRole("button", { name: "Preview" }));
    fireEvent.click(await within(d).findByRole("button", { name: /Confirm: add 1/ }));
    await waitFor(() => expect(within(d).getByTestId("qp-error").textContent).toMatch(/plan changed after this preview/));
    expect(within(d).queryByTestId("qp-preview")).toBeNull();
    previewPastedLines.mockResolvedValue({ ok: false, error: "Could not load the Delivery plan. Nothing was added; try again." });
    fireEvent.click(within(d).getByRole("button", { name: "Preview" }));
    await waitFor(() => expect(within(d).getByTestId("qp-error").textContent).toMatch(/Could not load the Delivery plan/));
  });
  it("editing the paste after a preview clears the preview, so Confirm can never act on text that was not previewed", async () => {
    previewPastedLines.mockResolvedValue(previewOf());
    const d = openPaste();
    fireEvent.click(within(d).getByRole("button", { name: "Preview" }));
    await within(d).findByTestId("qp-preview");
    fireEvent.change(within(d).getByLabelText("Pasted rows"), { target: { value: "Something else" } });
    expect(within(d).queryByTestId("qp-preview")).toBeNull();
  });
  it("every control has a visible or accessible name and a touch-sized height on a phone", () => {
    const d = open();
    fireEvent.click(within(d).getByRole("button", { name: "Paste from a spreadsheet" }));
    fireEvent.change(within(d).getByLabelText("Pasted rows"), { target: { value: "a\tb" } });
    for (const sel of within(d).getAllByLabelText(/^Column \d/)) expect(sel.className).toMatch(/h-11/);
    expect(within(d).getByRole("button", { name: "Preview" }).className).toMatch(/h-11/);
  });
});

describe("Quick add: the header hint must not cover the first buttons (Batch 3 repro)", () => {
  // A native modal dialog gives initial focus to its first focusable element. That is the ⓘ beside the title, and focus opens an InfoHint, so the popover opens over the
  // "How to add" buttons the moment the dialog opens; the first click lands on the popover and only dismisses it. Cause: components/ui/modal.tsx (shared; proposed patch is in
  // the UI-1 notes for the lead). jsdom does not move focus on showModal, so the browser's step is done here by hand.
  it("opening the dialog does not leave a hint popover open over the buttons", async () => {
    // Behave like a browser: showModal() moves focus to the first focusable element inside the dialog.
    const proto = HTMLDialogElement.prototype as unknown as { showModal?: () => void };
    const prior = proto.showModal;
    proto.showModal = function (this: HTMLDialogElement) {
      this.setAttribute("open", "");
      this.querySelector<HTMLElement>("button, [href], input, select, textarea, [tabindex]:not([tabindex='-1'])")?.focus();
    };
    try {
      const d = open();
      expect(document.activeElement?.closest("[data-help-for]")).toBeNull();     // focus is not left on the hint
      await waitFor(() => expect(screen.queryByTestId("info-hint-popover")).toBeNull());   // the blur closes it within a moment
      expect(d).toBeTruthy();
    } finally { proto.showModal = prior; }
  });
  it("once nothing is auto-focused, the first click on Paste from a spreadsheet switches mode", () => {
    const d = open();
    expect(screen.queryByTestId("info-hint-popover")).toBeNull();
    fireEvent.click(within(d).getByRole("button", { name: "Paste from a spreadsheet" }));
    expect(within(d).getByTestId("qa-paste-panel")).toBeTruthy();
  });
});

describe("InfoHint inside a dialog (Batch 3: hover, focus, Escape, outside tap, touch)", () => {
  const hint = (d: HTMLElement) => within(d).getByTestId("info-hint-add-several-requirements-at-once");
  it("hover opens it INSIDE the dialog (above it, not behind) and leaving closes it", async () => {
    const d = open();
    fireEvent.pointerEnter(hint(d), { pointerType: "mouse" });
    const pop = await screen.findByTestId("info-hint-popover");
    expect(d.contains(pop)).toBe(true);
    fireEvent.pointerLeave(hint(d), { pointerType: "mouse" });
    await waitFor(() => expect(screen.queryByTestId("info-hint-popover")).toBeNull());
  });
  it("keyboard focus opens it, Escape closes the hint first and leaves the dialog open", async () => {
    const d = open();
    act(() => { hint(d).focus(); });
    await screen.findByTestId("info-hint-popover");
    fireEvent.keyDown(document, { key: "Escape" });
    await waitFor(() => expect(screen.queryByTestId("info-hint-popover")).toBeNull());
    expect(d.hasAttribute("open")).toBe(true);
  });
  it("an outside tap closes it, and the tap's own click still reaches the control it landed on", async () => {
    const d = open();
    fireEvent.pointerEnter(hint(d), { pointerType: "mouse" });
    await screen.findByTestId("info-hint-popover");
    const target = within(d).getByRole("button", { name: "Paste from a spreadsheet" });
    fireEvent.pointerDown(target, { pointerType: "touch" });
    fireEvent.click(target);
    await waitFor(() => expect(screen.queryByTestId("info-hint-popover")).toBeNull());
    expect(within(d).getByTestId("qa-paste-panel")).toBeTruthy();                          // the first click worked
  });
  it("touch: a tap opens it, a second tap closes it, without submitting anything", async () => {
    const d = open();
    fireEvent.pointerDown(hint(d), { pointerType: "touch" });
    fireEvent.click(hint(d));
    await screen.findByTestId("info-hint-popover");
    fireEvent.pointerDown(hint(d), { pointerType: "touch" });
    fireEvent.click(hint(d));
    await waitFor(() => expect(screen.queryByTestId("info-hint-popover")).toBeNull());
    expect(addPlanLines).not.toHaveBeenCalled();
  });
});
