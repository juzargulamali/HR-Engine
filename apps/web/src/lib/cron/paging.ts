import "server-only";

export const DEFAULT_PAGE_SIZE = 1000;

type PageResult<T> = { data: T[] | null; error: { message: string } | null; count: number | null };

/**
 * Reads EVERY row of a query, page by page, and fails closed if it cannot
 * prove it got them all. A single supabase-js read is silently truncated by
 * the server's row cap (PostgREST db-max-rows; hosted default unverified), and
 * the cron must never compute against a partial ledger (the missing grant
 * would be re-granted). `fetchPage` must apply a STABLE order and the given
 * inclusive range, and request `count: "exact"`. Advances by the rows actually
 * returned, so a server cap lower than `pageSize` is handled; stops only when
 * the collected rows equal the exact count; an empty page before that, a
 * missing count, or an error is a failure ("could not load"), never a short list.
 */
export async function fetchAllRows<T>(
  label: string,
  fetchPage: (from: number, to: number) => PromiseLike<PageResult<T>>,
  pageSize: number = DEFAULT_PAGE_SIZE,
): Promise<{ data: T[]; error: null } | { data: null; error: string }> {
  const all: T[] = [];
  let total: number | null = null;
  for (;;) {
    const { data, error, count } = await fetchPage(all.length, all.length + pageSize - 1);
    if (error) return { data: null, error: `Could not load ${label}: ${error.message}` };
    if (data === null || data === undefined) return { data: null, error: `Could not load ${label}: the read returned no data` };
    if (typeof count !== "number") return { data: null, error: `Could not load ${label}: the row count was not returned, so completeness can't be confirmed` };
    total = count;
    all.push(...data);
    if (all.length >= total) {
      return all.length === total ? { data: all, error: null } : { data: null, error: `Could not load ${label}: read ${all.length} rows but expected ${total}` };
    }
    if (data.length === 0) return { data: null, error: `Could not load ${label}: read ${all.length} of ${total} rows (the read stopped early)` };
  }
}
