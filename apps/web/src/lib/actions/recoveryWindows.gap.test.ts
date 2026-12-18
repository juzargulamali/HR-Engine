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
  for (const m of ["select", "eq", "is", "gte", "lte", "lt"]) c[m] = () => c;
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

  it("rejects bad input", async () => {
    expect((await listUncoveredDatesAfterClose({ employeeId: "x", finishLocalDate: "2026-12-14" })).error).toBe("Invalid input.");
  });
});
