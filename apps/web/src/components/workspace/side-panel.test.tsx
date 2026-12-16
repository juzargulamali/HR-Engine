/**
 * @vitest-environment jsdom
 */
import { cleanup, fireEvent, render } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const push = vi.fn();
vi.mock("next/navigation", () => ({ useRouter: () => ({ push, replace: vi.fn() }) }));

import { SidePanel } from "./side-panel";

beforeEach(() => push.mockClear());
afterEach(() => cleanup());

const esc = () => fireEvent.keyDown(document, { key: "Escape" });

describe("SidePanel Escape", () => {
  it("closes the panel", () => {
    render(<SidePanel title="Record" closeHref="/list"><p>body</p></SidePanel>);
    esc();
    expect(push).toHaveBeenCalledWith("/list", { scroll: false });
  });

  it("does not close the panel while a ... menu inside it is open (Escape closes the menu first)", () => {
    render(<SidePanel title="Record" closeHref="/list"><div role="menu"><button role="menuitem">Add unit</button></div></SidePanel>);
    esc();
    expect(push).not.toHaveBeenCalled();
  });

  it("closes the panel when the only menu in it is closed (hidden, inert)", () => {
    render(<SidePanel title="Record" closeHref="/list"><div role="menu" {...{ inert: true }}><button role="menuitem">Add unit</button></div></SidePanel>);
    esc();
    expect(push).toHaveBeenCalledWith("/list", { scroll: false });
  });
});

describe("SidePanel focus return", () => {
  it("returns focus to the actual opener when two links share one href", () => {
    const { rerender } = render(<><a href="/r/1" data-testid="a">One</a><a href="/r/1" data-testid="b">One again</a></>);
    const second = document.querySelector<HTMLElement>('[data-testid="b"]')!;
    second.focus();
    rerender(<><a href="/r/1" data-testid="a">One</a><a href="/r/1" data-testid="b">One again</a><SidePanel title="Record" closeHref="/list"><p>body</p></SidePanel></>);
    expect(document.activeElement?.tagName).toBe("H2");
    rerender(<><a href="/r/1" data-testid="a">One</a><a href="/r/1" data-testid="b">One again</a></>);
    expect(document.activeElement).toBe(second);
  });
});

/** Stands in for the browser's own Tab: dispatch keydown; if the panel did not take it over, move to the next/previous tab stop in the document. */
function press(shift: boolean) {
  const stops = Array.from(document.querySelectorAll<HTMLElement>("a[href], button, input, select, textarea, [tabindex]")).filter((el) => el.tabIndex >= 0 && !(el as HTMLButtonElement).disabled && !el.closest("[inert]"));
  const notPrevented = fireEvent.keyDown(document.activeElement ?? document.body, { key: "Tab", shiftKey: shift });
  if (!notPrevented) return;
  const i = stops.indexOf(document.activeElement as HTMLElement);
  const next = shift ? (i <= 0 ? stops[stops.length - 1] : stops[i - 1]) : stops[i + 1] ?? stops[0];
  // A heading (tabindex -1) is not in the list: the browser continues from its place in the document.
  if (i === -1) {
    const here = document.activeElement as HTMLElement;
    const after = stops.filter((el) => !!(here.compareDocumentPosition(el) & (shift ? Node.DOCUMENT_POSITION_PRECEDING : Node.DOCUMENT_POSITION_FOLLOWING)));
    (shift ? after[after.length - 1] : after[0])?.focus();
    return;
  }
  next?.focus();
}
const inPanel = () => !!document.activeElement?.closest("aside.os-sidepanel");

describe("SidePanel keyboard containment", () => {
  const page = (extra?: React.ReactNode) => (
    <>
      <a href="/before" data-testid="before">Behind, before</a>
      <a href="/r/1" data-testid="op-a">Open</a>
      <a href="/r/1" data-testid="op-b">Open again</a>
      {extra}
      <a href="/after" data-testid="after">Behind, after</a>
    </>
  );
  // One tree shape whether the panel is on or off, so the list links are the same nodes (as in the app, where the list stays mounted).
  const tree = (on: boolean) => (
    <>
      {page()}
      {on ? <SidePanel title="Record" closeHref="/list" fullPageHref="/r/1/full"><input aria-label="Notes" /><button type="button">Save</button></SidePanel> : null}
    </>
  );
  const open = () => {
    const view = render(tree(false));
    document.querySelector<HTMLElement>('[data-testid="op-b"]')!.focus();
    view.rerender(tree(true));
    return view;
  };

  it("starts on the heading; Shift+Tab from the heading wraps to the last control, never to the list behind", () => {
    open();
    expect(document.activeElement?.tagName).toBe("H2");
    press(true);
    expect(document.activeElement?.textContent).toBe("Save");
  });

  it("Tab from the last control wraps to the first; Shift+Tab from the first wraps to the last", () => {
    open();
    const fullPage = document.querySelector<HTMLElement>('a[href="/r/1/full"]')!;
    press(true); // heading -> last
    press(false);
    expect(document.activeElement).toBe(fullPage);
    press(true);
    expect(document.activeElement?.textContent).toBe("Save");
  });

  it("twelve presses each way stay inside the panel", () => {
    open();
    for (let i = 0; i < 12; i++) { press(false); expect(inPanel()).toBe(true); }
    for (let i = 0; i < 12; i++) { press(true); expect(inPanel()).toBe(true); }
  });

  it("focus that is on the page behind (clicked there) is brought into the panel by Tab", () => {
    open();
    document.querySelector<HTMLElement>('[data-testid="before"]')!.focus();
    press(false);
    expect(inPanel()).toBe(true);
    document.querySelector<HTMLElement>('[data-testid="after"]')!.focus();
    press(true);
    expect(document.activeElement?.textContent).toBe("Save");
  });

  it("a focus move that escapes during a Tab press is put back (the guard behind the key handler)", () => {
    open();
    fireEvent.keyDown(document.activeElement!, { key: "Tab" });
    document.querySelector<HTMLElement>('[data-testid="after"]')!.focus();
    expect(inPanel()).toBe(true);
  });

  it("a mouse focus on the visible list is left alone", () => {
    open();
    document.querySelector<HTMLElement>('[data-testid="before"]')!.focus();
    expect(document.activeElement).toBe(document.querySelector('[data-testid="before"]'));
  });

  it("leaves Tab alone while a <dialog> opened from the panel has focus", () => {
    const view = render(page());
    view.rerender(<>{page()}<SidePanel title="Record" closeHref="/list"><button type="button">Hold</button><dialog open aria-label="Hold"><button type="button">Cancel</button><button type="button">Confirm</button></dialog></SidePanel></>);
    const confirm = Array.from(document.querySelectorAll("button")).find((b) => b.textContent === "Confirm")!;
    confirm.focus();
    expect(fireEvent.keyDown(confirm, { key: "Tab" })).toBe(true); // not taken over
    expect(document.activeElement).toBe(confirm);
  });

  it("does not take over Tab inside an open ... menu (the menu closes it); the last control's exit is caught", () => {
    const view = render(page());
    view.rerender(<>{page()}<SidePanel title="Record" closeHref="/list"><div role="menu"><button role="menuitem">Add unit</button></div></SidePanel></>);
    const item = document.querySelector<HTMLElement>('[role="menuitem"]')!;
    item.focus();
    expect(fireEvent.keyDown(item, { key: "Tab" })).toBe(true);
    document.querySelector<HTMLElement>('[data-testid="after"]')!.focus(); // the browser moved focus out of the panel
    expect(inPanel()).toBe(true);
  });

  it("Escape still closes the panel and returns focus to the exact opener (two links, one href)", () => {
    const view = open();
    const second = document.querySelector<HTMLElement>('[data-testid="op-b"]')!;
    press(true); press(false);
    esc();
    expect(push).toHaveBeenCalledWith("/list", { scroll: false });
    view.rerender(tree(false));
    expect(document.activeElement).toBe(second);
  });
});
