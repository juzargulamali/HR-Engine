/**
 * TEST HELPER (a MOCK, not a database): a table-keyed stand-in for the supabase-js admin client used by the cron route tests.
 * It serves canned rows (paged, with an exact count, like the real paged reads) and records every write and rpc so a test can prove "nothing was written".
 * It does not run any SQL: the real-PostgreSQL planner/posting tests live in the rls-tests package and exercise the actual functions.
 */
export type Filters = { eq: Array<[string, unknown]>; in: Array<[string, unknown[]]>; gte: Array<[string, unknown]>; lte: Array<[string, unknown]>; or: string[]; select: string; table: string };
type Resolver = unknown[] | ((f: Filters) => unknown[] | { error: string });
export interface StubCalls {
  upserts: Array<{ table: string; rows: unknown[] }>;
  inserts: Array<{ table: string; rows: unknown[] }>;
  rpcs: Array<{ fn: string; args: Record<string, unknown> }>;
  reads: string[];
}
export type RpcHandler = (args: Record<string, unknown>) => { data: unknown; error: { message: string } | null };

export function stubAdmin(config: { tables?: Record<string, Resolver>; rpc?: Record<string, RpcHandler>; cap?: number }) {
  const calls: StubCalls = { upserts: [], inserts: [], rpcs: [], reads: [] };
  const client = {
    from(table: string) {
      const filters: Filters = { eq: [], in: [], gte: [], lte: [], or: [], select: "", table };
      let range: [number, number] | null = null;
      let wantsCount = false;
      let write: "upsert" | "insert" | null = null;
      let writeRows: unknown[] = [];
      const b: Record<string, unknown> = {
        select: (cols?: string, opts?: { count?: string }) => {
          filters.select = cols ?? "";
          wantsCount = opts?.count === "exact";
          return b;
        },
        order: () => b,
        range: (from: number, to: number) => {
          range = [from, to];
          return b;
        },
        eq: (c: string, v: unknown) => (filters.eq.push([c, v]), b),
        in: (c: string, v: unknown[]) => (filters.in.push([c, v]), b),
        is: () => b,
        gte: (c: string, v: unknown) => (filters.gte.push([c, v]), b),
        lte: (c: string, v: unknown) => (filters.lte.push([c, v]), b),
        or: (expr: string) => (filters.or.push(expr), b),
        upsert: (rows: unknown[]) => ((write = "upsert"), (writeRows = rows), b),
        insert: (rows: unknown[]) => ((write = "insert"), (writeRows = rows), b),
        then(resolve: (v: unknown) => unknown, reject?: (e: unknown) => unknown) {
          if (write) {
            (write === "upsert" ? calls.upserts : calls.inserts).push({ table, rows: writeRows });
            return Promise.resolve({ error: null, count: writeRows.length }).then(resolve, reject);
          }
          calls.reads.push(table);
          let r = config.tables?.[table];
          // Fixtures that predate the future-hire safeguard: unless a test sets the table, every employee has a current RECOVERY confirmation (Annual: nobody). A test about the safeguard sets it explicitly.
          if (r === undefined && table === "leave_balance_confirmations") {
            const emps = config.tables?.employees;
            const list = Array.isArray(emps) ? (emps as Array<{ id: string }>) : [];
            r = (f: Filters) => (f.eq.some(([c, v]) => c === "leave_kind" && v === "recovery") ? list.map((e) => ({ id: `rc-${e.id}`, employee_id: e.id })) : []);
          }
          if (r === undefined) throw new Error(`stubAdmin: unexpected read of "${table}"`);
          const res = typeof r === "function" ? r(filters) : r;
          if (!Array.isArray(res)) return Promise.resolve({ data: null, error: { message: res.error }, count: null }).then(resolve, reject);
          const [from, to] = range ?? [0, res.length];
          const cap = config.cap ?? Infinity;
          const page = res.slice(from, Math.min(to + 1, from + cap));
          return Promise.resolve({ data: page, error: null, count: wantsCount ? res.length : null }).then(resolve, reject);
        },
      };
      return b;
    },
    rpc(fn: string, args: Record<string, unknown> = {}) {
      calls.rpcs.push({ fn, args });
      const h = config.rpc?.[fn];
      if (!h) throw new Error(`stubAdmin: unexpected rpc "${fn}"`);
      return Promise.resolve(h(args));
    },
  };
  return { client, calls };
}
