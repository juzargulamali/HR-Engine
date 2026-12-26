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
  /** True ONLY for the library's own root, positively reported by the service (the root facet). A missing parent id on any other item is incomplete metadata, never proof of the library root. */
  isRoot?: boolean;
  /** The browser address of a FOLDER, for a signed-in person to open under their own Microsoft identity. Never a download or app address. Null when unknown. */
  webUrl?: string | null;
  /** When the item was created (createdDateTime). Used to tell a copy made after a claim from an older look-alike. */
  createdAt?: string | null;
  /** The service's quickXorHash of the content, when it reports one. Extra evidence only, never required; no other hash is ever invented or substituted. */
  quickXorHash?: string | null;
};
export type CloudVersion = { id: string; size: number; modifiedAt: string | null };
export type Page<T> = { items: T[]; nextCursor: string | null };
export type CopyHandle = { monitor: string };
/** A direct-upload session. `address` is a temporary pre-authenticated address: it is handed to the browser once and is NEVER stored, logged or put in an error. */
export type UploadSession = { address: string; expiresAt: string | null };
/** A temporary pre-authenticated download address. Same rules as an upload address. */
export type DownloadAddress = { address: string; expiresAt: string | null };
/** A temporary address issued TOGETHER with the item metadata it belongs to (one service answer), so the caller can compare the metadata to the recorded revision and know the address opens exactly that. Never stored or logged. */
export type BoundAddress = DownloadAddress & { item: CloudItem };
export type PermissionEntryKind = "link" | "user" | "group" | "siteGroup" | "siteUser" | "application" | "unknown";
/**
 * One identity named by ONE permission. `permissionId` ties the entries of the same permission together (the same grant can be shown in several representations); `source` says whether the identity came from the
 * current (V2) shape or the legacy one. `user`/`group` ids are Entra directory object ids; `siteUser`/`siteGroup` ids are numbers local to one SharePoint site: they are different namespaces and are never compared with each other.
 * A link carries its `linkScope` and `linkType` as Microsoft reports them. No display name, email or login name is kept or used.
 */
export type PermissionEntry = { kind: PermissionEntryKind; id?: string; roles: string[]; inheritedFromId?: string; permissionId?: string; source?: "v2" | "legacy"; linkScope?: string; linkType?: string };
/** What the service showed about one item's permissions. `readable:false` = the request failed or the body could not be read (retryable, says nothing). `complete` is true only when the listing is known to show every grant; the live adapter always reports false because it sees only what the app is shown. */
export type PermissionsView = { readable: boolean; complete: boolean; entries: PermissionEntry[] };
export type CopyStatus = { state: "pending" | "completed" | "failed"; resultItemId?: string };

export interface CloudFilePort {
  /** Create the folder, or return the existing one of that name under the parent (never a "name (1)" duplicate). */
  ensureFolder(parentId: string, name: string): Promise<CloudItem>;
  getItem(itemId: string): Promise<CloudItem | null>;
  listChildren(folderId: string, cursor: string | null): Promise<Page<CloudItem>>;
  listVersions(itemId: string): Promise<CloudVersion[]>;
  /** Ask the service to copy ONE version of an item into a folder under a deterministic caller-supplied name. Conflict behaviour is FAIL (an existing name is a `conflict`, never "name 1"). Asynchronous: the answer is a handle, not a finished copy. */
  startCopy(itemId: string, versionId: string, destFolderId: string, newName: string): Promise<CopyHandle>;
  getCopyStatus(handle: CopyHandle): Promise<CopyStatus>;
  /** Bytes of one exact version. The OS refuses anything bigger than maxBytes instead of relaying it. */
  readVersion(itemId: string, versionId: string, maxBytes: number): Promise<Uint8Array>;
  /** Create a direct-upload session for a NEW file `name` under `parentId` (conflict behaviour fail: an existing name is refused, at the latest when the last slice lands). The browser sends the bytes straight to the returned address; the server never sees them. */
  createUploadSession(parentId: string, name: string): Promise<UploadSession>;
  /** A temporary pre-authenticated address for one item (or one version) so the browser can fetch the bytes directly. Obtained without reading any bytes here. */
  downloadAddress(itemId: string, versionId?: string): Promise<DownloadAddress>;
  /** The address AND the item's metadata from ONE service answer (Graph: the item response's pre-authenticated download address). For a "current:" revision the address is only ever the one in that answer; if the service does not give one with the metadata, or the metadata is not the requested revision, this throws (`conflict` = drift, `unavailable` = cannot bind) and no address is issued. An earlier real version id gets its version-specific content address. */
  issueBoundAddress(itemId: string, versionId: string): Promise<BoundAddress>;
  /** Read-only view of an item's permissions as the app is shown them. See PermissionsView. */
  permissionsView(itemId: string): Promise<PermissionsView>;
  /** Can the service PROVE this folder is restricted: read-only for reviewers, no ordinary staff edit or delete, nothing inherited from outside the protected area? "unknown" is never "restricted". */
  protectionOf(folderId: string): Promise<"restricted" | "inherited" | "unknown">;
  /** True only when this adapter can PROVE a folder is restricted. The live Graph adapter cannot (it can only refute), so it is false there and real protected submission is refused before any write. Anything but `true` means it cannot. */
  readonly provesProtection?: boolean;
  /**
   * Move ONE folder or file to another parent folder of the SAME drive, keeping its id and everything under it (FM1 job-folder transitions). Optional so existing doubles compile; a port without it cannot move.
   * The name is never changed. A name already used under the new parent is a `conflict` (never "name 1"); `ifMatchEtag` makes a stale view a `conflict` too. Moving to the parent the item is already under
   * is a success that changes nothing (so a retry after a lost reply cannot duplicate or fail). The answer is the item as the service reports it AFTER the move; callers re-read by id before trusting it.
   */
  moveItem?(itemId: string, newParentId: string, opts: { expectedName?: string; ifMatchEtag?: string | null }): Promise<CloudItem>;
}

/** Fixed, allowlisted reasons an Open or Download address could not be issued (stage_reason). The ONLY failure text the screen may show for it; never exception text, names or addresses. */
export const OPEN_REASONS = ["metadata_refused_4xx", "metadata_error_5xx", "metadata_unreadable", "metadata_incomplete", "metadata_mismatch", "no_address", "address_untrusted", "address_request_failed", "item_lookup_failed", "location_check_failed"] as const;
export type OpenReason = (typeof OPEN_REASONS)[number];
export class CloudError extends Error {
  /** `detail` separates a CONFIRMED name collision ("name_exists": Microsoft said nameAlreadyExists) from any other conflict ("other_conflict"), which is never reported as a duplicate name. */
  constructor(public kind: "timeout" | "throttled" | "not_found" | "forbidden" | "conflict" | "too_large" | "unavailable" | "switched_off", message: string, public detail?: "name_exists" | "other_conflict" | OpenReason) { super(message); }
}

/** The one sentence shown (and returned by the server action) while real protected submission is unavailable on the live adapter. */
export const SUBMIT_UNAVAILABLE = "Submitting for review is not available yet for Microsoft folders. Your working files are not affected.";

// ---- Microsoft-managed Projects files: results the server actions return (types and constants only; "use server" files may export nothing else) ----
/** Largest single file the upload session path accepts (OneDrive and SharePoint allow 250 GB). The bytes never pass through the app, so this is not a memory limit. */
export const MICROSOFT_MAX_UPLOAD_BYTES = 250 * 1024 * 1024 * 1024;
/** How long an unfinished protected copy is waited for before "Submit again" starts a new attempt (the database decides; this is the wording only). */
export const COPY_GRACE_MINUTES = 10;
/**
 * ready = the destination copy is verified and the evidence is registered (approvable); copying = the copy is not finished, press Check again; refused = a rule said no, nothing was copied or changed;
 * changed = the working file was edited after it was submitted, so this submission cannot be approved (submit the new revision as a new version); retry = a temporary failure, nothing is wrong, try again;
 * off = Microsoft file management is not switched on here; stale = this copy attempt can no longer finish (grace passed or replaced): Submit again; unavailable = cannot be done here.
 */
export type CloudSubmitState = "ready" | "copying" | "refused" | "changed" | "retry" | "off" | "stale" | "unavailable";
export type CloudSubmitView = {
  ok: boolean; state: CloudSubmitState; message: string;
  /** Stable machine code for the UI/tests: ready, copying, cloud_off, not_verified, verification_expired, verification_changed, permissions_conflict, permissions_unreadable, owners_not_configured, protected_not_set_up,
   *  source_missing, source_changed, source_unsupported, source_empty, busy, copy_failed, copy_ambiguous, copy_stale, copy_not_ready, refused, retry. */
  code: string;
  versionNo?: number; outputVersionId?: string;
  canCheckAgain?: boolean; canSubmitAgain?: boolean; secondsLeft?: number;
  /** True when the permission listing succeeded but cannot show everything: the submission relies on the owner's verification and is never described as proof. */
  visibilityIncomplete?: boolean;
};

/** Shown with every temporary address: it cannot be recalled. */
export const TEMP_ADDRESS_NOTICE = "This is a temporary address for this one file. It may keep working until it expires (about an hour at most), even if the file is changed or your access ends. Do not share it.";
