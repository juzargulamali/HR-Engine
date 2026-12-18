import { describe, expect, it, vi } from "vitest";
vi.mock("server-only", () => ({}));
import { fetchAllRows } from "./paging";

/** Simulates a server with a row cap (like PostgREST db-max-rows) over `rows`. */
function cappedSource(rows: number[], cap: number) {
  const calls: Array<[number, number]> = [];
  const fetchPage = async (from: number, to: number) => {
    calls.push([from, to]);
    return { data: rows.slice(from, Math.min(to + 1, from + cap)), error: null, count: rows.length };
  };
  return { fetchPage, calls };
}

describe("fetchAllRows", () => {
  it("reads every row across pages with a small page size", async () => {
    const rows = Array.from({ length: 7 }, (_, i) => i);
    const { fetchPage, calls } = cappedSource(rows, 1000);
    const result = await fetchAllRows("rows", fetchPage, 3);
    expect(result).toEqual({ data: rows, error: null });
    expect(calls).toEqual([[0, 2], [3, 5], [6, 8]]);
  });

  it("copes with a server row cap lower than the page size (advances by rows actually returned)", async () => {
    const rows = Array.from({ length: 11 }, (_, i) => i);
    const { fetchPage } = cappedSource(rows, 4);
    expect(await fetchAllRows("rows", fetchPage, 1000)).toEqual({ data: rows, error: null });
  });

  it("fails closed when the source stops early", async () => {
    const result = await fetchAllRows("history", async (from) => ({ data: from === 0 ? [1, 2] : [], error: null, count: 5 }), 2);
    expect(result.data).toBeNull();
    expect(result.error).toContain("Could not load history");
  });

  it("fails closed on an error, a null page or a missing count", async () => {
    expect((await fetchAllRows("a", async () => ({ data: null, error: { message: "boom" }, count: null }))).error).toContain("boom");
    expect((await fetchAllRows("a", async () => ({ data: null, error: null, count: 0 }))).error).toContain("Could not load a");
    expect((await fetchAllRows("a", async () => ({ data: [], error: null, count: null }))).error).toContain("Could not load a");
  });
});
