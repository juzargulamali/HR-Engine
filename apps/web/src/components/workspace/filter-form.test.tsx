/**
 * @vitest-environment jsdom
 */
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const nav = vi.hoisted(() => ({ push: vi.fn(), refresh: vi.fn(), address: "" }));
vi.mock("next/navigation", () => ({ useRouter: () => ({ push: nav.push, refresh: nav.refresh }), usePathname: () => "/things", useSearchParams: () => new URLSearchParams(nav.address) }));
vi.mock("next/link", () => ({ default: ({ href, children, scroll: _s, ...rest }: { href: string; children: React.ReactNode; scroll?: boolean }) => <a href={href} {...rest}>{children}</a> }));

import { FilterForm, FilterLink, FilterResults, FilterScope } from "./filter-form";

beforeEach(() => { nav.push.mockReset(); nav.refresh.mockReset(); nav.address = ""; });
afterEach(cleanup);

const chosen = () => new URLSearchParams(nav.address).get("status") ?? "";
const view = () => (
  <FilterScope>
    <FilterForm values={{ status: chosen() }}>
      <input type="hidden" name="scope" value="company" />
      <label>Status<select name="status" defaultValue={new URLSearchParams(nav.address).get("status") ?? ""}><option value="">All</option><option value="done">Done</option></select></label>
      <button type="submit">Apply</button>
      <button type="submit" formAction="/export">Export</button>
      <FilterLink href="/things">Reset</FilterLink>
    </FilterForm>
    <FilterResults of={chosen()}><input aria-label="note" /></FilterResults>
  </FilterScope>
);
const status = () => screen.getByLabelText("Status") as HTMLSelectElement;
const press = async (name: string) => { await act(async () => { fireEvent.click(screen.getByText(name)); }); };

describe("FilterForm", () => {
  it("keeps the plain GET form and puts the same address in history without a reload", async () => {
    const { container } = render(view());
    expect(container.querySelector("form")!.getAttribute("method")).toBe("get");
    fireEvent.change(status(), { target: { value: "done" } });
    await press("Apply");
    expect(nav.push).toHaveBeenCalledWith("/things?scope=company&status=done", { scroll: false });
  });
  it("reads again when the same choice is applied again, and leaves a download to the browser", async () => {
    nav.address = "scope=company&status=";
    render(view());
    await press("Apply");
    expect(nav.refresh).toHaveBeenCalledTimes(1);
    await press("Export");
    expect(nav.push).not.toHaveBeenCalled();
  });
  it("sets the fields to what the page is drawn for, and starts results afresh", async () => {
    nav.address = "status=done";
    const shown = render(view());
    expect(status().value).toBe("done");
    fireEvent.change(screen.getByLabelText("note"), { target: { value: "typed for done" } });
    nav.address = "";
    shown.rerender(view());
    expect(status().value).toBe("");
    expect(document.querySelectorAll("form")).toHaveLength(1);
    expect((screen.getByLabelText("note") as HTMLInputElement).value).toBe("");
  });
  it("Reset goes the same way", async () => {
    render(view());
    await press("Reset");
    expect(nav.push).toHaveBeenCalledWith("/things", { scroll: false });
  });
});
