// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import type { DeliveryPlan, DpItem, DpLine } from "@/lib/projects/delivery-plan/model";

vi.mock("next/link", () => ({ default: ({ children, href, ...rest }: { children: React.ReactNode; href: string }) => <a href={href} {...(rest as Record<string, unknown>)}>{children}</a> }));
vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh: vi.fn(), push: vi.fn() }), usePathname: () => "/projects/p1/delivery", useSearchParams: () => new URLSearchParams() }));
// Enginious OS 2A + 2B server actions: the view only draws their forms here.
vi.mock("@/lib/actions/projectsSheet", () => ({}));
vi.mock("@/lib/actions/projectsScopeLinks", () => ({}));
vi.mock("@/lib/actions/projectsDuplicate", () => ({}));
vi.mock("@/lib/actions/projectsInputs", () => ({}));
vi.mock("@/lib/actions/projectsLanguages", () => ({}));
vi.mock("@/lib/actions/projectsMedia", () => ({}));
vi.mock("@/lib/actions/projectsFiles", () => ({}));
vi.mock("@/lib/actions/projectsQuickAddPaste", () => ({}));
vi.mock("@/lib/actions/projectsDeliveryPlan", () => ({
  saveDeliverable: vi.fn(), removeDeliverable: vi.fn(), savePlanLine: vi.fn(), removePlanLine: vi.fn(), delegatePlanSection: vi.fn(), releaseDeliveryPlan: vi.fn(),
  raisePlanCorrection: vi.fn(), decidePlanCorrection: vi.fn(), decidePlanChange: vi.fn(), addPlanSequence: vi.fn(), seedPlanScope: vi.fn(), reconcilePlanTask: vi.fn(), addPlanLines: vi.fn(), reorderPlanLines: vi.fn(),
}));
import { DeliveryPlanView, type DeliveryPlanViewProps } from "./delivery-plan-view";

// jsdom has no <dialog> methods: open and close it the plain way so the dialog's contents can be read.
HTMLDialogElement.prototype.showModal = function showModal(this: HTMLDialogElement) { this.setAttribute("open", ""); };
HTMLDialogElement.prototype.close = function close(this: HTMLDialogElement) { this.removeAttribute("open"); };
afterEach(() => { cleanup(); window.history.replaceState(null, "", "/"); });      // the Tracker keeps its filters and opened row in the address: start each test from a clean one
const line = (over: Partial<DpLine>): DpLine => ({ id: "l1", key: "L0001", section: "content", description: "Welcome loop video", qty: 3, inv_item_id: null, assignee_id: "content", assignee_name: "Fictional Cara", needed_by: null, notes: null, released_at: null, version: 1, task: null, equipment: null, ...over });
const wall: DpItem = {
  id: "i1", key: "D001", zone: "Entrance", title: "Interactive LED welcome wall", specs: "6 x 4 m, touch", owner_id: "eng", owner_name: "Fictional Eli", needed_by: "2027-03-01", image_file_id: null, released_at: "2026-11-12T08:00:00Z", version: 2, sort_order: 10,
  lines: [
    line({ released_at: "2026-11-12T08:00:00Z", task: { id: "t1", title: "x", status: "in_progress", due_date: "2027-03-01", blocked: false, assignee_name: "Fictional Cara" } }),
    line({ id: "l2", key: "L0002", section: "hardware", description: "LED panels", qty: 48, inv_item_id: "led", assignee_id: null, assignee_name: null, released_at: "2026-11-12T08:00:00Z", equipment: { request_id: "r1", request_code: "EQ-1", request_status: "in_progress", qty: 48, reserved: 48, dispatched: 48, returned: 30 } }),
    line({ id: "l3", key: "L0003", section: "programming", description: "Touch app", qty: null, assignee_id: null, assignee_name: null }),
  ],
};
const kiosk: DpItem = { id: "i2", key: "D002", zone: "Lounge", title: "Product kiosk", specs: null, owner_id: null, owner_name: null, needed_by: null, image_file_id: null, released_at: null, version: 1, sort_order: 20, lines: [] };
const plan = (over: Partial<DeliveryPlan> = {}): DeliveryPlan => ({
  rev: 7, can_manage: false, my_sections: [], delegations: [{ section: "content", user_id: "content", name: "Fictional Cara" }], items: [wall, kiosk],
  corrections: [{ id: "c1", target_type: "line", target_id: "l3", target_label: "L0003 Interactive LED welcome wall: Touch app", body: "Needs an offline mode", raised_by: "tech", raised_by_name: "Fictional Tom", raised_at: "2026-11-12T09:00:00Z", routed_to: "prog", routed_to_name: "Fictional Pru", status: "open", decided_by_name: null, decided_at: null, decision_note: null },
    { id: "c2", target_type: "deliverable", target_id: "i1", target_label: "D001 Interactive LED welcome wall", body: "Wall is 6.5 m on the drawing", raised_by: "tech", raised_by_name: "Fictional Tom", raised_at: "2026-11-11T09:00:00Z", routed_to: "eng", routed_to_name: "Fictional Eli", status: "declined", decided_by_name: "Fictional Eli", decided_at: "2026-11-11T12:00:00Z", decision_note: "Drawing is out of date" }],
  changes: [{ id: "ch1", item_id: null, line_id: "l1", changes: { qty: { from: 3, to: "5" } }, reason: "Client asked", source: "excel", proposed_by: "content", proposed_by_name: "Fictional Cara", proposed_at: "2026-11-12T10:00:00Z", status: "proposed", decided_by_name: null, decided_at: null, decision_note: null }],
  ...over,
});
const props = (p: DeliveryPlan, over: Partial<DeliveryPlanViewProps> = {}): DeliveryPlanViewProps => ({
  projectId: "p1", plan: p, userId: "tech", readOnly: false, statusWord: "completed", members: [{ id: "eng", name: "Fictional Eli" }, { id: "content", name: "Fictional Cara" }],
  stock: [{ id: "led", name: "LED panel P2.6" }], stockFailed: false, images: [], imagesFailed: false, nameOfUser: (u) => u, ...over,
});
const text = () => document.body.textContent ?? "";

describe("Project Plan screen", () => {
  it("an ordinary member reads the whole plan, every section, with progress from the task and the equipment line, and can raise a correction but change nothing", () => {
    render(<DeliveryPlanView {...props(plan())} />);
    expect(text()).toContain("D001 Interactive LED welcome wall");
    expect(screen.getByTestId("dp-activation-D001").textContent).toMatch(/Fictional Eli.*Ready by 1 Mar 2027/);
    expect(within(screen.getByTestId("dp-line-L0001")).getByText("Task in progress")).toBeTruthy();
    expect(within(screen.getByTestId("dp-line-L0002")).getByText("Sent 48 of 48, 30 returned, 18 still out")).toBeTruthy();     // delivered and returned stay separate
    expect(within(screen.getByTestId("dp-line-L0003")).getByText("Draft: not released")).toBeTruthy();
    expect(screen.getByTestId("dp-line-L0001").querySelector('a[href="/projects/p1/work?task=t1"]')).toBeTruthy();
    expect(screen.getByTestId("dp-line-L0002").querySelector('a[href="/projects/p1/equipment?request=r1"]')).toBeTruthy();
    expect(screen.queryByTestId("dp-add-deliverable")).toBeNull();
    expect(screen.queryByTestId("dp-release")).toBeNull();
    expect(screen.queryByRole("button", { name: "Edit" })).toBeNull();
    expect(screen.queryByRole("button", { name: "Add requirement" })).toBeNull();
    expect(screen.queryByRole("link", { name: /Import Excel/ })).toBeNull();
    expect(screen.getByRole("link", { name: /Export Excel/ }).getAttribute("href")).toBe("/api/projects/p1/delivery-plan/export");
    expect(screen.getAllByRole("button", { name: "Correction" }).length).toBe(5);        // two deliverables and three lines
    expect(screen.queryByTestId("dp-delegations")).toBeNull();
    // the person who raised a correction sees it waiting, and sees the decision on the earlier one, with the reason
    expect(within(screen.getByTestId("dp-corrections")).getByText(/Waiting for Fictional Pru/)).toBeTruthy();
    expect(screen.getByTestId("dp-decisions").textContent).toMatch(/Correction declined.*decided by Fictional Eli.*Drawing is out of date/);
    // a proposed change is visible to everyone, decided only by the manager
    expect(screen.getByTestId("dp-proposed").textContent).toMatch(/Quantity: 3 to 5.*from an Excel import.*Waiting for the Project Manager/);
  });

  it("a section's delegate edits only that section's lines and may import; they cannot edit a deliverable row or release", () => {
    render(<DeliveryPlanView {...props(plan({ my_sections: ["content"] }), { userId: "content" })} />);
    expect(within(screen.getByTestId("dp-line-L0001")).getByRole("button", { name: "Edit" })).toBeTruthy();
    expect(within(screen.getByTestId("dp-line-L0002")).queryByRole("button", { name: "Edit" })).toBeNull();
    expect(within(screen.getByTestId("dp-line-L0003")).queryByRole("button", { name: "Edit" })).toBeNull();
    expect(screen.getAllByRole("button", { name: "Add requirement" }).length).toBe(2);
    expect(screen.getByRole("link", { name: /Import Excel/ }).getAttribute("href")).toBe("/projects/p1/delivery/import");
    expect(screen.queryByTestId("dp-release")).toBeNull();
    expect(screen.queryByTestId("dp-add-deliverable")).toBeNull();
    expect(screen.getByRole("button", { name: "Withdraw proposal" })).toBeTruthy();       // their own proposal
    // editing a released line says it becomes a proposal before anything is saved
    fireEvent.click(within(screen.getByTestId("dp-line-L0001")).getByRole("button", { name: "Edit" }));
    expect(screen.getByRole("dialog").textContent).toMatch(/already released.*sent to the Project Manager as a proposal/);
    expect(within(screen.getByRole("dialog")).getByRole("button", { name: "Propose change" })).toBeTruthy();
  });

  it("the Project Manager adds, releases, delegates and decides; release says what it will create and that the equipment request stays a draft", () => {
    render(<DeliveryPlanView {...props(plan({ can_manage: true }), { userId: "pm" })} />);
    expect(screen.getByTestId("dp-add-deliverable")).toBeTruthy();
    expect(screen.getByTestId("dp-release").textContent).toBe("Release plan (1)");
    expect(screen.getByTestId("dp-delegations")).toBeTruthy();
    expect(screen.getByRole("button", { name: "Approve change" })).toBeTruthy();
    expect(screen.getByRole("button", { name: "Accept correction" })).toBeTruthy();
    fireEvent.click(screen.getByTestId("dp-release"));
    const preview = screen.getByTestId("dp-release-preview").textContent ?? "";
    expect(preview).toMatch(/1 task will be created and assigned/);
    expect(preview).toMatch(/0 hardware lines will be added to the project's draft equipment request\. It is not sent to the warehouse/);
  });

  it("a release names the lines that need attention, links to each and says what unblocks it", () => {
    const unmatched: DpItem = { ...kiosk, lines: [line({ id: "l9", key: "L0009", section: "hardware", description: "Kiosk screen", inv_item_id: null, assignee_id: null, assignee_name: null })] };
    render(<DeliveryPlanView {...props(plan({ can_manage: true, items: [wall, unmatched] }), { userId: "pm" })} />);
    fireEvent.click(screen.getByTestId("dp-release"));
    const box = screen.getByTestId("dp-release-attention");
    expect(box.textContent).toMatch(/needs? attention before/);
    const link = within(box).getAllByRole("link")[0] as HTMLAnchorElement;
    expect(link.getAttribute("href")).toMatch(/^\/projects\/p1\/delivery#dp-L\d+/);
    expect(box.textContent).toMatch(/Product kiosk: Kiosk screen/);
    expect(box.textContent).toMatch(/Choose the stock item/);
    expect(screen.getByTestId("dp-release-preview").textContent).not.toMatch(/will wait/);
  });

  it("equipment that is with the warehouse cannot be changed from the plan: the form says where to change it and its Save is off", () => {
    render(<DeliveryPlanView {...props(plan({ can_manage: true }), { userId: "pm" })} />);
    fireEvent.click(within(screen.getByTestId("dp-line-L0002")).getByRole("button", { name: "Edit" }));
    const dialog = screen.getByRole("dialog");
    expect(dialog.textContent).toMatch(/already with the warehouse\. Change it on the Equipment tab/);
    expect((within(dialog).getByRole("button", { name: "Propose change" }) as HTMLButtonElement).disabled).toBe(true);
  });

  it("a finished project's plan is read-only for everyone, the manager included", () => {
    render(<DeliveryPlanView {...props(plan({ can_manage: true, my_sections: ["content"] }), { readOnly: true })} />);
    expect(text()).toContain("This project is completed: a read-only record.");
    expect(screen.getByTestId("summary-history").textContent).toMatch(/finished/);                                 // a closed project leads with what happened, not with set-up prompts
    expect(screen.queryByTestId("summary-site")).toBeNull();
    expect(screen.getByTestId("dp-closed").querySelector('a[href="/projects/p1/history"]')).toBeTruthy();       // a closed project leads with completion, history and files
    expect(screen.getByTestId("dp-closed").querySelector('a[href="/projects/p1/documents"]')).toBeTruthy();
    for (const name of ["Edit", "Add requirement", "Correction", "Approve change", "Accept correction"]) expect(screen.queryByRole("button", { name })).toBeNull();
    expect(screen.queryByTestId("dp-release")).toBeNull();
    expect(screen.queryByRole("link", { name: /Import Excel/ })).toBeNull();
  });

  it("an empty plan says what to do; a failed image read says so", () => {
    render(<DeliveryPlanView {...props(plan({ can_manage: true, items: [], corrections: [], changes: [] }), { imagesFailed: true })} />);
    expect(text()).toContain("No technologies or activations yet");
    expect(text()).toMatch(/Add the first activation here\. For a longer list, fill in the Excel template and import it\./);
    expect(text()).not.toMatch(/accepted technologies/);                                             // none to bring in, so they are not mentioned
    const empty = within(screen.getByTestId("dp-empty-actions"));                                    // the empty plan offers the same Add control and Excel menu as the list toolbar
    expect(empty.getByRole("button", { name: "Add technology / activation" })).toBeTruthy();
    expect(empty.getByRole("link", { name: /Download template/ })).toBeTruthy();
    expect(empty.getByRole("link", { name: /Import Excel/ })).toBeTruthy();
    expect(screen.queryByRole("link", { name: /Export Excel/ })).toBeNull();                          // nothing to export yet
    expect(screen.queryByTestId("dp-release")).toBeNull();                                            // nothing to release yet
    expect(screen.getByTestId("summary-next").textContent).toMatch(/The Project Manager is still building the plan|Add the first activation/);
    expect(screen.getByTestId("summary-attention").textContent).toMatch(/No activations yet/);      // never "nothing is holding the plan up"
    expect(text()).toContain("Could not load this project's image files");
  });

  it("an empty plan names the accepted technologies only when there are some, and offers no control to a reader or on a closed project", () => {
    const pending = { brief: null, technologies: [{ name: "Photobooth", qty: 1 }], pending: [{ name: "Photobooth", qty: 1 }] };
    const { unmount } = render(<DeliveryPlanView {...props(plan({ can_manage: true, items: [], corrections: [], changes: [], scope: pending }))} />);
    expect(text()).toMatch(/Bring in the accepted technologies above, or add the first activation here\./);
    expect(screen.getByTestId("dp-empty-actions")).toBeTruthy();
    unmount();
    const reader = render(<DeliveryPlanView {...props(plan({ can_manage: false, my_sections: [], items: [], corrections: [], changes: [], scope: pending }))} />);
    expect(text()).toContain("The Project Manager builds the plan.");
    expect(screen.queryByTestId("dp-empty-actions")).toBeNull();
    expect(screen.queryByRole("button", { name: "Add technology / activation" })).toBeNull();
    reader.unmount();
    render(<DeliveryPlanView {...props(plan({ can_manage: true, items: [], corrections: [], changes: [] }), { readOnly: true })} />);
    expect(text()).toContain("This project is closed. Nothing was added to its plan.");
    expect(screen.queryByTestId("dp-empty-actions")).toBeNull();
    expect(screen.queryByRole("button", { name: "Add technology / activation" })).toBeNull();
  });

  describe("Release 1: the working Project Plan", () => {
    const hw = (over: Partial<DpLine>): DpLine => line({ id: "h1", key: "L0010", section: "hardware", description: "Ring light", qty: 2, assignee_id: null, assignee_name: null, notes: "", ...over });
    const photobooth: DpItem = {
      id: "i9", key: "D001", zone: "", title: "Kids photobooth", specs: null, qty: 2, owner_id: "eng", owner_name: "Fictional Eli", needed_by: "2027-04-28", image_file_id: null, released_at: "2026-11-12T08:00:00Z", version: 1, sort_order: 10,
      lines: [
        hw({}),
        hw({ id: "h2", key: "L0011", description: "Booth screen", inv_item_id: "led", notes: "55 in", released_at: "2026-11-12T08:00:00Z", equipment: { request_id: "r1", request_code: "EQ-1", request_status: "draft", qty: 2, reserved: 0, dispatched: 0, returned: 0 } }),
        line({ id: "c1", key: "L0012", description: "Storyboard", released_at: "2026-11-12T08:00:00Z", detail: { deliverable_type: "Storyboard", count: 1, format: "PDF" }, milestone_id: "m1",
          task: { id: "t9", title: "Kids photobooth: Storyboard", status: "in_progress", start_date: "2027-04-04", due_date: "2027-04-10", blocked: true, blocked_reason: "Waiting for the script", unblock_action: "Chase the client", assignee_name: "Fictional Cara", depends_on: [] } }),
        line({ id: "c2", key: "L0013", description: "First draft", assignee_id: null, assignee_name: "Fictional Cara", start_date: "2027-04-08", needed_by: "2027-04-14", milestone_id: "m1", plan_depends_on: [{ line_id: "c1", line_key: "L0012", title: "Storyboard", task_id: "t9", status: "in_progress", due_date: "2027-04-10" }] }),
        line({ id: "a1", key: "L0014", section: "apps", description: "Cartoon photo app", assignee_id: null, assignee_name: null, detail: { app_count: 1, platform: "Android tablet", device_count: 6 } }),
      ],
    };
    const r1 = (over: Partial<DeliveryPlan> = {}) => plan({
      can_manage: true, items: [photobooth], corrections: [], changes: [], delegations: [{ section: "engineering", user_id: "eng", name: "Fictional Eli" }],
      site_dates: { install_start: "2027-05-01", event_start: "2027-05-03", event_end: "2027-05-04" },
      milestones: [{ id: "m1", title: "Ready for mockup", due_date: "2027-04-12", status: "planned", is_required: true,
        tasks: [{ task_id: "t9", title: "Kids photobooth: Storyboard", status: "in_progress", due_date: "2027-04-10", blocked: true, assignee_name: "Fictional Cara", line_key: "L0012", item_key: "D001" }],
        planned: [{ line_id: "c2", line_key: "L0013", title: "Kids photobooth: First draft", item_key: "D001", needed_by: "2027-04-14", assignee_name: "Fictional Cara" }] }],
      ...over,
    });
    const render1 = (p = r1(), over: Partial<DeliveryPlanViewProps> = {}) => render(<DeliveryPlanView {...props(p, { userId: "pm", today: "2027-04-09", ...over })} />);

    it("leads with the next-step summary: the next site date, what needs attention in priority order, and one next action linked to its row", () => {
      render1();
      const s = screen.getByTestId("plan-summary");
      expect(within(s).getByTestId("summary-site").textContent).toMatch(/1 May 2027.*Installation starts/);
      const attention = within(s).getByTestId("summary-attention").textContent ?? "";
      expect(attention).toMatch(/1 · Open blocker(?!s)/);
      expect(attention).toMatch(/1 · Late dependency(?!ies)/);
      expect(attention).toMatch(/1 · Hardware to source/);
      expect(attention).toMatch(/1 · Equipment draft to send/);
      const next = within(within(s).getByTestId("summary-next")).getByRole("link");
      expect(next.textContent).toMatch(/L0012 Storyboard is blocked: Waiting for the script\. Next: Chase the client/);
      expect(next.getAttribute("href")).toBe("/projects/p1/delivery?open=D001#dp-L0012");
    });

    it("shows each requirement's owner, planned start, due date, status and blocker, and the supply route and state of hardware", () => {
      render1();
      const story = screen.getByTestId("dp-line-L0012").textContent ?? "";
      expect(story).toMatch(/Storyboard × PDF|Storyboard · PDF|Storyboard.*PDF/);
      expect(story).toMatch(/Fictional Cara.*starts 4 Apr 2027.*due 10 Apr 2027.*for Ready for mockup/);
      expect(within(screen.getByTestId("dp-attention-L0012")).getByText(/Blocked: Waiting for the script\. Next: Chase the client/)).toBeTruthy();
      expect(within(screen.getByTestId("dp-line-L0013")).getByText(/Late: Storyboard is due 2027-04-10, after this starts on 2027-04-08/)).toBeTruthy();
      expect(within(screen.getByTestId("dp-line-L0010")).getByText("Specification pending")).toBeTruthy();                 // a manual line stays visible with its state
      expect(within(screen.getByTestId("dp-line-L0010")).getByTestId("dp-who-L0010").textContent).toMatch(/From stock · /);
      expect(within(screen.getByTestId("dp-line-L0011")).getByRole("link", { name: "Review and send to Warehouse" }).getAttribute("href")).toBe("/projects/p1/equipment?request=r1");
      expect(screen.getByTestId("dp-line-L0014").textContent).toMatch(/1 app · Android tablet · 6 devices/);
    });

    it("an activation shows name, quantity, owner, ready-by and a readiness summary; sections with no lines are not drawn; a delegated section with no input is named", () => {
      render1(r1({ delegations: [{ section: "content", user_id: "c", name: "Fictional Cara" }, { section: "engineering", user_id: "eng", name: "Fictional Eli" }] }));
      const card = screen.getByTestId("dp-activation-D001");
      expect(card.textContent).toMatch(/D001 Kids photobooth × 2/);
      expect(card.textContent).toMatch(/Fictional Eli.*Ready by 28 Apr 2027/);
      expect(screen.getByTestId("tracker-progress-D001").textContent).toBe("0 of 2 released requirements finished · 3 drafts");      // real counts, no percentage
      const hw = screen.getByTestId("tracker-hardware-D001");
      expect(hw.textContent).toMatch(/1 missing info · 1 draft · \+1 more/);                                                  // a short phrase in the cell ...
      expect(hw.textContent).toMatch(/0 of 2 finished · 1 missing information · 1 draft · 1 on a draft request/);            // ... the full count in the tooltip and for a screen reader
      expect(hw.querySelector('[title*="0 of 2 finished"]')).toBeTruthy();
      expect(within(card).getAllByRole("heading", { level: 4 }).map((h) => h.textContent?.split(" · ")[0])).toEqual(["Hardware", "Content", "Apps"]);   // no Engineering or Site work heading: nothing recorded there
      expect(screen.getByTestId("dp-waiting-D001").textContent).toBe("Waiting for Fictional Eli: Engineering & integration");
      expect(screen.queryByText("No zone")).toBeNull();                                                                       // a project without zones shows no zone heading
    });

    it("the milestone shows N of M complete with the outstanding tasks, apart from its confirmation", () => {
      render1();
      const m = screen.getByTestId("milestone-Ready for mockup");
      expect(m.textContent).toMatch(/0 of 2 complete/);
      expect(m.textContent).toMatch(/Not ready/);
      expect(m.textContent).toMatch(/Kids photobooth: Storyboard.*in progress, blocked.*due 10 Apr 2027/);
      expect(m.textContent).toMatch(/Kids photobooth: First draft.*not released yet/);
      expect(m.textContent).toMatch(/At risk: 2027-04-14 is after the milestone date 2027-04-12/);
      expect(within(m).getByRole("link", { name: "Kids photobooth: Storyboard" }).getAttribute("href")).toBe("/projects/p1/work?task=t9");
    });

    it("the Timeline draws the same records, lists unscheduled work, and Breakdown and Timeline switch by address", () => {
      render1(r1(), { view: "timeline" });
      const tl = screen.getByTestId("plan-timeline");
      expect(within(tl).getAllByTestId("tl-row-activation")).toHaveLength(1);
      expect(within(tl).getAllByTestId("tl-row-line").map((r) => r.textContent).join("|")).toMatch(/Storyboard.*First draft/);
      expect(screen.getByTestId("tl-dates-c1").textContent).toBe("4–10 Apr");                                                 // exact dates on the row, readable without hovering
      expect(screen.getByTestId("tl-dates-c2").textContent).toBe("8–14 Apr");
      expect(screen.getByTestId("tl-dates-h1").textContent).toBe("Due 28 Apr (the activation's date)");                          // a draft with no due date of its own takes its activation's
      expect(tl.getAttribute("data-mode")).toBe("day");                                                                       // 4 to 28 April is under four weeks: a column for every day
      expect(within(screen.getByTestId("tl-header")).getByTestId("tl-col-2027-04-04").textContent).toMatch(/Sun.*4/);
      expect(screen.getByTestId("tl-bar-c1").getAttribute("data-shape")).toBe("range");
      expect(screen.getByTestId("tl-bar-h1").getAttribute("data-shape")).toBe("due");
      expect(within(tl).getByText(/Late: Storyboard is due/)).toBeTruthy();
      expect(screen.getByTestId("dp-view-timeline").getAttribute("aria-current")).toBe("page");
      expect(screen.getByTestId("dp-view-breakdown").getAttribute("href")).toBe("/projects/p1/delivery");
      expect(screen.queryByTestId("dp-line-L0012")).toBeNull();
    });

    it("a long schedule gets weekly labels but every row still states its exact dates; work with no dates says No dates and is listed", () => {
      const long = r1({ items: [{ ...photobooth, needed_by: null, lines: [
        line({ id: "x1", key: "L0030", description: "Early", assignee_name: "Fictional Cara", start_date: "2027-04-28", needed_by: "2027-05-02" }),
        line({ id: "x2", key: "L0031", description: "Late", assignee_name: "Fictional Cara", needed_by: "2027-07-14" }),
        line({ id: "x3", key: "L0032", description: "Undated", assignee_name: "Fictional Cara" }),
      ] }], milestones: [] });
      render1(long, { view: "timeline" });
      const tl = screen.getByTestId("plan-timeline");
      expect(tl.getAttribute("data-mode")).toBe("week");
      const header = within(screen.getByTestId("tl-header"));
      expect(header.getByTestId("tl-col-2027-04-28").textContent).toBe("28 Apr 2027");   // the first label carries the year
      expect(header.getByTestId("tl-col-2027-05-05").textContent).toBe("5 May");
      expect(header.queryByTestId("tl-col-2027-04-29")).toBeNull();                                  // weekly, not daily
      expect(screen.getByTestId("tl-dates-x1").textContent).toBe("28 Apr – 2 May");                    // across a month, exact
      expect(screen.getByTestId("tl-dates-x2").textContent).toBe("Due 14 Jul");
      expect(screen.getByTestId("tl-dates-x3").textContent).toBe("No dates");
      expect(screen.getByTestId("tl-nodates-x3")).toBeTruthy();
      expect(within(screen.getByTestId("tl-unscheduled")).getByText("Undated")).toBeTruthy();
    });

    it("scope that exists only as a brief is a collapsed panel that never takes a column from the table; accepted technologies not yet in the plan are offered once to the manager", () => {
      render1(r1({ scope: { brief: "Photobooth with a cartoon app, printed on the spot.", technologies: [], pending: [] } }));
      expect(screen.getByTestId("dp-brief").textContent).toMatch(/Photobooth with a cartoon app/);
      expect(screen.getByTestId("dp-brief").textContent).toMatch(/the handover has a brief only/);
      expect(screen.getByTestId("dp-brief").closest(".grid")).toBeNull();                       // no side column beside the table
      expect(screen.getByTestId("dp-brief").querySelector("details")?.hasAttribute("open")).toBe(false);      // the plan has activations to read it beside
      cleanup();
      render1(r1({ items: [], scope: { brief: null, technologies: [{ name: "Photobooth", qty: 2 }], pending: [{ name: "Photobooth", qty: 2 }, { name: "Cartoon app", qty: 1 }] } }));
      const pending = screen.getByTestId("dp-scope-pending").textContent ?? "";
      expect(pending).toMatch(/Next step: bring in the accepted technologies/);
      expect(pending).toMatch(/2 technologies that are not in the plan yet: Photobooth × 2, Cartoon app × 1/);
      expect(pending).not.toMatch(/manual step/);                                                                                 // the long explanation is behind the ⓘ, not in the card
      fireEvent.pointerEnter(within(screen.getByTestId("dp-scope-pending")).getByTestId("dp-seed-help"), { pointerType: "mouse" });
      expect(screen.getByRole("tooltip").textContent).toMatch(/manual step: accepting a handover does not add anything to the plan by itself/);
      expect(screen.getByTestId("plan-summary").compareDocumentPosition(screen.getByTestId("dp-scope-pending")) & Node.DOCUMENT_POSITION_PRECEDING).toBeTruthy();   // shown above the summary, first thing on the page
      expect(screen.getByTestId("dp-seed-scope").textContent).toBe("Bring in accepted technologies (2)");
      cleanup();
      render(<DeliveryPlanView {...props(r1({ can_manage: false, items: [], scope: { brief: null, technologies: [{ name: "Photobooth" }], pending: [{ name: "Photobooth" }] } }), { userId: "tech", today: "2027-04-09" })} />);
      expect(screen.queryByTestId("dp-scope-pending")).toBeNull();                                                            // only a manager brings the scope in
    });

    it("an approved change the task could not take is flagged Task update pending, with the resolve control for a manager only", () => {
      const pending = r1({ items: [{ ...photobooth, lines: [line({ id: "p1", key: "L0020", description: "Integration test", assignee_id: "eng", assignee_name: "Fictional Dev", needed_by: "2027-04-30", released_at: "x",
        task: { id: "tp", title: "x", status: "done", start_date: null, due_date: "2027-04-26", blocked: false, assignee_name: "Fictional Cara", depends_on: [] },
        task_pending: { fields: { assignee_id: "eng", due_date: "2027-04-30" }, reason: "A done task can no longer be edited" } })] }] });
      render1(pending);
      const row = screen.getByTestId("dp-line-L0020");
      expect(within(row).getByTestId("dp-attention-L0020").textContent).toMatch(/Task update pending: A done task can no longer be edited/);
      expect(within(screen.getByTestId("dp-pending-L0020")).getByRole("button", { name: "Resolve" })).toBeTruthy();
      cleanup();
      render(<DeliveryPlanView {...props({ ...pending, can_manage: false }, { userId: "tech", today: "2027-04-09" })} />);
      expect(within(screen.getByTestId("dp-pending-L0020")).queryByRole("button", { name: "Resolve" })).toBeNull();
      expect(screen.getByTestId("dp-pending-L0020").textContent).toMatch(/The Project Manager can resolve it/);
      cleanup();
      const cleared = r1({ items: [{ ...photobooth, lines: [line({ id: "p2", key: "L0021", description: "Cleared dates", assignee_id: "eng", assignee_name: "Fictional Dev", released_at: "x",
        task: { id: "tq", title: "x", status: "done", start_date: "2027-09-01", due_date: "2027-09-04", blocked: false, assignee_name: "Fictional Cara", milestone_id: "m1", depends_on: [] },
        task_pending: { fields: { start_date: null as unknown as string, due_date: null as unknown as string, milestone_id: null as unknown as string }, reason: "A done task can no longer be edited" } })] }] });
      render1(cleared);
      const text = screen.getByTestId("dp-pending-L0021").textContent ?? "";
      expect(text).toMatch(/The plan says start date cleared, due date cleared, milestone cleared; the task still has Fictional Cara, start 1 Sept? 2027, due 4 Sept? 2027, milestone Ready for mockup/);
      expect(within(screen.getByTestId("dp-pending-L0021")).getByRole("button", { name: "Resolve" })).toBeTruthy();
    });

    it("the line form shows only the fields of its section: a hardware line has a supply route, an app has devices, a simple job never meets the rest", () => {
      render1();
      // an unmatched From stock line says what to do on the line itself: the same form, opened by "Match to stock"
      fireEvent.click(within(screen.getByTestId("dp-line-L0010")).getByRole("button", { name: "Match to stock" }));
      let dialog = screen.getByRole("dialog");
      expect(within(dialog).getByLabelText("How is it supplied?")).toBeTruthy();
      expect(within(dialog).getByLabelText("Stock item").textContent).toMatch(/Not matched yet: choose the stock item/);
      expect(within(dialog).queryByLabelText("Number of devices")).toBeNull();
      fireEvent.change(within(dialog).getByLabelText("How is it supplied?"), { target: { value: "rent" } });
      expect(within(dialog).queryByLabelText("Stock item")).toBeNull();
      expect(within(dialog).getByLabelText("Supplier")).toBeTruthy();
      cleanup();
      render1();
      fireEvent.click(within(screen.getByTestId("dp-line-L0014")).getByRole("button", { name: "Edit" }));
      dialog = screen.getByRole("dialog");
      expect(within(dialog).getByLabelText("Number of devices")).toBeTruthy();
      expect(within(dialog).getByLabelText("Platform")).toBeTruthy();
      expect(within(dialog).queryByText(/One app on six screens is one app and six devices/)).toBeNull();                         // the example is behind the ⓘ beside the label
      fireEvent.pointerEnter(within(dialog).getByTestId("info-hint-number-of-devices"), { pointerType: "mouse" });
      expect(screen.getByRole("tooltip").textContent).toMatch(/One app on six screens is one app and six devices/);
      expect(within(dialog).queryByLabelText("Resolution")).toBeNull();
    });
  });
});

describe("Project Plan screen: compact Breakdown, Quick add and order", () => {
  const two: DpItem = { ...kiosk, lines: [line({ id: "k1", key: "L0010", section: "hardware", description: "Batak unit", qty: 4, assignee_id: null, assignee_name: null }), line({ id: "k2", key: "L0011", section: "hardware", description: "Network switch", qty: 1, assignee_id: null, assignee_name: null })] };
  const open = (p: DeliveryPlan, over: Partial<DeliveryPlanViewProps> = {}) => render(<DeliveryPlanView {...props({ ...p, items: [two] }, { today: "2026-11-13", ...over })} />);

  it("a requirement is one compact row: name and quantity, who, dates, status and actions, under one column heading per section", () => {
    open(plan({ can_manage: true }));
    const row = screen.getByTestId("dp-line-L0010");
    expect(within(row).getByTestId("dp-name-L0010").textContent).toContain("Batak unit × 4");
    expect(within(row).getByTestId("dp-who-L0010").textContent).toMatch(/From stock · Not matched to stock/);
    expect(within(row).getByTestId("dp-when-L0010").textContent).toMatch(/no date recorded/);
    expect(within(row).getByTestId("dp-status-L0010").textContent).toMatch(/Specification pending/);
    expect(row.className).toMatch(/md:grid-cols-\[/);                                      // a table row from the md breakpoint, stacked below it
    const section = screen.getByTestId("dp-section-D002-hardware");
    expect(section.textContent).toMatch(/Requirement.*Supply \/ owner.*Dates.*Status.*Actions/);
  });

  it("the Project Manager can Quick add and reorder; a section's delegate only in their section; an ordinary member and a finished project in none", () => {
    open(plan({ can_manage: true }));
    expect(screen.getByRole("button", { name: "Quick add" })).toBeTruthy();
    expect(screen.getByRole("button", { name: "Move L0010 down" })).toBeTruthy();
    expect(screen.getByRole("button", { name: "Move L0011 up" })).toBeTruthy();
    cleanup();
    open(plan({ my_sections: ["content"] }));
    expect(screen.getByRole("button", { name: "Quick add" })).toBeTruthy();               // Content is theirs
    expect(screen.queryByRole("button", { name: /Move L0010/ })).toBeNull();               // the hardware rows are not
    cleanup();
    open(plan());
    expect(screen.queryByRole("button", { name: "Quick add" })).toBeNull();
    expect(screen.queryByRole("button", { name: /Move L0010/ })).toBeNull();
    cleanup();
    open(plan({ can_manage: true }), { readOnly: true });
    expect(screen.queryByRole("button", { name: "Quick add" })).toBeNull();
    expect(screen.queryByRole("button", { name: /Move L0010/ })).toBeNull();
  });
});

describe("Tracker: rows, filters and messages (fictional data)", () => {
  const bare = (n: number): DpItem => ({ id: `b${n}`, key: `D00${n}`, zone: "", title: `Activation ${n}`, specs: null, owner_id: null, owner_name: null, needed_by: null, image_file_id: null, released_at: null, version: 1, sort_order: n * 10, lines: [] });
  const four = () => [bare(1), bare(2), bare(3), bare(4)];
  const mgr = (items: DpItem[], over: Partial<DeliveryPlanViewProps> = {}) => render(<DeliveryPlanView {...props(plan({ can_manage: true, items, corrections: [], changes: [], delegations: [] }), { userId: "pm", ...over })} />);

  it("four activations with no requirement are four rows needing requirements, never an empty plan", () => {
    mgr(four());
    expect(text()).not.toMatch(/Nothing in the plan yet|Add the first technology or activation/);
    expect(screen.getByTestId("summary-needs-requirements").textContent).toBe("4 activations need requirements");
    expect(screen.getByTestId("summary-next").textContent).toMatch(/Open D001 and add its requirements/);
    expect(screen.getByTestId("tracker-count").textContent).toBe("4 activations");
    for (const k of ["D001", "D002", "D003", "D004"]) expect(screen.getByTestId(`tracker-add-${k}`).textContent).toBe("Add requirements");
    expect(screen.getByTestId("tracker-progress-D001").textContent).toBe("No requirements yet");
    expect(screen.getByTestId("tracker-filter-attention").textContent).toMatch(/Needs attention\s*4/);
  });

  it("the Add requirements action opens that exact row and lands on the existing Add requirement control", () => {
    mgr(four());
    const row = screen.getByTestId("dp-activation-D002");
    expect(row.getAttribute("data-open")).toBe("false");
    expect((screen.getByTestId("tracker-toggle-D002") as HTMLButtonElement).getAttribute("aria-expanded")).toBe("false");
    fireEvent.click(screen.getByTestId("tracker-add-D002"));
    expect(screen.getByTestId("dp-activation-D002").getAttribute("data-open")).toBe("true");
    expect(screen.getByTestId("dp-activation-D001").getAttribute("data-open")).toBe("false");          // only the chosen row opens
    expect(within(row).getByRole("button", { name: "Add requirement" })).toBeTruthy();                  // the existing form, not a copy
  });

  it("a row opens and closes from its title, and its details are the existing breakdown", () => {
    render(<DeliveryPlanView {...props(plan({ can_manage: true, items: [wall, kiosk, bare(3)] }), { userId: "pm" })} />);
    const toggle = screen.getByTestId("tracker-toggle-D001");
    expect(toggle.getAttribute("aria-expanded")).toBe("false");
    fireEvent.click(toggle);
    expect(toggle.getAttribute("aria-expanded")).toBe("true");
    expect(within(screen.getByTestId("dp-activation-D001")).getAllByRole("button", { name: "Edit" }).length).toBeGreaterThan(0);      // the activation's own Edit and each requirement's Edit
    fireEvent.click(toggle);
    expect(toggle.getAttribute("aria-expanded")).toBe("false");
  });

  it("filters and search work on what is loaded, say how many match, and clear again; a plan with rows never says it is empty", () => {
    render(<DeliveryPlanView {...props(plan({ can_manage: true, items: [wall, kiosk, bare(3)] }), { userId: "eng" })} />);
    fireEvent.click(screen.getByTestId("tracker-filter-mine"));                         // eng owns D001
    expect(screen.getByTestId("tracker-count").textContent).toBe("Showing 1 of 3");
    expect(screen.queryByTestId("dp-activation-D002")).toBeNull();
    fireEvent.click(screen.getByTestId("tracker-clear"));
    expect(screen.getByTestId("tracker-count").textContent).toBe("3 activations");
    fireEvent.change(screen.getByTestId("tracker-search"), { target: { value: "zzz-nothing" } });
    expect(screen.getByTestId("tracker-no-match").textContent).toMatch(/No activation matches “zzz-nothing”\./);
    expect(screen.getByTestId("tracker-no-match").textContent).toMatch(/The plan has 3 activations/);       // no matches is not no plan
    fireEvent.click(within(screen.getByTestId("tracker-no-match")).getByRole("button", { name: "Clear filters" }));
    expect(screen.getByTestId("tracker-count").textContent).toBe("3 activations");
  });

  it("a link to an activation shows it even when the saved filter would hide it", () => {
    window.history.replaceState(null, "", "/projects/p1/delivery?show=mine&open=D003");      // the address the page was made for
    render(<DeliveryPlanView {...props(plan({ can_manage: true, items: [wall, kiosk, bare(3)] }), { userId: "pm", initialFilter: "mine", openKey: "D003" })} />);
    expect(screen.getByTestId("dp-activation-D003").getAttribute("data-open")).toBe("true");
    expect(screen.queryByTestId("dp-activation-D002")).toBeNull();
  });

  it("a page made for an earlier address takes the opened row and filter from the address it is shown at (Back from a task)", () => {
    window.history.replaceState(null, "", "/projects/p1/delivery?show=attention&q=kiosk&open=D002");
    render(<DeliveryPlanView {...props(plan({ can_manage: true, items: [wall, kiosk, bare(3)] }), { userId: "pm", initialFilter: "all", initialQuery: "", openKey: null })} />);
    expect(screen.getByTestId("dp-activation-D002").getAttribute("data-open")).toBe("true");
    expect((screen.getByTestId("tracker-search") as HTMLInputElement).value).toBe("kiosk");
    expect(screen.getByTestId("tracker-filter-attention").getAttribute("aria-pressed")).toBe("true");
  });

  it("a person who can only read sees no add action and is told who is awaited; a closed project offers none and keeps its link to history", () => {
    render(<DeliveryPlanView {...props(plan({ can_manage: false, my_sections: [], items: four(), corrections: [], changes: [], delegations: [] }))} />);
    expect(screen.queryByTestId("tracker-add-D001")).toBeNull();
    expect(screen.getByTestId("tracker-next-D001").textContent).toBe("Waiting for the Project Manager to add requirements");
    expect(screen.getByTestId("summary-next").textContent).toMatch(/Waiting for the Project Manager to add requirements/);
    cleanup();
    mgr(four(), { readOnly: true });
    expect(screen.queryByTestId("tracker-add-D001")).toBeNull();
    expect(screen.queryByTestId("summary-needs-requirements")).toBeNull();
    expect(screen.getByTestId("tracker-next-D001").textContent).toBe("No requirements were recorded");
  });

  it("the Excel template, import and export are one menu, and the old views stay reachable", () => {
    mgr(four(), {});
    expect(within(screen.getByTestId("dp-excel-menu")).getAllByRole("link").map((a) => a.textContent?.trim())).toEqual(["Download template", "Import Excel", "Export Excel"]);
    cleanup();
    render(<DeliveryPlanView {...props(plan({ can_manage: false, my_sections: [], items: four() }))} />);
    expect(within(screen.getByTestId("dp-excel-menu")).getAllByRole("link").map((a) => a.textContent?.trim())).toEqual(["Download template", "Export Excel"]);       // import needs a section to edit
    expect(screen.getByTestId("dp-view-timeline").getAttribute("href")).toBe("/projects/p1/delivery?view=timeline");
    expect(screen.getByTestId("dp-view-deliverables").getAttribute("href")).toBe("/projects/p1/delivery?view=deliverables");
  });
});

describe("the compact Tracker: one toolbar, one attention line, concise cells", () => {
  const task = (over: Record<string, unknown> = {}) => ({ id: "t9", title: "x", status: "in_progress", due_date: "2027-03-01", blocked: false, assignee_name: "Fictional Cara", ...over });
  const hwLine = (eq: Partial<NonNullable<DpLine["equipment"]>>): DpLine => line({ id: "h1", key: "L0010", section: "hardware", description: "Display", qty: 5, inv_item_id: "led", assignee_id: null, assignee_name: null, released_at: "2026-11-12T08:00:00Z",
    equipment: { request_id: "r9", request_code: "EQ-9", request_status: "in_progress", qty: 5, reserved: 5, dispatched: 1, returned: 0, ...eq } as DpLine["equipment"] });
  const one = (over: Partial<DpItem>): DpItem => ({ ...wall, ...over });

  it("the Tracker view has no repeated heading and no row of view links: every other view and schedule is one Views menu, each with its purpose", () => {
    render(<DeliveryPlanView {...props(plan({ can_manage: true }), { userId: "pm" })} />);
    expect(screen.queryByTestId("tracker-heading")).toBeNull();
    expect(screen.queryByRole("navigation", { name: "Plan views" })).toBeNull();
    expect(screen.queryByTestId("dp-schedules-links")).toBeNull();
    const menu = within(screen.getByTestId("dp-views-menu"));
    expect(menu.getAllByRole("link").map((a) => a.getAttribute("href"))).toEqual([
      "/projects/p1/delivery", "/projects/p1/delivery?view=timeline", "/projects/p1/delivery?view=deliverables", "/projects/p1/plan?plan=site", "/projects/p1/plan?plan=delivery", "/projects/p1/plan?mode=calendar"]);
    expect(menu.getByTestId("dp-site-schedule-link").textContent).toMatch(/Site schedule.*Runs on site/);
    expect(screen.getByTestId("dp-help")).toBeTruthy();                                   // the explanation is behind the circled help control
    expect(screen.getByTestId("dp-add-deliverable").className).toMatch(/brand-gradient/);   // one dominant action ...
    expect(screen.getByTestId("dp-release").className).not.toMatch(/brand-gradient/);       // ... the release is quieter
  });

  it("another view names itself once and offers the way back to the Tracker", () => {
    render(<DeliveryPlanView {...props(plan({ can_manage: true }), { userId: "pm", view: "deliverables", deliverablesSlot: <p>register</p> })} />);
    expect(screen.getByTestId("dp-view-title").textContent).toBe("Deliverables");
    expect(screen.getByTestId("dp-back-to-tracker").getAttribute("href")).toBe("/projects/p1/delivery");
  });

  it("an overdue activation with no overdue task line is in the attention line, in the row and under the Needs attention filter, with the same count", () => {
    const late = one({ id: "iL", key: "D007", title: "Late wall", needed_by: "2026-12-01", lines: [line({ id: "lx", key: "L0070", released_at: "2026-11-12T08:00:00Z", task: task() })] });
    render(<DeliveryPlanView {...props(plan({ items: [late], corrections: [], changes: [] }), { today: "2026-12-14" })} />);
    expect(screen.getByTestId("summary-counts").textContent).toMatch(/1 overdue activation(?!s)/);                    // one, not "1 overdue activations"
    expect(screen.getByTestId("summary-counts").textContent).toMatch(/1 activation to review/);
    expect(screen.getByTestId("tracker-filter-attention").textContent).toMatch(/1$/);        // the headline and the filter count the same activations
    expect(screen.getByTestId("tracker-date-D007").textContent).toBe("Ready by 1 Dec 2026 (overdue)");
    expect(screen.getByTestId("tracker-next-D007").textContent).toBe("D007 Late wall was due 2026-12-01");
    fireEvent.click(screen.getByTestId("tracker-filter-attention"));
    expect(screen.getByTestId("dp-activation-D007")).toBeTruthy();
  });

  it("a part-sent requirement reads 'sent 1 of 5', never as delivered, with a bar for the sent share and the full wording for a screen reader", () => {
    const it1 = one({ lines: [hwLine({ dispatched: 1, returned: 0 })] });
    render(<DeliveryPlanView {...props(plan({ items: [it1], corrections: [], changes: [] }))} />);
    const cell = screen.getByTestId("tracker-hardware-D001");
    expect(cell.textContent).toMatch(/sent 1 of 5/);
    expect(cell.textContent).toMatch(/0 of 1 finished · sent 1 of 5/);
    expect(cell.textContent).not.toMatch(/All done|returned 5|finished 1 of 1/);
    expect((screen.getByTestId("tracker-status-hardware-D001-bar").firstElementChild as HTMLElement).style.width).toBe("20%");
    expect(screen.getByTestId("tracker-next-D001").textContent).toMatch(/Sent 1 of 5, 4 outstanding, 1 still out/);
    expect(within(screen.getByTestId("dp-line-L0010")).getByText("Sent 1 of 5, 4 outstanding, 1 still out")).toBeTruthy();
  });

  it("a requirement that was only cancelled is never 'All requirements finished'", () => {
    const it1 = one({ lines: [line({ id: "lc", key: "L0071", released_at: "2026-11-12T08:00:00Z", task: task({ status: "cancelled" }) })] });
    render(<DeliveryPlanView {...props(plan({ items: [it1], corrections: [], changes: [] }))} />);
    expect(screen.getByTestId("tracker-next-D001").textContent).toBe("Nothing was finished: 1 requirement was cancelled or deferred");
    expect(text()).not.toMatch(/All requirements finished/);
  });

  it("a closed project leads with its history, keeps equipment still out, and shows no pending proposal, correction or site-date prompt", () => {
    render(<DeliveryPlanView {...props(plan({ can_manage: true, items: [one({ lines: [hwLine({ dispatched: 5, returned: 2 }), line({ id: "d1", key: "L0072" })] })] }), { userId: "pm", readOnly: true })} />);
    expect(screen.getByTestId("summary-history").textContent).toMatch(/1 of 2 finished · 1 not finished · 3 units still out/);
    expect(screen.getByTestId("summary-next").textContent).toMatch(/3 units are still out/);
    expect(screen.queryByTestId("dp-proposed")).toBeNull();
    expect(screen.queryByTestId("dp-corrections")).toBeNull();
    expect(screen.queryByTestId("summary-site")).toBeNull();
    expect(screen.queryByTestId("dp-add-deliverable")).toBeNull();
    expect(screen.queryByTestId("dp-release")).toBeNull();
    expect(screen.getByTestId("tracker-next-D001").textContent).toBe("3 units are still out: confirm the return on Equipment");
  });

  // ---- finished projects: recorded attention is history, never a current action --------------------------------------------------------------------------------------------
  const blockedLine = () => line({ id: "bl", key: "L0080", released_at: "2026-11-12T08:00:00Z", task: task({ blocked: true, due_date: "2027-03-01" }) });
  const draftReq = () => hwLine({ request_status: "draft", dispatched: 0, reserved: 0, returned: 0 });
  const closed = (lines: DpLine[]) => render(<DeliveryPlanView {...props(plan({ can_manage: true, items: [one({ needed_by: "2027-02-01", lines })], corrections: [], changes: [] }), { userId: "pm", readOnly: true, today: "2027-06-01" })} />);

  it("a completed project with a recorded blocker, an overdue line and an unsent draft request reports history: nothing is offered as current work", () => {
    closed([blockedLine(), hwLine({ request_status: "draft", dispatched: 0, reserved: 0, returned: 0 })]);
    const s = screen.getByTestId("plan-summary");
    expect(screen.getByTestId("summary-history")).toBeTruthy();
    expect(screen.queryByTestId("summary-counts")).toBeNull();                                           // no "1 open blocker" / "1 overdue" alarm line
    expect(screen.getByTestId("summary-next").textContent).toBe("Next: Closed. The plan is kept as a record.");
    expect(s.textContent).not.toMatch(/blocked|overdue|No owner|send it to Warehouse|Review and send/i);
    expect(screen.getByTestId("tracker-next-D001").textContent).toBe("0 finished · 2 not finished");     // history, not "L0080 ... is blocked"
    expect(screen.getByTestId("tracker-date-D001").textContent).toBe("Ready by 1 Feb 2027");            // the fact is kept, with no "(overdue)" alarm
    expect(screen.getByTestId("tracker-date-D001").className).not.toMatch(/red/);
    expect(screen.getByTestId("tracker-filter-attention").textContent).toMatch(/0$/);
    expect(text()).not.toMatch(/Review and send to Warehouse|Review and release/);
    // The facts and their record links stay, in the quiet colour and in the past tense.
    const att = screen.getByTestId("dp-attention-L0080");
    expect(att.textContent).toMatch(/Was blocked/);
    expect(att.innerHTML).not.toMatch(/os-red/);
    expect(within(screen.getByTestId("dp-line-L0080")).getByRole("link", { name: "Open task" }).getAttribute("href")).toBe("/projects/p1/work?task=t9");
    const req = within(screen.getByTestId("dp-line-L0010")).getByRole("link", { name: "Open equipment request (draft, never sent)" });
    expect(req.getAttribute("href")).toBe("/projects/p1/equipment?request=r9");
  });

  it("the same completed project with equipment still out keeps that one prompt, linked to its row, and nothing else", () => {
    closed([blockedLine(), hwLine({ dispatched: 5, returned: 2 })]);
    const next = screen.getByTestId("summary-next");
    expect(next.textContent).toBe("Next: 3 units are still out: confirm the return on Equipment");
    expect(within(next).getByRole("link").getAttribute("href")).toBe("/projects/p1/delivery?open=D001#dp-D001");
    expect(screen.getByTestId("summary-history").textContent).toMatch(/3 units still out/);
    expect(screen.getByTestId("tracker-next-D001").textContent).toBe("3 units are still out: confirm the return on Equipment");
    expect(screen.getByTestId("tracker-filter-attention").textContent).toMatch(/1$/);                 // only the return is "needs attention"
    expect(screen.getByTestId("plan-summary").textContent).not.toMatch(/blocked|overdue/i);
  });

  it("singular and plural wording: 1 open blocker, 1 overdue task, 1 overdue activation; more than one is plural", () => {
    const late = one({ id: "iL", key: "D007", title: "Late wall", needed_by: "2026-12-01", lines: [line({ id: "lx", key: "L0070", released_at: "2026-11-12T08:00:00Z", task: task({ blocked: true, blocked_reason: "No script", due_date: "2026-12-05" }) })] });
    render(<DeliveryPlanView {...props(plan({ items: [late], corrections: [], changes: [] }), { today: "2026-12-14" })} />);
    const c = screen.getByTestId("summary-counts").textContent ?? "";
    expect(c).toMatch(/1 open blocker(?!s)/);
    expect(c).toMatch(/1 overdue task(?!s)/);
    expect(c).toMatch(/1 overdue activation(?!s)/);
    expect(screen.getByTestId("summary-attention").textContent).toMatch(/1 · Open blocker(?!s)/);
    cleanup();
    const two = [late, one({ id: "iM", key: "D008", title: "Second", needed_by: "2026-12-02", lines: [line({ id: "ly", key: "L0071", released_at: "2026-11-12T08:00:00Z", task: task({ blocked: true, due_date: "2026-12-06" }) })] })];
    render(<DeliveryPlanView {...props(plan({ items: two, corrections: [], changes: [] }), { today: "2026-12-14" })} />);
    expect(screen.getByTestId("summary-counts").textContent).toMatch(/2 open blockers.*2 overdue tasks.*2 overdue activations/);
  });

  it("a phone row shows the Hardware and Content statuses compactly when those categories exist, and not for a category the activation lacks", () => {
    render(<DeliveryPlanView {...props(plan({ items: [one({ lines: [hwLine({ dispatched: 1 }), line({ id: "cx", key: "L0090", released_at: "2026-11-12T08:00:00Z", task: task() })] }), one({ id: "i3", key: "D003", title: "Only content", lines: [line({ id: "cy", key: "L0091", released_at: "2026-11-12T08:00:00Z", task: task() })] }), one({ id: "i4", key: "D004", title: "Third", lines: [] })], corrections: [], changes: [] }))} />);
    const m = screen.getByTestId("tracker-mobile-status-D001");
    expect(m.textContent).toMatch(/sent 1 of 5/);
    expect(m.textContent).toMatch(/in progress/);
    expect(within(m).getByRole("img", { name: "Hardware" })).toBeTruthy();
    expect(within(m).getByRole("img", { name: "Content" })).toBeTruthy();
    const only = screen.getByTestId("tracker-mobile-status-D003");
    expect(within(only).queryByRole("img", { name: "Hardware" })).toBeNull();
    fireEvent.click(screen.getByTestId("tracker-toggle-D001"));                                      // (three rows: none starts opened)
    expect(screen.queryByTestId("tracker-mobile-status-D001")).toBeNull();                          // opened: the full section summary replaces it, nothing twice
  });
});
