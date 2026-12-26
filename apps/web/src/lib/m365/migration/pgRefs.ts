// DURABLE reference store for the migration CLI: the row 102 objects (file_private_refs and the SERVICE-ROLE functions file_private_ref_register / file_private_ref_current) over a plain Postgres connection.
// It is only ever given a DISPOSABLE local database by the CLI (see assertDisposableDatabase). The functions are the same ones the app calls, so idempotency by legacy_source, the one-current-reference rule and the
// library check are the database's, not this file's. It never deletes or edits a reference.
import type { Family, RefRow, RefStore } from "../private-store";

export interface SqlClient { query(sql: string, params?: unknown[]): Promise<{ rows: Record<string, unknown>[] }> }
/** A dedicated migration identity (never a person). Stored as created_by. */
export const MIGRATION_ACTOR = "00000000-0000-4000-8000-0000000000aa";

const toRef = (x: Record<string, unknown>): RefRow & { legacy_source: string | null } => ({ ...(x as unknown as RefRow), size_bytes: Number(x.size_bytes), legacy_source: (x.legacy_source as string | null) ?? null });

export class PgRefs implements RefStore {
  constructor(private readonly db: SqlClient) {}
  async register(a: Parameters<RefStore["register"]>[0]) {
    const r = await this.db.query(
      "select file_private_ref_register($1::uuid, $2::uuid, $3, $4::uuid, $5, $6, $7, $8, $9, $10, $11, $12, $13::bigint, $14, $15, $16, $17, $18, $19::boolean, $20) as id",
      [a.actor, a.company, a.family, a.record, a.slot, a.purpose, a.lib.tenantRef, a.lib.siteRef, a.lib.driveId, a.lib.rootItemId, a.itemId, a.versionId, a.size, a.sha256, a.mime, a.opaque, a.submission, a.legacySource ?? null, a.replace, a.destination ?? null]);
    return String(r.rows[0]!.id);
  }
  async current(family: Family, record: string, slot: string) {
    const r = await this.db.query("select * from file_private_ref_current($1, $2::uuid, $3)", [family, record, slot]);
    return r.rows[0] ? toRef(r.rows[0]) : null;
  }
  /** The migration never removes a reference. */
  async remove() { return false; }
  /** The durable source-to-record mapping: which record a confirmed migration of this OLD `bucket/path` belongs to, whatever the old path looks like. */
  async bySource(legacyKey: string) {
    const r = await this.db.query("select * from file_private_refs where legacy_source = $1 and state = 'confirmed'", [legacyKey]);
    return r.rows[0] ? toRef(r.rows[0]) : null;
  }
  async count() { return Number((await this.db.query("select count(*)::int as n from file_private_refs")).rows[0]!.n); }
}

/** The CLI will only connect to a DISPOSABLE local database: loopback host and a database name that says so. Anything else is refused before a connection is made. The text never echoes the address. */
export function assertDisposableDatabase(url: string): void {
  let u: URL; try { u = new URL(url); } catch { throw new Error("The database address is not valid."); }
  const loop = ["127.0.0.1", "localhost", "[::1]", "::1"].includes(u.hostname);
  const db = decodeURIComponent(u.pathname.replace(/^\//, ""));
  if (!/^postgres(ql)?:$/.test(u.protocol) || !loop || !/^(hr_rls_test_|disposable_|hr_mig_)[a-z0-9_]*$/.test(db)) throw new Error("Refused: only a disposable local database (loopback address, name starting hr_rls_test_, hr_mig_ or disposable_) may be used.");
}

/** The service-role functions of row 102 as `rpc(name, args)` over a plain Postgres connection (named arguments), so the migration resolves the approved library with the SAME code as the app. Disposable local database only. */
export function pgRpc(db: SqlClient): { rpc: (fn: string, args?: Record<string, unknown>) => Promise<{ data: unknown; error: { message: string } | null }> } {
  return {
    async rpc(fn, args = {}) {
      if (!/^[a-z_0-9]+$/.test(fn)) return { data: null, error: { message: "bad function name" } };
      const keys = Object.keys(args).filter((k) => /^[a-z_0-9]+$/.test(k));
      try {
        const r = await db.query(`select * from ${fn}(${keys.map((k, i) => `${k} => $${i + 1}`).join(", ")})`, keys.map((k) => args[k]));
        const rows = r.rows.map((x) => ("size_bytes" in x ? { ...x, size_bytes: Number(x.size_bytes) } : x));          // PostgREST answers a bigint as a JSON number; pg answers a string
        const cols = rows.length === 1 ? Object.keys(rows[0]!) : [];
        return { data: cols.length === 1 && cols[0] === fn ? rows[0]![fn] : rows, error: null };
      } catch (e) { return { data: null, error: { message: String((e as Error).message) } }; }
    },
  };
}
