// @vitest-environment jsdom
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import { PlanSummaryStrip } from "./plan-summary";

afterEach(cleanup);

/**
 * The one-line phone strip cuts its words with an ellipsis. The opened breakdown must show the same information in FULL and VISIBLE: no sr-only text, no hover, no title.
 * Five states: a blocker with its next action, activations that need requirements, and a closed project with cancelled and unfinished counts, with equipment still out, and without.
 */
const kinds = ["blocker", "no_owner", "late_dependency", "overdue", "item_overdue", "sourcing", "draft_ready", "task_pending", "unread"] as const;
const counts = Object.fromEntries(kinds.map((k) => [k, 0])) as never;
const base = { nextSite: null, siteRecorded: false, attention: [], counts, next: null, lines: 4, released: 2, unreleased: 2, pendingScope: 0, activations: 4, needRequirements: 0, firstNeedingRequirements: null };
const HIDES = new Set(["sr-only", "hidden", "max-sm:hidden", "max-sm:sr-only"]); // a phone-only block carries sm:hidden, which is the point; these tokens hide it ON a phone
const visible = (el: HTMLElement) => { for (let e: HTMLElement | null = el; e; e = e.parentElement) if (String(e.className).split(/\s+/).some((c) => HIDES.has(c))) return false; return true; };

describe("opened priority breakdown carries what the phone line cuts", () => {
  it("a blocker: the line id, the issue and the unblock action are all visible", () => {
    const next = { kind: "blocker", rank: 1, itemKey: "D003", lineKey: "L0008", lineId: "L0008", text: "L0008 Platform video is blocked: Waiting for the client script. Next: Chase the client for the script" } as never;
    render(<PlanSummaryStrip projectId="p1" summary={{ ...base, next, attention: [next], counts: { ...(counts as object), blocker: 1 } as never }} manage canAdd releaseHint={null} activationsNeedingAttention={1} />);
    const full = screen.getByTestId("summary-next-full");
    expect(full.textContent).toContain("L0008 Platform video is blocked: Waiting for the client script");
    expect(full.textContent).toContain("Chase the client for the script");
    for (const n of [...full.querySelectorAll<HTMLElement>("a, a *")].filter((x) => x.textContent?.trim() !== ". Next:")) expect(visible(n), `${n.className} is hidden`).toBe(true);
    // the collapsed phone line leads with the words, and keeps the line id for screen readers
    const collapsed = screen.getByTestId("summary-next");
    expect(collapsed.textContent).toContain("Platform video is blocked");
    expect(collapsed.querySelector(".max-sm\\:sr-only")?.textContent).toContain("L0008");
  });
  it("activations that need requirements: the full sentence is visible when opened", () => {
    render(<PlanSummaryStrip projectId="p1" summary={{ ...base, needRequirements: 4, firstNeedingRequirements: "D001" }} manage canAdd releaseHint={null} activationsNeedingAttention={0} />);
    const full = screen.getByTestId("summary-next-full");
    expect(full.textContent).toMatch(/Open D001 and add its requirements/);
    expect(visible(full)).toBe(true);
    expect(screen.getByTestId("summary-needs-requirements").textContent).toMatch(/4 activations need requirements/);
  });
  const history = (o: object) => ({ requirements: 16, finished: 1, ended: 3, unfinished: 12, stillOut: 0, stillOutActivations: [], ...o }) as never;
  it("a closed project with cancelled and unfinished requirements shows every count when opened", () => {
    render(<PlanSummaryStrip projectId="p1" summary={base} manage={false} readOnly releaseHint={null} history={history({})} />);
    const t = screen.getByTestId("summary-history-full").textContent ?? "";
    expect(t).toMatch(/1 of 16 finished · 3 cancelled or deferred · 12 not finished/);
    expect(visible(screen.getByTestId("summary-history-full"))).toBe(true);
  });
  it("a closed project with equipment still out shows the units, the return action and the list", () => {
    render(<PlanSummaryStrip projectId="p1" summary={base} manage={false} readOnly releaseHint={null} history={history({ stillOut: 3, stillOutActivations: [{ key: "D002", title: "Kiosk wall", units: 3 }] })} />);
    expect(screen.getByTestId("summary-history-full").textContent).toMatch(/3 units still out/);
    expect(screen.getByTestId("summary-next-full").textContent).toMatch(/3 units are still out: confirm the return on Equipment/);
    expect(screen.getByTestId("summary-list").textContent).toMatch(/D002 Kiosk wall: 3 units still out/);
  });
  it("a closed project without equipment outstanding says so and shows its counts", () => {
    render(<PlanSummaryStrip projectId="p1" summary={base} manage={false} readOnly releaseHint={null} history={history({ finished: 16, ended: 0, unfinished: 0 })} />);
    expect(screen.getByTestId("summary-history-full").textContent).toMatch(/16 of 16 finished/);
    expect(screen.getByTestId("summary-next-full").textContent).toMatch(/Closed\. The plan is kept as a record\./);
    expect(screen.getByText("No equipment is recorded as still out.")).toBeTruthy();
  });
});
