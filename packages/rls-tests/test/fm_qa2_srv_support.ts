import { Pool } from "pg";
import type { Row } from "../src/fmFixtures";

// The supabase-js shaped adapter used by the app-code integration tests: rpc and the few table reads the app makes become SQL on the throwaway database. Person calls run as `authenticated` with that person's
// identity, server calls as `service_role`. Shared by fm_integration and fm_qa2_server (moved here unchanged).
type Q = (sql: string, params?: unknown[]) => Promise<{ rows: Row[] }>;
export const rpcLog: string[] = [];
export function makeClient(pool: Pool, role: string, user: string | null) {
  const run = async <R>(fn: (q: Q) => Promise<R>): Promise<R> => {
    const c = await pool.connect();
    try {
      await c.query("begin");
      await c.query(`set local role ${role}`);
      if (user) await c.query("select set_config('request.jwt.claims', $1, true)", [JSON.stringify({ sub: user, role })]);
      const r = await fn(c.query.bind(c) as unknown as Q);
      await c.query("commit");
      return r;
    } catch (e) { await c.query("rollback").catch(() => undefined); throw e; } finally { c.release(); }
  };
  const retType = new Map<string, string>();
  const err = (e: unknown) => ({ code: (e as { code?: string }).code, message: (e as Error).message });
  return {
    auth: { getUser: async () => ({ data: { user: user ? { id: user } : null }, error: null }) },
    async rpc(fn: string, args: Record<string, unknown> = {}) {
      rpcLog.push(`${role}:${fn}`);
      try {
        const data = await run(async (q) => {
          if (!retType.has(fn)) retType.set(fn, ((await q(`select p.prorettype::regtype::text t from pg_proc p where p.pronamespace = 'public'::regnamespace and p.proname = $1 limit 1`, [fn])).rows[0] as { t?: string } | undefined)?.t ?? "unknown");
          const keys = Object.keys(args);
          const params = keys.map((k) => { const v = args[k]; return v !== null && typeof v === "object" && !(k === "p_files" && Array.isArray(v)) ? JSON.stringify(v) : v; });
          const call = `public.${fn}(${keys.map((k, i) => `${k} => $${i + 1}`).join(", ")})`;
          if (retType.get(fn) === "void") { await q(`select ${call}`, params); return null; }
          return (await q(`select to_jsonb(${call}) as v`, params)).rows[0]?.v ?? null;
        });
        return { data, error: null };
      } catch (e) { return { data: null, error: err(e) }; }
    },
    from(table: string) {
      const where: string[] = []; const params: unknown[] = []; let cols = "*"; let lim = ""; let ord = "";
      const b: Record<string, unknown> = {
        select: (c: string) => { cols = c; return b; },
        eq: (c: string, v: unknown) => { params.push(v); where.push(`${c} = $${params.length}`); return b; },
        is: (c: string, v: null) => { where.push(`${c} is ${v === null ? "null" : "not distinct from null"}`); return b; },
        not: (c: string, op: string, v: null) => { where.push(`${c} is not ${op === "is" && v === null ? "null" : "null"}`); return b; },
        order: (c: string) => { ord = ` order by ${c}`; return b; },
        limit: (n: number) => { lim = ` limit ${n}`; return b; },
        maybeSingle: () => exec(true),
        then: (res: (v: unknown) => unknown, rej?: (e: unknown) => unknown) => exec(false).then(res, rej),
      };
      const exec = async (single: boolean) => {
        try {
          const rows = await run(async (q) => (await q(`select to_jsonb(t) as j from (select ${cols} from public.${table}${where.length ? ` where ${where.join(" and ")}` : ""}${ord}${lim}) t`, params)).rows.map((r) => r.j));
          return single ? { data: rows[0] ?? null, error: null } : { data: rows, error: null };
        } catch (e) { return { data: null, error: err(e) }; }
      };
      return b;
    },
  };
}

