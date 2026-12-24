import { beforeEach, describe, expect, it, vi } from "vitest";
import type { DpItem, DpLine, DeliveryPlan } from "@/lib/projects/delivery-plan/model";
import type { OsExtras } from "@/lib/projects/delivery-plan/os";
import type { OutputVersion, RegisterRow } from "@/lib/projects/phase2/model";
import { creativeFacts } from "@/lib/projects/delivery-plan/creative";

// The REAL page function with its data layer mocked: the decision under test is whether the Tracker is handed the deliverables register, and how many times it is read.
const loadRegister = vi.fn();
const loadOsExtras = vi.fn();
let status = "active";
vi.mock("@/components/projects/sales-inputs-panel", () => ({ SalesInputsPanel: () => null }));
vi.mock("@/components/fm1/job-folder-slot", () => ({ Fm1JobFolderSlot: () => null }));
vi.mock("@/components/fm2/project-files", () => ({ Fm2ProjectFiles: () => null }));
vi.mock("next/navigation", () => ({ notFound: () => { throw new Error("notFound"); }, redirect: () => { throw new Error("redirect"); } }));
vi.mock("@/lib/projects/context", () => ({ getProjectsContext: async () => ({ userId: "u1" }) }));
vi.mock("@/lib/projects/data", () => ({
  loadProjectView: async () => ({ level: "details", canManage: true, headOfTeamIds: [], nameOf: (x: string) => x, project: { status, company_id: "c1" } }),
  memberOptions: () => [],
}));
vi.mock("@/lib/projects/delivery-plan/data", () => ({ loadDeliveryPlan: async () => ({ state: "ok", plan: planNow }) }));
vi.mock("@/lib/projects/delivery-plan/os-data", () => ({ loadOsExtras: (...a: unknown[]) => loadOsExtras(...a) }));
vi.mock("@/lib/projects/phase2/data", () => ({ loadRegister: (...a: unknown[]) => loadRegister(...a), loadProjectFileChoices: async () => [] }));
vi.mock("@/lib/supabase/server", () => ({
  createClient: async () => {
    const q: Record<string, unknown> = {};
    for (const m of ["select", "eq", "neq", "is", "like", "order", "limit"]) q[m] = () => q;
    q.then = (res: (v: unknown) => unknown) => res({ data: [], error: null });
    return { from: () => q };
  },
}));
vi.mock("@/components/projects/delivery/delivery-plan-view", () => ({ DeliveryPlanView: () => null }));
vi.mock("@/components/projects/deliverables/output-views", () => ({ RegisterView: () => null }));
import DeliveryPlanPage from "./page";

const ver = (o: Partial<OutputVersion>): OutputVersion => ({ id: "v", version_no: 1, status: "awaiting", item_count: 1, mutable_link: false, note: null, submitted_by: "u", submitted_by_name: "Fictional Sam", attached_at: "2027-02-01T08:00:00Z", decided_at: null, decided_by_name: null, decision_note: null, approved_at: null, approved_by_name: null, file: null, snapshot: null, feedback: [], ...o });
const row = (taskId: string, versions: OutputVersion[]): RegisterRow => ({ task_id: taskId, task_title: "Final export (output title differs)", task_status: "done", task_due: null, blocked: false, requires_review: true, team_id: null, assignee_id: "u", assignee_name: "A", output_label: "Master file", output_qty: 1, output_required: true, activation: null, milestone: null, state: "awaiting_review", versions_count: versions.length, current: versions[versions.length - 1] ?? null, versions });
const line = (id: string, section: DpLine["section"], description: string, released = true): DpLine => ({ id, key: id, section, description, qty: null, inv_item_id: null, assignee_id: null, assignee_name: null, needed_by: null, notes: null, released_at: released ? "2027-01-01" : null, version: 1, task: released ? { id: `task-${id}`, title: description, status: "done", due_date: null, blocked: false, assignee_name: "A" } : null, equipment: null });
const itemOf = (lines: DpLine[]): DpItem => ({ id: "it1", key: "D001", zone: "", title: "Screens", specs: null, owner_id: null, owner_name: null, needed_by: null, image_file_id: null, released_at: "2027-01-01", version: 1, sort_order: 0, lines } as unknown as DpItem);
const planOf = (lines: DpLine[]): DeliveryPlan => ({ rev: 1, can_manage: true, my_sections: [], delegations: [], corrections: [], changes: [], items: [itemOf(lines)], scope: null } as unknown as DeliveryPlan);
const extrasOf = (o: Partial<OsExtras> = {}): OsExtras => ({ rev: 1, scope: [], item_langs: [], line_ext: [], inputs: [], file_links: [], ...o });
let planNow: DeliveryPlan;

// The page returns an element tree: find the DeliveryPlanView element and read the props the page gave it.
const findPlanView = (n: unknown): Record<string, unknown> | null => {
  if (!n || typeof n !== "object") return null;
  if (Array.isArray(n)) { for (const c of n) { const f = findPlanView(c); if (f) return f; } return null; }
  const el = n as { type?: unknown; props?: { children?: unknown } & Record<string, unknown> };
  if (el.props && "plan" in el.props && "readOnly" in el.props && "extras" in el.props) return el.props;
  return el.props ? findPlanView(el.props.children) : null;
};
const render = async (view?: string) => {
  const tree = await DeliveryPlanPage({ params: Promise.resolve({ id: "p1" }), searchParams: Promise.resolve(view ? { view } : {}) } as never);
  return findPlanView(tree)!;
};
const submittedApproved = (p: Record<string, unknown>, lineId = "x1") => {
  const plan = p.plan as DeliveryPlan; const l = plan.items[0]!.lines.find((x) => x.id === lineId)!;
  const f = creativeFacts(l, p.extras as OsExtras, p.register as RegisterRow[] | null).facts;
  return { submitted: f.submitted, approved: f.approved };
};

beforeEach(() => { loadRegister.mockReset(); loadOsExtras.mockReset(); status = "active"; });

describe("the Tracker reads the register for untagged content tasks, once, only when drawn", () => {
  const untagged = [line("x1", "content", "Final export"), line("x2", "hardware", "Screen")];
  beforeEach(() => { planNow = planOf(untagged); loadOsExtras.mockResolvedValue({ state: "ok", extras: extrasOf() }); });

  it("an untagged released task with an awaiting output shows Submitted yes and Approved no, matched by task id (the output title differs)", async () => {
    loadRegister.mockResolvedValue({ state: "ok", data: { tz: null, rows: [row("task-x1", [ver({ status: "awaiting", version_no: 1 })])] } });
    const p = await render();
    expect(loadRegister).toHaveBeenCalledTimes(1);
    const { submitted, approved } = submittedApproved(p);
    expect(submitted).toMatchObject({ state: "yes", text: "Version 1 awaiting review" });
    expect(approved).toMatchObject({ state: "none", text: "Version 1 not approved" });
  });
  it("the same on a completed project, which stays read only", async () => {
    status = "completed";
    loadRegister.mockResolvedValue({ state: "ok", data: { tz: null, rows: [row("task-x1", [ver({ status: "awaiting" })])] } });
    const p = await render();
    expect(p.readOnly).toBe(true);
    expect(loadRegister).toHaveBeenCalledTimes(1);
    expect(submittedApproved(p).submitted.state).toBe("yes");
  });
  it("approved is shown as approved, from the register and not from the task being done", async () => {
    loadRegister.mockResolvedValue({ state: "ok", data: { tz: null, rows: [row("task-x1", [ver({ status: "approved", approved_at: "2027-02-03T00:00:00Z", approved_by_name: "Fictional Lee" })])] } });
    const { submitted, approved } = submittedApproved(await render());
    expect(approved).toMatchObject({ state: "yes", text: "Version 1 approved" });
    expect(submitted.state).toBe("none");
  });
  it("a successful read with no output for the task says No output expected, never approved", async () => {
    loadRegister.mockResolvedValue({ state: "ok", data: { tz: null, rows: [] } });
    const { submitted, approved } = submittedApproved(await render());
    expect(submitted).toMatchObject({ state: "none", text: "No output expected" });
    expect(approved).toMatchObject({ state: "none", text: "No output expected" });
  });
  it.each(["denied", "error", "not_installed"])("a %s read stays Unknown (the distinction between unreadable and empty is kept)", async (state) => {
    loadRegister.mockResolvedValue({ state });
    const p = await render();
    expect(p.register).toBeNull();
    const { submitted, approved } = submittedApproved(p);
    expect(submitted).toMatchObject({ state: "unknown", text: "Outputs could not be read" });
    expect(approved.state).toBe("unknown");
  });
  it("a tagged requirement still reads the register once (existing behaviour)", async () => {
    planNow = planOf([line("x1", "apps", "Kiosk app")]);
    loadOsExtras.mockResolvedValue({ state: "ok", extras: extrasOf({ line_ext: [{ line_id: "x1", language: "ar", verified_at: null, verified_by_name: null, verified_note: null }] }) });
    loadRegister.mockResolvedValue({ state: "ok", data: { tz: null, rows: [row("task-x1", [ver({ status: "awaiting" })])] } });
    const p = await render();
    expect(loadRegister).toHaveBeenCalledTimes(1);
    expect(submittedApproved(p).submitted.state).toBe("yes");
  });
  it("is not read when nothing drawn needs it: no released content task, or a view that does not draw the tracks", async () => {
    planNow = planOf([line("x1", "content", "Draft clip", false), line("x2", "hardware", "Screen")]);
    await render(); expect(loadRegister).not.toHaveBeenCalled();
    planNow = planOf(untagged);
    for (const v of ["timeline", "sheet", "inputs"]) { await render(v); }
    expect(loadRegister).not.toHaveBeenCalled();
  });
  it("the Deliverables view reads it exactly once (its own slot) and does not hand it to the Tracker", async () => {
    loadRegister.mockResolvedValue({ state: "ok", data: { tz: null, rows: [] } });
    const p = await render("deliverables");
    expect(loadRegister).toHaveBeenCalledTimes(1);
    expect(p.register).toBeNull();
  });
  it("without the language data (extras unreadable) nothing is read for the tracks", async () => {
    loadOsExtras.mockResolvedValue({ state: "error" });
    await render(); expect(loadRegister).not.toHaveBeenCalled();
  });
});
