import { describe, expect, it } from "vitest";
import { loadMyPendingApprovalCount, loadMyPendingApprovalItems, loadMyPendingApprovals, loadMyStaleApprovalIds, withoutStale } from "./pending";

// Session C1 (F-01): a step whose claim or timesheet was withdrawn, decided or removed is not "waiting on me". The queue, My Day and the
// pending count leave it out; if the list of such steps cannot be read, nothing is shown as fact.
type Answer = { data?: unknown; error?: { message: string } | null; count?: number | null };
function client(opts: { stale: Answer; approvals: (excluded: string[]) => Answer }) {
  const seen: string[] = [];
  const from = () => {
    let excluded: string[] = [];
    const b: Record<string, unknown> = {};
    for (const m of ["select", "eq", "in", "order", "limit", "is"]) b[m] = () => b;
    b.not = (column: string, operator: string, value: string) => { seen.push(`${column} ${operator} ${value}`); excluded = value.replace(/[()]/g, "").split(","); return b; };
    b.then = (res: (v: Answer) => unknown) => Promise.resolve(opts.approvals(excluded)).then(res);
    return b;
  };
  const rpc = async (fn: string) => (fn === "my_stale_approval_ids" ? opts.stale : { data: [], error: null });
  return { db: { from, rpc } as never, seen };
}
const STEPS = [
  { id: "live", entity_type: "reimbursement_claim", entity_id: "c1", created_at: "2026-12-01T08:00:00Z" },
  { id: "withdrawn", entity_type: "reimbursement_claim", entity_id: "c2", created_at: "2026-11-01T08:00:00Z" },
];
const answering = (excluded: string[]): Answer => { const rows = STEPS.filter((s) => !excluded.includes(s.id)); return { data: rows, error: null, count: rows.length }; };

describe("stale approval steps are left out of every count and list", () => {
  it("the pending count and its oldest date ignore a step whose request was withdrawn", async () => {
    const { db, seen } = client({ stale: { data: ["withdrawn"], error: null }, approvals: answering });
    expect(await loadMyPendingApprovals(db, { userId: "u1" })).toEqual({ count: 1, oldest: "2026-12-01T08:00:00Z" });
    expect(await loadMyPendingApprovalCount(db, { userId: "u1" })).toBe(1);
    expect(seen).toEqual(["id in (withdrawn)", "id in (withdrawn)"]);
  });
  it("the My Day list does not name it", async () => {
    const { db } = client({ stale: { data: ["withdrawn"], error: null }, approvals: answering });
    expect((await loadMyPendingApprovalItems(db, { userId: "u1" })).map((i) => i.approvalId)).toEqual(["live"]);
  });
  it("with nothing stale the query is not filtered and everything waiting is counted", async () => {
    const { db, seen } = client({ stale: { data: [], error: null }, approvals: answering });
    expect((await loadMyPendingApprovals(db, { userId: "u1" })).count).toBe(2);
    expect(seen).toEqual([]);
  });
  it("THROWS when the stale list cannot be read: never a count that might include a withdrawn request, never a false zero", async () => {
    const { db } = client({ stale: { data: null, error: { message: "down" } }, approvals: answering });
    await expect(loadMyStaleApprovalIds(db)).rejects.toBeTruthy();
    await expect(loadMyPendingApprovals(db, { userId: "u1" })).rejects.toBeTruthy();
    await expect(loadMyPendingApprovalItems(db, { userId: "u1" })).rejects.toBeTruthy();
  });
  it("only real ids are used from the answer", async () => {
    const { db } = client({ stale: { data: ["a", null, 7, "b"], error: null }, approvals: answering });
    expect(await loadMyStaleApprovalIds(db)).toEqual(["a", "b"]);
    type Q = { calls: string[]; not: (c: string, o: string, v: string) => Q };
    const query = (): Q => { const q: Q = { calls: [], not: (c, o, v) => { q.calls.push(`${c} ${o} ${v}`); return q; } }; return q; };
    expect(withoutStale(query(), ["a", "b"]).calls).toEqual(["id in (a,b)"]);
    expect(withoutStale(query(), []).calls).toEqual([]);
  });
});
