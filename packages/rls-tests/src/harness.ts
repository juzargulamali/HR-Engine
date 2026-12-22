import { existsSync, readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { Client, Pool, type QueryResult } from "pg";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(__dirname, "../../..");
const MIGRATIONS_DIR = path.join(REPO_ROOT, "supabase", "migrations");
const STUB_AUTH_SCHEMA = path.join(REPO_ROOT, "supabase", "tests", "stub-auth-schema.sql");
const STUB_STORAGE_SCHEMA = path.join(REPO_ROOT, "supabase", "tests", "stub-storage-schema.sql");
const GRANT_AUTHENTICATED_ACCESS = path.join(REPO_ROOT, "supabase", "tests", "grant-authenticated-access.sql");

/** Stage C of the employee private fields: withdraws column privileges the test stub grants back. */
const STAGE_C_FILE = "20270119000300_employee_private_columns_restrict.sql";
/** Gated stage files live OUTSIDE supabase/migrations so a plain migration run stops before them; the harness applies them on purpose. */
const GATED_DIR = path.join(REPO_ROOT, "supabase", "gated");
const GATE_ACK = "set privbd.confirm_stage_c = 'yes';\n";

const ADMIN_URL = process.env.RLS_TEST_ADMIN_URL ?? "postgres://postgres:postgres@127.0.0.1:5432/postgres";

/**
 * What a hosted Supabase project grants on every new object in the public schema (default privileges of the roles that create them): ALL on tables, functions and sequences to anon,
 * authenticated and service_role (plus PostgreSQL's own execute-to-PUBLIC on a new function). Set RLS_HOSTED_DEFAULTS=1 (or pass supabaseDefaults: "hosted") to build a database that
 * starts from those defaults BEFORE any migration runs, so a migration's own revokes are tested against what a hosted project has, not against the harness's later blanket grant.
 * Verified by reasoning from the Supabase documentation and project templates only, not against a live project (Unverified).
 */
const HOSTED_DEFAULTS_ENV = process.env.RLS_HOSTED_DEFAULTS === "1";
const HOSTED_DEFAULT_PRIVILEGES = `alter default privileges in schema public grant all on tables to anon, authenticated, service_role;
alter default privileges in schema public grant all on functions to anon, authenticated, service_role;
alter default privileges in schema public grant all on sequences to anon, authenticated, service_role;`;

function sanitizeDbName(name: string): string {
  return name.replace(/[^a-zA-Z0-9_]/g, "_");
}

/**
 * Everything a Phase-0-style RLS test suite needs: a throwaway database with
 * every migration applied exactly as it would be on a real Supabase project
 * (see supabase/tests/stub-auth-schema.sql for what's stubbed and why), plus
 * a way to run a query "as" a given auth.users row the way PostgREST does —
 * `SET LOCAL ROLE authenticated; SET LOCAL request.jwt.claims = '...'` inside
 * a transaction that always rolls back, so tests never leak state into each
 * other or need manual cleanup between assertions.
 */
export class RlsTestDatabase {
  private adminPool: Pool;
  private pool: Pool | null = null;
  readonly dbName: string;

  constructor() {
    this.dbName = sanitizeDbName(`hr_rls_test_${Date.now()}_${Math.floor(Math.random() * 1e6)}`);
    this.adminPool = new Pool({ connectionString: ADMIN_URL });
  }

  async setup(): Promise<void> {
    await this.adminPool.query(`CREATE DATABASE ${this.dbName}`);
    const dbUrl = new URL(ADMIN_URL);
    dbUrl.pathname = `/${this.dbName}`;
    this.pool = new Pool({ connectionString: dbUrl.toString() });

    await this.runSqlFile(STUB_AUTH_SCHEMA);
    await this.runSqlFile(STUB_STORAGE_SCHEMA);
    if (HOSTED_DEFAULTS_ENV) await this.requirePool().query(HOSTED_DEFAULT_PRIVILEGES);
    for (const file of this.migrationFiles()) {
      await this.runSqlFile(file);
    }
    await this.runSqlFile(GRANT_AUTHENTICATED_ACCESS);
    // The blanket test grant above would undo migrations that deliberately withdraw privileges. Re-apply the migration FILE itself (idempotent, explicit column list), not a copy of it.
    await this.runSqlFile(path.join(GATED_DIR, STAGE_C_FILE), GATE_ACK);
  }

  /**
   * Like setup(), but stops applying migrations strictly BEFORE
   * `cutoffFilename` (alphabetical, matching migrationFiles()'s own sort —
   * these are timestamp-prefixed, so that's also chronological). Deliberately
   * skips GRANT_AUTHENTICATED_ACCESS too, since that's meant to run after
   * every migration, not partway through. Pair with applyMigration() to test
   * a specific migration's effect on data that existed BEFORE it ran — e.g.
   * proving a backfill statement doesn't fire a trigger the same file
   * creates later, which setup()'s all-at-once application can't exercise
   * (a fresh database has no pre-existing rows for a backfill to touch).
   */
  async setupBefore(cutoffFilename: string, options: { supabaseDefaults?: boolean | "hosted" } = {}): Promise<void> {
    await this.adminPool.query(`CREATE DATABASE ${this.dbName}`);
    const dbUrl = new URL(ADMIN_URL);
    dbUrl.pathname = `/${this.dbName}`;
    this.pool = new Pool({ connectionString: dbUrl.toString() });

    await this.runSqlFile(STUB_AUTH_SCHEMA);
    await this.runSqlFile(STUB_STORAGE_SCHEMA);
    // A real Supabase project grants every API privilege on each new table at creation (default privileges). Set that BEFORE the migrations create tables, so a test of a
    // migration's own privilege changes runs against what a real project has, not against the harness's later blanket grant.
    if (options.supabaseDefaults === "hosted" || HOSTED_DEFAULTS_ENV) {
      await this.requirePool().query(HOSTED_DEFAULT_PRIVILEGES);
    } else if (options.supabaseDefaults) {
      await this.requirePool().query("alter default privileges in schema public grant select, insert, update, delete on tables to anon, authenticated; alter default privileges in schema public grant execute on functions to anon, authenticated;");
    }
    for (const file of this.migrationFiles()) {
      if (path.basename(file) >= cutoffFilename) break;
      await this.runSqlFile(file);
    }
  }

  /** Applies exactly one migration file by basename — see setupBefore(). */
  async applyMigration(filename: string): Promise<void> {
    if (existsSync(path.join(MIGRATIONS_DIR, filename))) await this.runSqlFile(path.join(MIGRATIONS_DIR, filename));
    else await this.runSqlFile(path.join(GATED_DIR, filename), GATE_ACK);
  }

  /** Applies a gated stage file WITHOUT the acknowledgement, to prove it refuses. */
  async applyGatedWithoutAck(filename: string): Promise<void> {
    const client = await this.requirePool().connect();
    try {
      await client.query("reset privbd.confirm_stage_c");
      await client.query(readFileSync(path.join(GATED_DIR, filename), "utf8"));
    } finally {
      await client.query("rollback").catch(() => undefined);
      client.release();
    }
  }

  async teardown(): Promise<void> {
    await this.pool?.end();
    await this.adminPool.query(`DROP DATABASE IF EXISTS ${this.dbName}`);
    await this.adminPool.end();
  }

  private migrationFiles(): string[] {
    return readdirSync(MIGRATIONS_DIR)
      .filter((f) => f.endsWith(".sql"))
      .sort()
      .map((f) => path.join(MIGRATIONS_DIR, f));
  }

  private async runSqlFile(filePath: string, prefix = ""): Promise<void> {
    const sql = prefix + readFileSync(filePath, "utf8");
    await this.requirePool().query(sql);
  }

  private requirePool(): Pool {
    if (!this.pool) throw new Error("RlsTestDatabase.setup() must be called before use");
    return this.pool;
  }

  /**
   * Run arbitrary setup/seed SQL as the unrestricted admin connection.
   * Returns the query result so a test can also use this for a read-only
   * assertion (e.g. checking committed state after a asUserCommit race) —
   * existing callers that only await it for its side effect are unaffected.
   */
  async seed(sql: string): Promise<QueryResult> {
    return this.requirePool().query(sql);
  }

  /**
   * Run `fn` as if it were a PostgREST request from the given auth.users id
   * (or `null` for the anonymous role). Always rolls back — a test asserting
   * a write should happen still can't leave rows behind, keeping every test
   * independent of run order.
   */
  async asUser<T>(userId: string | null, fn: (query: Client["query"]) => Promise<T>): Promise<T> {
    const client = await this.requirePool().connect();
    try {
      await client.query("BEGIN");
      if (userId) {
        await client.query("SET LOCAL ROLE authenticated");
        // SET doesn't accept bind parameters — set_config() does, and is
        // exactly how PostgREST/Supabase set this under the hood (the
        // third argument makes it transaction-local, like SET LOCAL).
        await client.query("SELECT set_config('request.jwt.claims', $1, true)", [
          JSON.stringify({ sub: userId, role: "authenticated" }),
        ]);
      } else {
        await client.query("SET LOCAL ROLE anon");
      }
      const result = await fn(client.query.bind(client));
      return result;
    } finally {
      await client.query("ROLLBACK");
      client.release();
    }
  }

  /**
   * Like asUser, but COMMITs on success instead of always rolling back.
   * Needed only for testing genuine cross-transaction races: asUser's
   * automatic rollback means a "successful" call's writes never actually
   * become visible to a second, concurrently-running call, so it can't
   * exercise a case where the second call's own logic must see the first
   * call's committed result. Leaves real rows behind on success — use only
   * against rows the test doesn't otherwise depend on afterward.
   */
  async asUserCommit<T>(userId: string | null, fn: (query: Client["query"]) => Promise<T>): Promise<T> {
    const client = await this.requirePool().connect();
    try {
      await client.query("BEGIN");
      if (userId) {
        await client.query("SET LOCAL ROLE authenticated");
        await client.query("SELECT set_config('request.jwt.claims', $1, true)", [
          JSON.stringify({ sub: userId, role: "authenticated" }),
        ]);
      } else {
        await client.query("SET LOCAL ROLE anon");
      }
      const result = await fn(client.query.bind(client));
      await client.query("COMMIT");
      return result;
    } catch (err) {
      await client.query("ROLLBACK");
      throw err;
    } finally {
      client.release();
    }
  }
}
