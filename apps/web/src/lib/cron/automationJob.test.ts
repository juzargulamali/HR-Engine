import { describe, expect, it, vi } from "vitest";
vi.mock("server-only", () => ({}));
import { companyCounts, parseBatchResult, postRows, POST_BATCH_SIZE, readJobSwitch, sanitizeReason, tallyOutcomes } from "./automationJob";

// Pure helpers plus a MOCK rpc client (no database).
describe("automationJob helpers", () => {
  it("sends at most 200 rows per posting call (the database function refuses more) and keeps order across chunks", async () => {
    expect(POST_BATCH_SIZE).toBe(200);
    const rows = Array.from({ length: 450 }, (_, i) => ({ n: i }));
    const sizes: number[] = [];
    const rpc = vi.fn(async (_fn: string, args?: Record<string, unknown>) => {
      const r = args!.p_rows as unknown[];
      sizes.push(r.length);
      return { data: { rows: r.map(() => ({ outcome: "posted" })) }, error: null };
    });
    const { posted, failures } = await postRows({ rpc }, "leave_accrual_post_batch", "run", rows, (r) => ({ n: r.n }));
    expect(sizes).toEqual([200, 200, 50]);
    expect(failures).toEqual([]);
    expect(posted.map((p) => p.row.n)).toEqual(rows.map((r) => r.n));
  });
  it("a failed chunk is a failure and the other chunks still post (idempotent rows)", async () => {
    let call = 0;
    const rpc = async (_fn: string, args?: Record<string, unknown>) => (++call === 1 ? { data: null, error: { message: "deadlock" } } : { data: (args!.p_rows as unknown[]).map(() => ({ outcome: "duplicate" })), error: null });
    const { posted, failures } = await postRows({ rpc }, "comp_expiry_post_batch", "run", Array.from({ length: 201 }, (_, i) => i), (n) => ({ n }));
    expect(failures).toEqual(["deadlock"]);
    expect(posted).toHaveLength(1);
  });
  it("parses the database answer ({rows:[...]}, {results:[...]} or an array) and rejects a length or outcome mismatch", () => {
    expect(parseBatchResult({ rows: [{ outcome: "stale", reason: "x" }] }, 1)).toEqual({ ok: true, results: [{ outcome: "stale", reason: "x", reasonCode: null }] });
    expect(parseBatchResult({ rows: [{ outcome: "refused", reason: "Held", reason_code: "confirmation_pending" }] }, 1)).toEqual({ ok: true, results: [{ outcome: "refused", reason: "Held", reasonCode: "confirmation_pending" }] });
    expect(parseBatchResult([{ outcome: "posted" }], 1).ok).toBe(true);
    expect(parseBatchResult({ rows: [] }, 1).ok).toBe(false);
    expect(parseBatchResult({ rows: [{ outcome: "maybe" }] }, 1).ok).toBe(false);
    expect(parseBatchResult(null, 0).ok).toBe(false);
  });
  it("reads the switch strictly: true, false, anything else is unreadable", async () => {
    const mk = (data: unknown, error: { message: string } | null = null) => ({ rpc: async () => ({ data, error }) });
    expect(await readJobSwitch(mk(true), "leave_accrual")).toEqual({ state: "enabled" });
    expect(await readJobSwitch(mk(false), "leave_accrual")).toEqual({ state: "disabled" });
    expect((await readJobSwitch(mk(null), "leave_accrual")).state).toBe("unreadable");
    expect((await readJobSwitch(mk("true"), "leave_accrual")).state).toBe("unreadable");
    expect((await readJobSwitch(mk(true, { message: "x" }), "leave_accrual")).state).toBe("unreadable");
    expect((await readJobSwitch({ rpc: async () => { throw new Error("net"); } }, "comp_day_expiry")).state).toBe("unreadable");
  });
  it("counts are numbers per company only; reasons lose ids and tokens", () => {
    const c = companyCounts([{ row: { c: "A" }, outcome: "posted", reason: null, reasonCode: null }, { row: { c: "A" }, outcome: "stale", reason: null, reasonCode: null }], (r) => r.c, { held: [{ companyId: "B" }] });
    expect(c).toEqual({ by_company: { A: { posted: 1, stale: 1 }, B: { held: 1 } }, total: { posted: 1, stale: 1, held: 1 } });
    // a refusal only because nobody confirmed that kind is a HOLD: tallied as held, never a failure and never "refused"
    const failures: string[] = [];
    const rows = [
      { row: { c: "A" }, outcome: "refused" as const, reason: "Held", reasonCode: "confirmation_pending" },
      { row: { c: "A" }, outcome: "refused" as const, reason: "Other", reasonCode: null },
    ];
    expect(tallyOutcomes(rows, failures)).toEqual({ posted: 0, duplicate: 0, stale: 0, refused: 1, held: 1 });
    expect(failures).toEqual(["A posting was refused: Other"]);
    expect(companyCounts(rows, (r) => r.c).by_company).toEqual({ A: { held: 1, refused: 1 } });
    expect(sanitizeReason("employee 11111111-1111-1111-1111-111111111111 failed with Bearer abc.def")).toBe("employee [id] failed with [removed]");
    expect(sanitizeReason(null)).toBeNull();
  });
});
