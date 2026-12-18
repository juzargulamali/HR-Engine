/**
 * @vitest-environment jsdom
 */
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import { groupOutstandingAssets, holderState, type HolderRow } from "./outstanding";
import { OutstandingReturns } from "./outstanding-returns";

vi.mock("next/link", () => ({ default: ({ href, children }: { href: string; children: unknown }) => <a href={href}>{children as never}</a> }));

const today = "2026-12-17";
const emp = (id: string, over: Partial<HolderRow> = {}): HolderRow => ({ id, first_name: id, last_name: "X", employment_status: "active", termination_date: null, deleted_at: null, ...over });

describe("holderState", () => {
  it("active, on leave, leaving, left, removed and unreadable are told apart", () => {
    expect(holderState(emp("a"), today)).toBe("active");
    expect(holderState(emp("a", { employment_status: "on_leave" }), today)).toBe("active");
    expect(holderState(emp("a", { employment_status: "suspended" }), today)).toBe("active");
    expect(holderState(emp("a", { termination_date: "2027-01-31" }), today)).toBe("leaving");
    expect(holderState(emp("a", { termination_date: "2026-12-17" }), today)).toBe("left");
    expect(holderState(emp("a", { employment_status: "terminated" }), today)).toBe("left");
    expect(holderState(emp("a", { deleted_at: "2026-01-01" }), today)).toBe("left");
    expect(holderState(undefined, today)).toBe("unknown");
  });
});

describe("outstanding returns", () => {
  const holders = new Map([["e1", emp("Amal")], ["e2", emp("Bilal", { employment_status: "terminated", termination_date: "2026-11-30" })]]);
  const assets = new Map([["a1", { asset_tag: "LAP-1", category: "laptop" }], ["a2", { asset_tag: "PH-2", category: "phone" }]]);
  const open = [{ asset_id: "a1", employee_id: "e1", issued_date: "2026-01-02" }, { asset_id: "a2", employee_id: "e2", issued_date: "2026-02-03" }];

  it("puts people who have left first and groups items per person", () => {
    const g = groupOutstandingAssets(open, holders, assets, today);
    expect(g.map((x) => x.name)).toEqual(["Bilal X", "Amal X"]);
    expect(g[0]!.state).toBe("left");
  });

  it("says who has to act and links to the person's Assets tab; finance only reads", () => {
    const g = groupOutstandingAssets(open, holders, assets, today);
    const hr = renderToStaticMarkup(<OutstandingReturns groups={g} canAct />);
    expect(hr).toContain("/employees/e2?tab=assets");
    expect(hr).toContain("has left");
    expect(hr).toContain("PH-2");
    expect(hr).toContain("collects the items and records the return");
    expect(hr).toContain("Open the person to record the return");
    expect(renderToStaticMarkup(<OutstandingReturns groups={g} canAct={false} />)).toContain("HR Admin records each return");
  });

  it("nothing out is said plainly", () => {
    expect(renderToStaticMarkup(<OutstandingReturns groups={[]} canAct />)).toContain("Nothing from this register is out with anyone");
  });
});
