/**
 * @vitest-environment jsdom
 */
import { useState } from "react";
import { afterEach, beforeAll, describe, expect, it } from "vitest";
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { Modal } from "./modal";
import { Drawer } from "./drawer";
import { DropdownMenu } from "./dropdown-menu";
import { SegmentedControl } from "./segmented-control";
import { InfoHint } from "./info-hint";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "./table";

afterEach(cleanup);

beforeAll(() => {
  // jsdom has no native modal dialog: a minimal stand-in so Modal can open and close.
  HTMLDialogElement.prototype.showModal = function showModal() { this.setAttribute("open", ""); };
  HTMLDialogElement.prototype.close = function close() { this.removeAttribute("open"); this.dispatchEvent(new Event("close")); };
});

function TwoTriggers() {
  const [which, setWhich] = useState<number | null>(null);
  return (
    <>
      <a href="/same" onClick={(e) => { e.preventDefault(); setWhich(1); }}>Open</a>
      <a href="/same" onClick={(e) => { e.preventDefault(); setWhich(2); }}>Open</a>
      <Modal open={which !== null} onClose={() => setWhich(null)} title="Dialog"><button type="button">inside</button></Modal>
    </>
  );
}

describe("Modal: focus returns to the real opener", () => {
  it("returns to the second of two triggers with the same label and href", () => {
    render(<TwoTriggers />);
    const links = screen.getAllByRole("link", { name: "Open" });
    links[1]!.focus();
    fireEvent.click(links[1]!);
    expect(screen.getByRole("dialog", { hidden: true })).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Close", hidden: true }));
    expect(document.activeElement).toBe(links[1]);
  });
  it("returns to the first trigger when that one opened it", () => {
    render(<TwoTriggers />);
    const links = screen.getAllByRole("link", { name: "Open" });
    links[0]!.focus();
    fireEvent.click(links[0]!);
    fireEvent.click(screen.getByRole("button", { name: "Close", hidden: true }));
    expect(document.activeElement).toBe(links[0]);
  });
  it("gives the close button a 40px hit area and a focus ring", () => {
    render(<Modal open onClose={() => {}} title="T">x</Modal>);
    const cls = screen.getByRole("button", { name: "Close", hidden: true }).className;
    expect(cls).toContain("h-10");
    expect(cls).toContain("focus-visible:ring-2");
  });
});

describe("Drawer", () => {
  function Host() {
    const [open, setOpen] = useState(false);
    return (
      <>
        <button type="button" onClick={() => setOpen(true)}>Menu</button>
        <button type="button" onClick={() => setOpen(true)}>Menu</button>
        <Drawer open={open} onClose={() => setOpen(false)} title="Nav"><a href="/x">link</a></Drawer>
      </>
    );
  }
  it("Escape closes and focus returns to the second of two identical triggers", () => {
    render(<Host />);
    const triggers = screen.getAllByRole("button", { name: "Menu" });
    triggers[1]!.focus();
    fireEvent.click(triggers[1]!);
    fireEvent.keyDown(document, { key: "Escape" });
    expect(document.activeElement).toBe(triggers[1]);
  });
});

describe("DropdownMenu: opener", () => {
  const Two = () => (
    <>
      {[1, 2].map((n) => (
        <DropdownMenu key={n} keyboardNav trigger={({ open, toggle }) => <span><button type="button" aria-label="Note">n</button><button type="button" aria-label="More" aria-expanded={open} onClick={toggle}>More</button></span>}>
          {({ close }) => <button type="button" role="menuitem" onClick={close}>Do it</button>}
        </DropdownMenu>
      ))}
    </>
  );
  it("Escape returns focus to the control that opened it, not the first button of the wrapper, and in the right menu", () => {
    render(<Two />);
    const more = screen.getAllByRole("button", { name: "More" });
    more[1]!.focus();
    fireEvent.click(more[1]!);
    fireEvent.keyDown(document, { key: "Escape" });
    expect(document.activeElement).toBe(more[1]);
  });
  it("choosing an item returns focus to the opener instead of dropping it", () => {
    render(<Two />);
    const more = screen.getAllByRole("button", { name: "More" });
    fireEvent.click(more[0]!);
    fireEvent.click(screen.getAllByRole("menuitem", { hidden: true })[0]!);
    expect(document.activeElement).toBe(more[0]);
  });
});

describe("SegmentedControl", () => {
  const opts = [{ value: "a", label: "A" }, { value: "b", label: "B" }, { value: "c", label: "C" }] as const;
  function Host() { const [v, setV] = useState<"a" | "b" | "c">("b"); return <SegmentedControl value={v} onChange={setV} options={opts} aria-label="x" />; }
  it("has one tab stop (the selected tab) and arrows move and select", () => {
    render(<Host />);
    const tabs = screen.getAllByRole("tab");
    expect(tabs.map((t) => t.getAttribute("tabindex"))).toEqual(["-1", "0", "-1"]);
    tabs[1]!.focus();
    fireEvent.keyDown(tabs[1]!, { key: "ArrowRight" });
    expect(document.activeElement).toBe(tabs[2]);
    expect(tabs[2]!.getAttribute("aria-selected")).toBe("true");
    fireEvent.keyDown(tabs[2]!, { key: "Home" });
    expect(document.activeElement).toBe(tabs[0]);
  });
});

describe("InfoHint", () => {
  it("Escape on a hover-opened hint closes it and does not reopen it by refocusing", () => {
    render(<InfoHint label="rule">Body</InfoHint>);
    const icon = screen.getByTestId("info-hint-rule");
    fireEvent.pointerEnter(icon, { pointerType: "mouse" });
    expect(screen.queryByRole("tooltip")).not.toBeNull();
    fireEvent.keyDown(document, { key: "Escape" });
    expect(screen.queryByRole("tooltip")).toBeNull();
  });
  it("draws its popover inside an open dialog so the top layer does not hide it", () => {
    render(<Modal open onClose={() => {}} title="T" help="Why this">body</Modal>);
    const icon = screen.getByTestId("info-hint-t");
    fireEvent.pointerEnter(icon, { pointerType: "mouse" });
    const pop = screen.getByTestId("info-hint-popover");
    expect(pop.closest("dialog")).not.toBeNull();
  });
  it("has a hit area of at least 40px around the 20px icon", () => {
    render(<InfoHint label="rule">Body</InfoHint>);
    expect(screen.getByTestId("info-hint-rule").className).toContain("before:-inset-2.5");
  });
});

describe("TableLabels", () => {
  it("keeps labelling after the whole tbody is replaced", async () => {
    const Host = ({ k }: { k: number }) => (
      <Table stack>
        <TableHeader><TableRow><TableHead>Name</TableHead><TableHead>Company</TableHead></TableRow></TableHeader>
        <TableBody key={k}><TableRow><TableCell>Eve</TableCell><TableCell>Acme</TableCell></TableRow></TableBody>
      </Table>
    );
    const { container, rerender } = render(<Host k={1} />);
    rerender(<Host k={2} />);
    await act(async () => { await Promise.resolve(); });
    expect(container.querySelectorAll("tbody td")[1]!.getAttribute("data-label")).toBe("Company");
  });
});
