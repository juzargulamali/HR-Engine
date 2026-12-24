// The ONE rule for "the same content revision", mirroring public.cloud_same_content (migration 20270126000100). The database applies it to what it stored; the app applies it to what it re-reads from Microsoft.
// Same item revision id AND same size (when both known) AND either (a) the same eTag with no cTag disagreement or (b) the same cTag on BOTH sides with the eTag free to differ (a rename or another
// metadata-only change). A revision id "current:<cTag>" carries its cTag. With no cTag on a side the eTag must match exactly.
export type Identity = { revision: string | null; etag: string | null; ctag: string | null; size: number | null };
const cOf = (i: Identity) => (i.ctag && i.ctag !== "" ? i.ctag : i.revision?.startsWith("current:") ? i.revision.slice(8) : null);
export function sameContent(a: Identity, b: Identity): boolean {
  if (!a.revision || a.revision !== b.revision) return false;
  if (a.size != null && b.size != null && a.size !== b.size) return false;
  const ca = cOf(a), cb = cOf(b);
  return (a.etag != null && a.etag === b.etag && (ca == null || cb == null || ca === cb)) || (ca != null && ca === cb);
}
