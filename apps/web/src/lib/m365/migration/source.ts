// READ-ONLY sources for the migration. The engine's SourcePort has only `read`; these add two ways to read plus a guard that REJECTS (not ignores) any attempt to write, move, delete or sign.
import { readFile } from "node:fs/promises";
import { resolve, sep } from "node:path";
import type { SourcePort } from "./migrate";

export class SourceWriteDenied extends Error { constructor(what: string) { super(`The old store is read only for the migration: "${what}" is refused.`); } }

/** Whatever `inner` is, the result exposes `read` and nothing else: every other property access throws, so a write cannot be attempted by mistake or on purpose. */
export function readOnlySource(inner: SourcePort): SourcePort {
  const read = (b: string, p: string) => inner.read(b, p);
  return new Proxy({ read } as SourcePort, {
    get: (t, k) => (k === "read" ? t.read : (() => { throw new SourceWriteDenied(String(k)); })()),
    set: (_t, k) => { throw new SourceWriteDenied(String(k)); },
    defineProperty: (_t, k) => { throw new SourceWriteDenied(String(k)); },
    deleteProperty: (_t, k) => { throw new SourceWriteDenied(String(k)); },
  });
}

/** A directory of synthetic objects laid out as <root>/<bucket>/<path>. Never leaves the root. */
export function directorySource(root: string): SourcePort {
  const base = resolve(root) + sep;
  return readOnlySource({
    async read(bucket, path) {
      const full = resolve(base, bucket, path);
      if (!full.startsWith(base)) return null;
      try { return new Uint8Array(await readFile(full)); } catch (e) { if ((e as NodeJS.ErrnoException).code === "ENOENT") return null; throw e; }
    },
  });
}

/** The slice of the Supabase Storage client the adapter may use. */
export type StorageReader = { storage: { from(bucket: string): { download(path: string): PromiseLike<{ data: Blob | null; error: { message?: string; statusCode?: string | number; status?: number } | null }> } } };
const ALLOWED_BUCKET_CALLS = new Set(["download"]);

/** Wraps a Supabase client so that only `storage.from(bucket).download(path)` can be called. Everything else (`upload`, `remove`, `move`, `copy`, `update`, `createSignedUrl(s)`, `list`, `from(...).getPublicUrl`, `rpc`, `auth`, table queries) throws SourceWriteDenied. */
export function guardSupabase(client: StorageReader): StorageReader {
  const bucketGuard = (bucket: string) => new Proxy(client.storage.from(bucket), { get: (t, k) => (ALLOWED_BUCKET_CALLS.has(String(k)) ? (t as never)[k] : (() => { throw new SourceWriteDenied(String(k)); })()) });
  const storage = new Proxy({} as StorageReader["storage"], { get: (_t, k) => (k === "from" ? bucketGuard : (() => { throw new SourceWriteDenied(`storage.${String(k)}`); })()) });
  return new Proxy({} as StorageReader, { get: (_t, k) => (k === "storage" ? storage : (() => { throw new SourceWriteDenied(String(k)); })()) });
}

/** Reads recorded originals through a guarded Supabase client. Not found is `null` (the engine reports `absent`); any other failure throws (reported as a fixed-word `retry`). */
export function supabaseReadOnlySource(client: StorageReader): SourcePort {
  const g = guardSupabase(client);
  return readOnlySource({
    async read(bucket, path) {
      const { data, error } = await g.storage.from(bucket).download(path);
      if (error) { const code = String(error.statusCode ?? error.status ?? ""); if (code === "404" || /not found/i.test(error.message ?? "")) return null; throw new Error("source read failed"); }
      return data ? new Uint8Array(await data.arrayBuffer()) : null;
    },
  });
}
