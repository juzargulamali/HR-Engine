// The narrow set of cloud-file operations the OS needs. Everything above this line (service.ts) talks only to this port, so the Microsoft Graph adapter can be replaced by
// the in-memory double in tests and the contract is the same. Nothing here carries a token, a temporary download URL or an upload session: those stay inside an adapter.

export type CloudItem = {
  id: string;
  name: string;
  parentId: string | null;
  isFolder: boolean;
  /** A shortcut or link to something elsewhere. Never followed, never matched. */
  isShortcut: boolean;
  /** Drive the item really lives in (a foreign item can be listed through a shortcut). */
  driveId: string;
  size: number;
  /** Opaque change marker. It says "something changed", not "the bytes are these bytes". */
  etag: string | null;
  /** The service's content tag (cTag): it changes when the content changes. It is NOT a version id and is never used as one. */
  contentTag: string | null;
  /** The id of the item's current version, as listed by the service's version history. Null for a folder, or when the history could not name one. */
  versionId: string | null;
  modifiedAt: string | null;
};
export type CloudVersion = { id: string; size: number; modifiedAt: string | null };
export type Page<T> = { items: T[]; nextCursor: string | null };
export type CopyHandle = { monitor: string };
export type CopyStatus = { state: "pending" | "completed" | "failed"; resultItemId?: string };

export interface CloudFilePort {
  /** Create the folder, or return the existing one of that name under the parent (never a "name (1)" duplicate). */
  ensureFolder(parentId: string, name: string): Promise<CloudItem>;
  getItem(itemId: string): Promise<CloudItem | null>;
  listChildren(folderId: string, cursor: string | null): Promise<Page<CloudItem>>;
  listVersions(itemId: string): Promise<CloudVersion[]>;
  /** Ask the service to copy ONE version of an item into a folder. Asynchronous: the answer is a handle, not a finished copy. */
  startCopy(itemId: string, versionId: string, destFolderId: string, newName: string): Promise<CopyHandle>;
  getCopyStatus(handle: CopyHandle): Promise<CopyStatus>;
  /** Bytes of one exact version. The OS refuses anything bigger than maxBytes instead of relaying it. */
  readVersion(itemId: string, versionId: string, maxBytes: number): Promise<Uint8Array>;
}

export class CloudError extends Error {
  constructor(public kind: "timeout" | "throttled" | "not_found" | "forbidden" | "conflict" | "too_large" | "unavailable" | "switched_off", message: string) { super(message); }
}
