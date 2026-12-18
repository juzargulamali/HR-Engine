import { beforeEach, describe, expect, it, vi } from "vitest";

const session = vi.fn();
const from = vi.fn();
vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));
vi.mock("@/lib/auth/session", () => ({ getCurrentSession: () => session() }));
vi.mock("@/lib/supabase/server", () => ({ createClient: async () => ({ from, rpc: vi.fn() }) }));

import { listUncoveredDatesAfterClose } from "./recoveryWindows";

const EMP = "00000000-0000-4000-8000-0000000000d1";
const chain = (result: unknown) => {
  const c: Record<string, unknown> = {};
  for (const m of ["select", "eq", "is", "gte", "lte", "lt", "or"]) c[m] = () => c;
  c.maybeSingle = async () => result;
  c.single = async () => result;
  c.then = (res: (v: unknown) => unknown) => Promise.resolve(result).then(res);
  return c;
};

describe("listUncoveredDatesAfterClose", () => {
  beforeEach(() => { session.mockReset(); from.mockReset(); });

  it("refuses someone who is not HR Admin of the employee's company, and reads nothing else", async () => {
    session.mockResolvedValue({ grants: [] });
    from.mockImplementation(() => chain({ data: { country_code: "AE", company_id: "c1" }, error: null }));
    const r = await listUncoveredDatesAfterClose({ employeeId: EMP, finishLocalDate: "2026-12-14" });
    expect(r.error).toMatch(/Only HR Admin/);
    expect(r.dates).toEqual([]);
    expect(from).toHaveBeenCalledTimes(1);
  });

  it("says it could not load (never an empty list) when a read fails", async () => {
    session.mockResolvedValue({ grants: [{ role: "hr_admin", companyId: null, countryCode: null }] });
    from.mockImplementation((t: string) => chain(t === "employees" ? { data: { country_code: "AE", company_id: "c1" }, error: null } : { data: null, error: { message: "boom" } }));
    const r = await listUncoveredDatesAfterClose({ employeeId: EMP, finishLocalDate: "2026-12-14" });
    expect(r.error).toMatch(/Could not load/);
  });

  const run = async (segs: { segment_start: string; segment_end: string | null }[], records: { work_date: string; status: string; source: string }[]) => {
    session.mockResolvedValue({ grants: [{ role: "hr_admin", companyId: null, countryCode: null }] });
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-12-18T08:00:00Z")); // 12:00 Dubai on the 18th
    from.mockImplementation((t: string) => {
      if (t === "employees") return chain({ data: { country_code: "AE", company_id: "c1" }, error: null });
      if (t === "attendance_segments") return chain({ data: segs, error: null });
      if (t === "attendance_records") return chain({ data: records, error: null });
      if (t === "countries") return chain({ data: { week_start_day: 1, working_weekdays: [1, 2, 3, 4, 5, 6, 7] }, error: null });
      return chain({ data: [], error: null });
    });
    try { return await listUncoveredDatesAfterClose({ employeeId: EMP, finishLocalDate: "2026-12-15" }); } finally { vi.useRealTimers(); }
  };

  it("a clock closed exactly at 00:00 on the 15th (Dubai) covers none of the 15th: the 15th is offered", async () => {
    // 14th 09:00 Dubai -> 15th 00:00 Dubai (= 14th 20:00Z): exclusive end.
    const r = await run([{ segment_start: "2026-12-14T05:00:00Z", segment_end: "2026-12-14T20:00:00Z" }], []);
    expect(r.error).toBeNull();
    expect(r.dates).toEqual(["2026-12-15", "2026-12-16", "2026-12-17"]);
  });

  it("a session that ends at 02:00 on the 15th covers the 15th, so it is not offered", async () => {
    const r = await run([{ segment_start: "2026-12-14T05:00:00Z", segment_end: "2026-12-14T22:00:00Z" }], []);
    expect(r.dates).toEqual(["2026-12-16", "2026-12-17"]);
  });

  it("a stale self-clock row reset to not_recorded does not hide a genuine gap, but a manual record still does", async () => {
    const r = await run([], [{ work_date: "2026-12-15", status: "not_recorded", source: "self_clock" }, { work_date: "2026-12-16", status: "present", source: "hr_manual" }]);
    expect(r.dates).toEqual(["2026-12-15", "2026-12-17"]);
  });

  it("rejects bad input", async () => {
    expect((await listUncoveredDatesAfterClose({ employeeId: "x", finishLocalDate: "2026-12-14" })).error).toBe("Invalid input.");
  });
});
