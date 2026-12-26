/**
 * Test double shared by the People & HR upload action tests: an in-memory copy of the few tables the actions touch (reads, inserts and updates behave like the real
 * thing for the filters used) and an in-memory private storage (what "the browser sent" is whatever a test puts into `world.objects`). Fictional data only.
 */
type Row = Record<string, unknown>;

export const world = {
  tables: {} as Record<string, Row[]>,
  inserted: [] as { table: string; row: Row }[],
  updated: [] as { table: string; patch: Row; id: unknown }[],
  /** `${bucket}/${path}` -> bytes already in private storage (as if the browser had sent them). */
  objects: new Map<string, Uint8Array>(),
  storageLog: [] as string[],
  grants: [] as { role: string; companyId: string | null; countryCode: string | null }[],
  userId: "me",
  /** The signed-in person's own employee record (session.employeeId). null = no employee link. */
  employeeId: null as string | null,
  /** Optional row-level-security stand-in: false hides the row from the signed-in person on read, update and delete. Default: everything visible. */
  rls: null as null | ((table: string, row: Row, op: "read" | "write") => boolean),
  insertError: null as { message: string; code?: string } | null,
  signFails: false,
  nextId: 0,
  /** The database switch of row 102: "legacy" (default), "microsoft_only", or "unreadable" (the read fails). */
  mode: "legacy" as "legacy" | "microsoft_only" | "unreadable",
  legacyReads: "allowed" as "allowed" | "blocked" | "unreadable",
  /** pay_session_active() for the signed-in person (false = deactivated). */
  active: true,
  /** Confirmed Microsoft file references (file_private_refs) the service-role functions would return. */
  refs: [] as Record<string, unknown>[],
  /** REAL business tables: when set, the tables named in `sqlTables` are read and written in a real (disposable) database instead of the in-memory copy, so constraints, primary keys and timing are the database's own. */
  sql: null as null | { query(text: string, params?: unknown[]): Promise<{ rows: Record<string, unknown>[] }> },
  sqlTables: [] as string[],
  /** Controlled timing for the real tables: `lookup` runs after every select of a row by its stored key; `beforeInsert` runs before each insert (n counts from 1); `idFor` chooses the id of an insert that names none (a stand-in for the database default). */
  sqlHooks: {} as { lookup?: (n: number) => Promise<void>; beforeInsert?: (table: string, n: number) => Promise<void>; idFor?: (table: string, n: number) => string | undefined },
};
let lookups = 0, inserts = 0;

export function resetWorld() {
  world.tables = {}; world.inserted = []; world.updated = []; world.objects = new Map(); world.storageLog = []; world.grants = []; world.userId = "me"; world.employeeId = null; world.rls = null;
  world.sql = null; world.sqlTables = []; world.sqlHooks = {}; lookups = 0; inserts = 0;
  world.insertError = null; world.signFails = false; world.nextId = 0; world.mode = "legacy"; world.legacyReads = "allowed"; world.active = true; world.refs = [];
}

export const session = () => ({ userId: world.userId, email: null, fullName: null, grants: world.grants, employeeId: world.employeeId });

/** A minimal query builder over a REAL table (eq, is, gte, select, limit, insert, remove) for the filters the HR actions use. */
function sqlFrom(table: string) {
  const conds: string[] = []; const params: unknown[] = []; let cols = "*"; let removing = false;
  const where = () => (conds.length ? ` where ${conds.join(" and ")}` : "");
  const run = async () => {
    try {
      if (removing) return { data: (await world.sql!.query(`delete from ${table}${where()} returning *`, params)).rows, error: null };
      const rows = (await world.sql!.query(`select ${cols} from ${table}${where()}`, params)).rows;
      if (conds.some((c) => c.startsWith("file_path") || c.startsWith("receipt_file_path")) && world.sqlHooks.lookup) await world.sqlHooks.lookup(++lookups);
      return { data: rows, error: null };
    } catch (e) { return { data: null, error: { message: (e as Error).message, code: (e as { code?: string }).code } }; }
  };
  const chain: Record<string, unknown> = {
    select: (c?: string) => { if (c) cols = c; return chain; },
    eq: (k: string, v: unknown) => { params.push(v); conds.push(`${k} = $${params.length}`); return chain; },
    is: (k: string, v: unknown) => { if (v === null) conds.push(`${k} is null`); else { params.push(v); conds.push(`${k} = $${params.length}`); } return chain; },
    gte: (k: string, v: unknown) => { params.push(v); conds.push(`${k} >= $${params.length}`); return chain; },
    order: () => chain, limit: () => chain,
    delete: () => { removing = true; return chain; },
    maybeSingle: async () => { const r = await run(); return { data: r.data?.[0] ?? null, error: r.error }; },
    single: async () => { const r = await run(); return { data: r.data?.[0] ?? null, error: r.error }; },
    then: (resolve: (v: unknown) => unknown) => run().then(resolve),
    insert: (row: Record<string, unknown>) => {
      const done = async () => {
        const n = ++inserts;
        if (world.sqlHooks.beforeInsert) await world.sqlHooks.beforeInsert(table, n);
        const chosen = row.id === undefined ? world.sqlHooks.idFor?.(table, n) : undefined;
        const withId = chosen ? { ...row, id: chosen } : row;
        const keys = Object.keys(withId);
        try {
          const r = await world.sql!.query(`insert into ${table} (${keys.join(", ")}) values (${keys.map((_, i) => `$${i + 1}`).join(", ")}) returning id`, keys.map((k) => withId[k]));
          return { data: r.rows[0] ?? null, error: null };
        } catch (e) { return { data: null, error: { message: (e as Error).message, code: (e as { code?: string }).code } }; }
      };
      return { select: () => ({ maybeSingle: done, single: done }), then: (resolve: (v: unknown) => unknown) => done().then((r) => resolve({ error: r.error })) };
    },
  };
  return chain;
}

export function from(table: string) {
  if (world.sql && world.sqlTables.includes(table)) return sqlFrom(table);
  const eq: [string, unknown][] = [];
  let gte: [string, string] | null = null;
  let patch: Row | null = null;
  let del = false;
  const matches = () => (world.tables[table] ?? []).filter((r) => eq.every(([k, v]) => (v === null ? r[k] == null : r[k] === v)) && (!gte || String(r[gte[0]]) >= gte[1]) && (!world.rls || world.rls(table, r, patch || del ? "write" : "read")));
  const runUpdate = () => {
    const hit = matches();
    for (const r of hit) { Object.assign(r, patch); world.updated.push({ table, patch: patch!, id: r.id }); }
    return hit;
  };
  const chain: Record<string, unknown> = {
    select: () => chain,
    eq: (k: string, v: unknown) => { eq.push([k, v]); return chain; },
    is: (k: string, v: unknown) => { eq.push([k, v]); return chain; },
    gte: (k: string, v: string) => { gte = [k, v]; return chain; },
    order: () => chain,
    limit: () => chain,
    maybeSingle: async () => ({ data: (patch ? runUpdate() : matches())[0] ?? null, error: null }),
    single: async () => ({ data: matches()[0] ?? null, error: null }),
    update: (p: Row) => { patch = p; return chain; },
    delete: () => { del = true; return chain; },
    then: (resolve: (v: unknown) => unknown) => {
      if (del) { const hit = matches(); world.tables[table] = (world.tables[table] ?? []).filter((r) => !hit.includes(r)); return resolve({ data: hit, error: null }); }
      return resolve({ data: patch ? runUpdate() : matches(), error: null });
    },
    insert: (row: Row) => {
      const done = () => {
        if (world.insertError) return { data: null, error: world.insertError };
        const id = typeof row.id === "string" ? row.id : `00000000-0000-4000-8000-${String(++world.nextId).padStart(12, "0")}`;
        // the primary key is atomic in the real database: a second row with the same id is refused (23505)
        if ((world.tables[table] ?? []).some((r) => r.id === id)) return { data: null, error: { message: `duplicate key value violates unique constraint "${table}_pkey"`, code: "23505" } };
        world.inserted.push({ table, row });
        (world.tables[table] ??= []).push({ created_at: new Date().toISOString(), ...row, id });
        return { data: { id }, error: null };
      };
      return { select: () => ({ maybeSingle: async () => done(), single: async () => done() }), then: (resolve: (v: unknown) => unknown) => resolve({ error: done().error }) };
    },
  };
  return chain;
}

export const serverClient = {
  from,
  rpc: async (fn: string) => (fn === "pay_session_active" ? { data: world.active, error: null } : { data: null, error: { message: `unexpected ${fn}` } }),
  auth: { getUser: async () => ({ data: { user: world.userId ? { id: world.userId } : null } }) },
};

export const adminClient = {
  rpc: async (fn: string, args?: Record<string, unknown>) => {
    if (fn === "file_storage_microsoft_only") return world.mode === "unreadable" ? { data: null, error: { message: "down" } } : { data: world.mode === "microsoft_only", error: null };
    if (fn === "file_private_ref_current") return { data: world.refs.filter((r) => r.family === args?.p_family && r.record_id === args?.p_record && r.state === "confirmed"), error: null };
    return { data: null, error: { message: `unexpected ${fn}` } };
  },
  storage: {
    from: (bucket: string) => ({
      exists: async (path: string) => ({ data: world.objects.has(`${bucket}/${path}`), error: null }),
      createSignedUploadUrl: async (path: string) => {
        world.storageLog.push(`sign:${bucket}/${path}`);
        return world.signFails ? { data: null, error: { message: "down" } } : { data: { token: `tok:${path}`, path, signedUrl: "https://example.test" }, error: null };
      },
      download: async (path: string) => {
        world.storageLog.push(`download:${bucket}/${path}`);
        const bytes = world.objects.get(`${bucket}/${path}`);
        return bytes ? { data: new Blob([bytes.slice().buffer as ArrayBuffer]), error: null } : { data: null, error: { message: "Object not found" } };
      },
      remove: async (paths: string[]) => {
        for (const p of paths) { world.storageLog.push(`remove:${bucket}/${p}`); world.objects.delete(`${bucket}/${p}`); }
        return { data: [], error: null };
      },
    }),
  },
};

export const bytesOf = (...parts: (number[] | string)[]) => Uint8Array.from(parts.flatMap((p) => (typeof p === "string" ? [...new TextEncoder().encode(p)] : p)));
/** A real-looking PDF of the given size (leading "%PDF-"), e.g. the 2 MB Emirates ID scan from the report. */
export const pdfBytes = (size = 64) => { const b = new Uint8Array(size).fill(0x20); b.set(new TextEncoder().encode("%PDF-1.7\n")); return b; };
export const arrives = (bucket: string, path: string, bytes: Uint8Array) => { world.objects.set(`${bucket}/${path}`, bytes); };
