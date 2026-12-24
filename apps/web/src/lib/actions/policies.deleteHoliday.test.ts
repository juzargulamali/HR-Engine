import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));
vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));
vi.mock("next/navigation", () => ({ redirect: vi.fn() }));
vi.mock("@/lib/auth/session", () => ({ getCurrentSession: async () => null }));

/** Recording stand-in: the delete is logged and `answer` is what the database returns. Not a query engine. */
type Answer = { data?: unknown; error?: { message: string } | null };
const log: string[] = [];
let answer: Answer = { data: [], error: null };
function builder(table: string) {
  const parts: string[] = [];
  const b: Record<string, unknown> = {};
  b.delete = () => { parts.push("delete"); return b; };
  b.eq = (...a: unknown[]) => { parts.push(`eq:${a.join(":")}`); return b; };
  b.select = (...a: unknown[]) => { parts.push(`select:${a.join(":")}`); return b; };
  b.then = (res: (v: Answer) => unknown, rej?: (e: unknown) => unknown) => { log.push(`${table}.${parts.join(",")}`); return Promise.resolve(answer).then(res, rej); };
  return b;
}
vi.mock("@/lib/supabase/server", () => ({ createClient: async () => ({ from: builder }) }));

import { deleteHoliday } from "./policies";

const HOLIDAY = "22222222-2222-4222-8222-222222222222";

beforeEach(() => { log.length = 0; answer = { data: [], error: null }; });

describe("deleteHoliday reports the true outcome (LEAVE-17)", () => {
  it("says removed only when the database returned the removed row", async () => {
    answer = { data: [{ id: HOLIDAY }], error: null };
    expect(await deleteHoliday(HOLIDAY)).toEqual({ error: null });
    expect(log).toEqual([`public_holidays.delete,eq:id:${HOLIDAY},select:id`]);
  });

  it("nothing removed (not permitted, or already gone) is not a success", async () => {
    answer = { data: [], error: null };
    const r = await deleteHoliday(HOLIDAY);
    expect(r.error).toMatch(/nothing was removed/i);
    expect(r.error).not.toMatch(/policy|row-level|permission denied/i);
  });

  it("a database error says it could not be removed, without the database's own words", async () => {
    answer = { data: null, error: { message: 'new row violates row-level security policy for table "public_holidays"' } };
    const r = await deleteHoliday(HOLIDAY);
    expect(r.error).toMatch(/could not be removed/i);
    expect(r.error).not.toMatch(/row-level/i);
  });
});
