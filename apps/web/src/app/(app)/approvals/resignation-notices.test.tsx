import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";

vi.mock("@/lib/actions/lifecycleNotices", () => ({ markResignationNoticesRead: vi.fn() }));

import { ResignationNotices, loadResignationNotices } from "./resignation-notices";

const client = (result: { data: unknown; error: unknown }) => {
  const chain: Record<string, unknown> = {};
  for (const m of ["from", "select", "eq", "is", "order"]) chain[m] = () => chain;
  chain.limit = async () => result;
  return chain as never;
};

describe("resignation notices for the all-companies CEO and CTO", () => {
  it("shows the stored line with no case link, and nothing when there is none", async () => {
    const load = await loadResignationNotices(client({ data: [{ id: "n1", payload: { text: "A resignation was recorded for Willa Worker." } }], error: null }), "u1");
    const html = renderToStaticMarkup(<ResignationNotices load={load} />);
    expect(html).toContain("Willa Worker");
    expect(html).toContain("Mark as read");
    expect(html).not.toContain("<a ");
    expect(renderToStaticMarkup(<ResignationNotices load={{ state: "ok", rows: [] }} />)).toBe("");
  });

  it("a failed read says it could not load, never that there are none", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    const load = await loadResignationNotices(client({ data: null, error: { message: "down" } }), "u1");
    expect(load).toEqual({ state: "failed" });
    expect(renderToStaticMarkup(<ResignationNotices load={load} />)).toContain("This does not mean there are none.");
  });
});
