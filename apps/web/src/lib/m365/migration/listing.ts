// D10: a FRESH, paginated, READ-ONLY listing of every object in the old buckets. The port has no write method by construction. Page size and page count are bounded, a page that does not advance is
// a stop (never a loop), and a failed page makes the whole listing fail: a partial listing is never passed off as complete.
export type ListEntry = { name: string; isFolder: boolean };
export interface ObjectLister { list(bucket: string, prefix: string, cursor: string | null, limit: number): Promise<{ entries: ListEntry[]; next: string | null }> }
export class ListingError extends Error {}

export async function listAllKeys(lister: ObjectLister, buckets: string[], opts: { pageSize?: number; maxPages?: number } = {}): Promise<string[]> {
  const limit = Math.min(Math.max(opts.pageSize ?? 100, 1), 1000), maxPages = opts.maxPages ?? 100_000;
  const keys: string[] = []; let pages = 0;
  for (const bucket of buckets) {
    const stack = [""];
    while (stack.length) {
      const prefix = stack.pop()!; let cursor: string | null = null;
      for (;;) {
        if (++pages > maxPages) throw new ListingError("The listing is larger than the safety limit; nothing was changed.");
        let page; try { page = await lister.list(bucket, prefix, cursor, limit); } catch { throw new ListingError("The listing could not be read completely; nothing was changed."); }
        for (const e of page.entries) {
          const path = prefix ? `${prefix}/${e.name}` : e.name;
          if (e.isFolder) stack.push(path); else keys.push(`${bucket}/${path}`);
        }
        if (!page.next) break;
        if (page.next === cursor) throw new ListingError("The listing did not advance; nothing was changed.");
        cursor = page.next;
      }
    }
  }
  return [...new Set(keys)].sort();
}

/** The Supabase storage list call as an ObjectLister (offset paging). Only `list` is ever used. */
export type StorageListClient = { storage: { from(bucket: string): { list(prefix: string, o: { limit: number; offset: number }): PromiseLike<{ data: { name: string; id: string | null }[] | null; error: unknown }> } } };
export function supabaseLister(client: StorageListClient): ObjectLister {
  return {
    async list(bucket, prefix, cursor, limit) {
      const offset = cursor ? Number(cursor) : 0;
      const r = await client.storage.from(bucket).list(prefix, { limit, offset });
      if (r.error || !r.data) throw new ListingError("list failed");
      return { entries: r.data.map((x) => ({ name: x.name, isFolder: x.id === null })), next: r.data.length === limit ? String(offset + limit) : null };
    },
  };
}

/** A LOCAL lister over a directory laid out <root>/<bucket>/<path>, with the same paging and folder behaviour as the storage list call. Read only; never leaves the root. Used by the local rehearsal. */
export function directoryLister(root: string, read: { readdir: (p: string) => { name: string; isDirectory: boolean }[] }): ObjectLister {
  return {
    async list(bucket, prefix, cursor, limit) {
      const all = read.readdir(`${root}/${bucket}${prefix ? `/${prefix}` : ""}`).sort((a, b) => a.name.localeCompare(b.name));
      const offset = cursor ? Number(cursor) : 0;
      const page = all.slice(offset, offset + limit);
      return { entries: page.map((e) => ({ name: e.name, isFolder: e.isDirectory })), next: offset + limit < all.length ? String(offset + limit) : null };
    },
  };
}
