import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));
vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));
vi.mock("next/navigation", () => ({ redirect: (to: string) => { throw new Error(`redirect:${to}`); } }));
const rpc = vi.fn();
vi.mock("@/lib/supabase/server", () => ({ createClient: async () => ({ rpc }) }));
import { savePlanLine } from "./projectsDeliveryPlan";

const P = "11111111-1111-4111-8111-111111111111", I = "22222222-2222-4222-8222-222222222222", L = "33333333-3333-4333-8333-333333333333";
const NEW = "44444444-4444-4444-8444-444444444444", OTHER = "55555555-5555-4555-8555-555555555555";
const fd = (o: Record<string, string>) => { const f = new FormData(); for (const [k, v] of Object.entries(o)) f.append(k, v); return f; };
const shown = { projectId: P, itemId: I, lineId: L, expectedVersion: "3", description: "Storyboard", notes: "n", reason: "", initialAssigneeId: NEW, initialNeededBy: "2027-03-24", initialStartDate: "2027-03-15" };
const sentFields = () => rpc.mock.calls[0]![1].p_fields as Record<string, unknown>;
beforeEach(() => rpc.mockReset().mockResolvedValue({ data: { id: L }, error: null }));

describe("savePlanLine on a released line whose task was reassigned and moved", () => {
  it("a notes-only save sends no owner or date, so no proposal can revert the task", async () => {
    await savePlanLine({ error: null }, fd({ ...shown, notes: "changed", assigneeId: NEW, neededBy: "2027-03-24", startDate: "2027-03-15" }));
    const f = sentFields();
    expect(f.notes).toBe("changed");
    expect(f).not.toHaveProperty("assignee_id");
    expect(f).not.toHaveProperty("needed_by");
    expect(f).not.toHaveProperty("start_date");
  });
  it("a deliberate owner change is still sent (and so still becomes a proposal); untouched dates are not", async () => {
    await savePlanLine({ error: null }, fd({ ...shown, assigneeId: OTHER, neededBy: "2027-03-24", startDate: "2027-03-15" }));
    const f = sentFields();
    expect(f.assignee_id).toBe(OTHER);
    expect(f).not.toHaveProperty("needed_by");
  });
  it("a deliberate date change is sent", async () => {
    await savePlanLine({ error: null }, fd({ ...shown, assigneeId: NEW, neededBy: "2027-04-01", startDate: "2027-03-15" }));
    expect(sentFields().needed_by).toBe("2027-04-01");
  });
  it("a form with no 'what was shown' marker (unreleased line, line without a task) sends every field as before", async () => {
    await savePlanLine({ error: null }, fd({ projectId: P, itemId: I, lineId: L, expectedVersion: "3", description: "x", assigneeId: OTHER, neededBy: "2027-03-10", startDate: "" }));
    const f = sentFields();
    expect(f).toMatchObject({ assignee_id: OTHER, needed_by: "2027-03-10", start_date: null });
  });
});

describe("savePlanLine: choosing the stale plan value back", () => {
  it("is refused with an explanation instead of silently doing nothing", async () => {
    const r = await savePlanLine({ error: null }, fd({ ...shown, assigneeId: OTHER, neededBy: "2027-03-24", startDate: "2027-03-15", planAssigneeId: OTHER, planNeededBy: "2027-03-10", planStartDate: "2027-03-01" }));
    expect(r.error).toContain("plan's old value");
    expect(rpc).not.toHaveBeenCalled();
  });
});
