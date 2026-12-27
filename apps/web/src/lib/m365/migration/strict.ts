// A STRICT stand-in for a SharePoint document library, for rehearsal only. SharePoint refuses (or silently rewrites) names with reserved characters, trailing dots or spaces, reserved device and
// system names and names over 255 characters, and treats names as case-insensitive. The plain FakeDrive accepts anything, so a rehearsal against it cannot catch a folder the real service would refuse.
// This wrapper makes the simulated destination refuse the same way. It is never used outside tests and the simulated CLI target.
import { CloudError, type CloudFilePort, type CloudItem } from "../types";

const RESERVED = /^(con|prn|aux|nul|com[0-9]|lpt[0-9])(\..*)?$/i;
const FORBIDDEN_CHARS = /["*:<>?/\\|\u0000-\u001f#%]/;
/** True when SharePoint would accept the name as a file or folder name as it stands, with no rewrite. */
export function isSafeSharePointName(name: string): boolean {
  if (!name || name.length > 255) return false;
  if (FORBIDDEN_CHARS.test(name)) return false;
  if (name !== name.trim() || name.endsWith(".") || name.startsWith(".")) return false;
  if (RESERVED.test(name)) return false;
  if (/^(_vti_|~\$)/i.test(name) || /^(desktop\.ini|forms|\.lock)$/i.test(name)) return false;
  return true;
}

/** Wraps a port so ensureFolder / createUploadSession refuse unsafe names and match existing names case-insensitively (as SharePoint does). Everything else passes through unchanged. */
export function strictSharePoint(inner: CloudFilePort): CloudFilePort {
  return new Proxy(inner, {
    get(t, k, r) {
      if (k === "ensureFolder") return async (parentId: string, name: string): Promise<CloudItem> => {
        if (!isSafeSharePointName(name)) throw new CloudError("conflict", "The service refused the folder name.", "other_conflict");
        let cursor: string | null = null;
        for (let i = 0; i < 50; i++) {                                                              // case-insensitive match: an existing "ABC" is the folder "abc" asked for
          const page = await t.listChildren(parentId, cursor);
          const hit = page.items.find((x) => x.isFolder && x.name.toLowerCase() === name.toLowerCase());
          if (hit) return hit;
          if (!page.nextCursor) break; cursor = page.nextCursor;
        }
        return t.ensureFolder(parentId, name);
      };
      if (k === "createUploadSession") return async (parentId: string, name: string) => {
        if (!isSafeSharePointName(name)) throw new CloudError("conflict", "The service refused the file name.", "other_conflict");
        return t.createUploadSession(parentId, name);
      };
      const v = Reflect.get(t, k, r);
      return typeof v === "function" ? v.bind(t) : v;
    },
  });
}
