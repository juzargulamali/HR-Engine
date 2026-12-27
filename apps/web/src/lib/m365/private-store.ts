import { openRecordedRevision, type BoundOpen } from "./boundOpen";
import { sha256Hex } from "./hash";
import { CloudError, type CloudFilePort, type CloudItem } from "./types";
import { uploadFileToSession, type UploadOptions } from "./upload-client";
import type { StorageMode } from "./storage-mode";

// PRIVATE RECORD FILES IN MICROSOFT 365 (row 102). One shared server decision and one small service for every file that belongs to ONE record and is not a shared Working file:
// employee documents, identity scans, insurance documents, receipts, generated letters, private commercial originals, pinned quotation assets, company logos.
//   - A "private scope" is a real record (an employee document, a letter, a claim line, a proposal ...), never a project or enquiry stand-in. Its folder is opaque ids only.
//   - The decision (decide) is made on the server for EVERY operation (upload, finalise, view, download, replace, remove): the mode must be Microsoft-only, the family's own authority
//     (the SAME rule the existing action applied, read as the signed-in person) must allow it NOW, the access group's library must be configured, and the company must be the
//     record's company. A browser never supplies an owner, path, company, library or destination.
//   - A reference is written only AFTER the server read the exact revision back, checked its real size and leading bytes and computed its own SHA-256. A view is issued only for that
//     exact revision (#148 boundOpen), in the approved library, under the approved folder.
//   - No Supabase Storage call is made anywhere in this file. No fallback: an unready library, an unreadable mode or any Microsoft failure refuses THIS operation with a safe sentence.
// Everything external is injected (deps) so the same code runs against the in-memory FakeDrive in tests and against Microsoft in production. NOT a server action file.

export type AccessGroup = "hr" | "commercial" | "shared";
export type Family =
  | "hr_employee_document" | "hr_identity_document" | "hr_insurance_document" | "hr_receipt" | "hr_letter"
  | "commercial_original" | "quotation_asset" | "company_logo" | "crm_working_file" | "proj_working_file" | "proj_private_media";
export type Op = "upload" | "finalise" | "view" | "download" | "replace" | "remove";

/** The access group a family lives in. HR files never share a library with commercial or shared files (the database enforces one drive per group). */
export const GROUP_OF: Record<Family, AccessGroup> = {
  hr_employee_document: "hr", hr_identity_document: "hr", hr_insurance_document: "hr", hr_receipt: "hr", hr_letter: "hr",
  commercial_original: "commercial", quotation_asset: "commercial", proj_private_media: "commercial",
  company_logo: "shared", crm_working_file: "shared", proj_working_file: "shared",
};
/** First folder under the approved library root. Fixed by the code, never by a caller. */
export const AREA: Record<Family, string> = {
  hr_employee_document: "employee-documents", hr_identity_document: "identity-documents", hr_insurance_document: "insurance-documents", hr_receipt: "receipts", hr_letter: "letters",
  commercial_original: "commercial-originals", quotation_asset: "quotation-assets", company_logo: "company-logos", crm_working_file: "sales-working", proj_working_file: "project-working", proj_private_media: "project-private-media",
};

export type PrivateLibrary = { group: AccessGroup; tenantRef: string; siteRef: string; driveId: string; rootItemId: string };
export type FamilyAuthority =
  | { allow: true; companyId: string }
  | { allow: false; reason: "denied" | "unreadable" | "inactive" | "not_found" };
export type RefRow = { id: string; company_id: string; family: Family; record_id: string; slot: string; purpose: string; tenant_ref: string; site_ref: string; drive_ref: string; item_id: string; version_id: string; size_bytes: number; sha256: string; mime_type: string; opaque_name: string; state: string; /** the business destination the file was made for (null = recorded before destinations were bound, e.g. by migration) */ destination?: string | null; /** the retry key: for a file made here it names the folder (see placementOf) */ submission_key?: string | null; /** `bucket/path` of the old object this row replaces (migration only) */ legacy_source?: string | null };
export interface RefStore {
  register(a: { destination?: string | null; actor: string; company: string; family: Family; record: string; slot: string; purpose: string; lib: PrivateLibrary; itemId: string; versionId: string; size: number; sha256: string; mime: string; opaque: string; submission: string | null; replace: boolean; legacySource?: string | null }): Promise<string>;
  current(family: Family, record: string, slot: string): Promise<RefRow | null>;
  remove(actor: string, refId: string): Promise<boolean>;
  /** The confirmed reference a migration recorded for an OLD `bucket/path` (the durable source-to-record mapping). Optional: a store without it never finds one. */
  bySource?(legacyKey: string): Promise<RefRow | null>;
}
/** The database refused a registration because it would record a DIFFERENT file than the one already recorded for this record or attempt (or the attempt's reference was replaced or removed). Never an outage. */
export class RefConflict extends Error { constructor(message = "conflict") { super(message); this.name = "RefConflict"; } }
export type AttemptPort = {
  issue(b: { actorId: string; recordKey: string; driveId: string; folderId: string; name: string; sizeBytes: number }): string | null;
  check(token: string | null | undefined, b: { actorId: string; recordKey: string; driveId: string; folderId: string; name: string; sizeBytes: number }): { ok: boolean };
};
export type Declared = { name: string; size: number; type: string; /** SHA-256 of the file the person chose, computed in the browser: the evidence that decides whether bytes already waiting at a location are THIS file */ sha256?: string };
export type FamilyRules = { /** A sentence, or null when the declared file may be sent. */ meta(d: Declared): string | null; /** A sentence, or null when the real leading bytes are acceptable. */ content(bytes: Uint8Array, d: Declared): string | null; maxBytes: number };

export type PrivateDeps = {
  mode(): Promise<StorageMode>;
  /** The approved library of THIS COMPANY and group from the owner-approved records, with its port; or a safe reason. Never throws, and contacts nothing when the answer is a refusal. */
  library(group: AccessGroup, companyId: string): Promise<{ ok: true; lib: PrivateLibrary; port: CloudFilePort } | { ok: false; message: string }>;
  refs: RefStore;
  /** Whether an original with no reference may still be read from the old store (the owner switches this off when fully migrated). Absent = allowed. */
  legacyReads?(): Promise<"allowed" | "blocked" | "unreadable">;
  attempt: AttemptPort;
  /** Bytes fetch used by the server-side put of GENERATED files only (letters, logos, pins). Defaults to global fetch. */
  fetchImpl?: typeof fetch;
};

// ---------------------------------------------------------------- messages: the only text a person sees from this module
export const MSG = {
  notMs: "New files are not kept in Microsoft 365 yet, so nothing was stored here.",
  modeUnknown: "Where this file should be kept could not be checked just now. Nothing was uploaded. Try again in a moment.",
  denied: "You do not have access to do that with this file.",
  gone: "That record could not be found.",
  authUnreadable: "Your access could not be checked just now. Nothing was changed. Try again.",
  inactive: "Your account is not active, so nothing was changed.",
  notReady: (group: AccessGroup) => `Microsoft file storage for ${group === "hr" ? "People & HR" : group === "commercial" ? "private commercial" : "shared"} files is not set up yet, so this file could not be stored. Nothing was uploaded. Ask the owner to finish the setup, then try again.`,
  unavailable: "Microsoft could not be reached just now. Nothing was uploaded. Try again in a moment.",
  notArrived: "The file did not arrive in storage. Nothing was saved. Choose the file again.",
  changedDuring: "The file changed while it was being checked. Nothing was saved. Choose the file again.",
  sizeDiffers: "The file in storage is not the size that was sent. Nothing was saved. Choose the file again.",
  unproven: "This upload could not be tied to you and this record, so nothing was saved. Choose the file again.",
  noFile: "No file is attached to this record.",
  moved: "This file is not in its approved place any more, so it was not opened. Nothing was changed.",
  empty: "The file is empty.",
  uncertainFile: "A file from an earlier attempt is already waiting here and cannot be shown to be the one you chose, so nothing was reused. Choose the file again to start a new upload.",
  differentFile: "A different file is already stored for this record, or this upload was replaced or removed after it was saved, so nothing was saved. Nothing was changed. Choose the file again.",
  noContent: "This browser could not check the file you chose, so it was not uploaded. Use a current browser and choose the file again.",
} as const;

export type Decision = { ok: true; companyId: string; lib: PrivateLibrary; port: CloudFilePort; group: AccessGroup } | { ok: false; message: string; code: "not_ms" | "mode_unknown" | "denied" | "not_found" | "unreadable" | "inactive" | "not_ready" };

/**
 * THE decision. Called at the start of EVERY operation, including each retry and the moment an address is issued; nothing from an earlier call is trusted. `authority` is the family's own
 * authorisation, run now, against the record, as the signed-in person (so row security and the role rules decide).
 */
export async function decide(deps: PrivateDeps, family: Family, op: Op, authority: () => Promise<FamilyAuthority>): Promise<Decision> {
  // WRITES need Microsoft-only mode (and an unreadable mode refuses: never "legacy"). READS of an existing Microsoft reference never depend on the mode: turning the mode off must not hide files.
  if (op !== "view" && op !== "download") {
    const mode = await deps.mode();
    if (mode === "unreadable") return { ok: false, code: "mode_unknown", message: MSG.modeUnknown };
    if (mode !== "microsoft_only") return { ok: false, code: "not_ms", message: MSG.notMs };
  }
  let a: FamilyAuthority;
  try { a = await authority(); } catch { return { ok: false, code: "unreadable", message: MSG.authUnreadable }; }
  if (!a.allow) {
    return a.reason === "unreadable" ? { ok: false, code: "unreadable", message: MSG.authUnreadable }
      : a.reason === "inactive" ? { ok: false, code: "inactive", message: MSG.inactive }
      : a.reason === "not_found" ? { ok: false, code: "not_found", message: MSG.gone }
      : { ok: false, code: "denied", message: MSG.denied };
  }
  const group = GROUP_OF[family];
  const l = await deps.library(group, a.companyId);
  if (!l.ok) return { ok: false, code: "not_ready", message: l.message || MSG.notReady(group) };
  return { ok: true, companyId: a.companyId, lib: l.lib, port: l.port, group };
}

const hex = (s: string) => sha256Hex(new TextEncoder().encode(s));
const EXT: Record<string, string> = { "application/pdf": "pdf", "image/jpeg": "jpg", "image/png": "png", "image/webp": "webp", "video/mp4": "mp4", "application/vnd.openxmlformats-officedocument.wordprocessingml.document": "docx", "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet": "xlsx" };
/** The item name in Microsoft: 32 hex characters derived from opaque ids only. No person, file or client name. The same attempt always gets the same name (retry-safe). */
export function opaqueName(family: Family, companyId: string, key: string, mime: string): string {
  const e = EXT[mime];
  return `${hex(`${family}:${companyId}:${key}`).slice(0, 32)}${e ? "." + e : ""}`;
}

const kindOf = (e: unknown) => (e instanceof CloudError ? e.kind : "unavailable");
export async function ensureChain(d: { lib: PrivateLibrary; port: CloudFilePort }, segments: string[]): Promise<CloudItem> {
  let parent = d.lib.rootItemId; let last: CloudItem | null = null;
  for (const seg of segments) {
    const f = await d.port.ensureFolder(parent, seg);
    if (!f.id || !f.isFolder || f.isShortcut || f.driveId !== d.lib.driveId || f.parentId !== parent || f.name !== seg) throw new CloudError("conflict", "A folder is not where it was asked to be.");
    parent = f.id; last = f;
  }
  return last!;
}
/** <area>/<company id>/<record or submission id>: opaque ids only. */
export const folderSegments = (family: Family, companyId: string, scopeKey: string) => [AREA[family], companyId, scopeKey];

export async function findByName(port: CloudFilePort, folderId: string, name: string): Promise<CloudItem | null> {
  let cursor: string | null = null;
  for (let i = 0; i < 50; i++) {
    const page = await port.listChildren(folderId, cursor);
    const hit = page.items.find((x) => x.name === name);
    if (hit) return hit;
    if (!page.nextCursor) return null;
    cursor = page.nextCursor;
  }
  return null;
}

/**
 * WHAT AN UPLOAD ATTEMPT IS TIED TO. Besides the person, folder, name and size, the token binds the company, family, slot, purpose, the record id and the real business destination
 * (an employee document folder, an enquiry and purpose, a project and its restriction ...): finishing the attempt for another employee, enquiry, project, purpose, restriction or slot proves nothing.
 */
export const attemptKey = (a: { family: Family; actorId: string; companyId: string; scopeKey: string; recordId: string; slot?: string; purpose: string; destination: string; content?: string }) =>
  [`${a.family}:${a.scopeKey}`, `a=${a.actorId}`, `c=${a.companyId}`, `r=${a.recordId}`, `s=${a.slot ?? "file"}`, `p=${a.purpose}`, `d=${a.destination}`, ...(a.content ? [`h=${a.content}`] : [])].join("|");
/**
 * WHERE A FILE LIVES IS ITS INTENT. The folder and the opaque name are derived from the whole binding (the person who is uploading, company, family, record, slot, purpose, exact destination and the one-time submission id), so a second prepare for
 * ANOTHER employee, enquiry, project, purpose or slot can never find bytes that were sent for someone else, even with the same submission id: it gets its own folder. The same binding always lands in the same place,
 * so an exact retry after a lost reply finds its own bytes and nothing else's.
 */
export const placementOf = (a: { family: Family; actorId: string; companyId: string; scopeKey: string; recordId: string; slot?: string; purpose: string; destination: string }) => `p-${hex(attemptKey(a)).slice(0, 32)}`;
/** The one physical folder of a MIGRATED record's file: `m-` + 32 hex, from the full logical identity. */
export const physicalScopeSegment = (r: { family: Family; companyId: string; recordId: string; slot?: string }) => `m-${hex(`${r.family}\u0000${r.companyId}\u0000${r.recordId}\u0000${r.slot ?? "file"}`).slice(0, 32)}`;
export type PrepareArgs = { family: Family; actorId: string; authority: () => Promise<FamilyAuthority>; scopeKey: string; recordId?: string; slot?: string; purpose: string; destination: string; declared: Declared; rules: FamilyRules;
  /** A file the PERSON chose in a browser: its SHA-256 (computed there) is required, so the attempt is tied to that exact content. Server-generated files always carry their own. */ requireContent?: boolean };
export type PrepareResult =
  | { ok: true; /** null = the file is already there (a retry after a lost reply): send nothing, go straight to the check */ session: { address: string; expiresAt: string | null } | null; attempt: string | null; name: string }
  | { ok: false; message: string; code: string };

/** Step 1 of an upload: decide, validate what was declared, make the opaque folders and name, hand out ONE direct-upload session. No byte passes through the server. */
export async function prepareUpload(deps: PrivateDeps, a: PrepareArgs): Promise<PrepareResult> {
  const d = await decide(deps, a.family, "upload", a.authority);
  if (!d.ok) return d;
  const meta = a.rules.meta(a.declared); if (meta) return { ok: false, code: "invalid", message: meta };
  if (a.declared.sha256 !== undefined && !/^[0-9a-f]{64}$/.test(a.declared.sha256)) return { ok: false, code: "invalid", message: MSG.unproven };
  if (a.requireContent && !a.declared.sha256) return { ok: false, code: "needs_content", message: MSG.noContent };      // nothing is created for a choice that cannot be tied to its content
  try {
    if (!(await rootAgrees(d))) return { ok: false, code: "not_ready", message: MSG.notReady(d.group) };               // tenant, site, drive and root must agree BEFORE any folder or session is made
    const binding = { family: a.family, actorId: a.actorId, companyId: d.companyId, scopeKey: a.scopeKey, recordId: a.recordId ?? a.scopeKey, slot: a.slot, purpose: a.purpose, destination: a.destination };
    const place = placementOf(binding);
    const folder = await ensureChain(d, folderSegments(a.family, d.companyId, place));
    const name = opaqueName(a.family, d.companyId, place, a.declared.type);
    const there = await findByName(d.port, folder.id, name);
    if (there) {
      // Bytes are already waiting at THIS person's own location (a lost reply). Reuse them only when they are provably the file now chosen; a matching name and size prove nothing.
      if (!a.declared.sha256) return { ok: false, code: "uncertain", message: MSG.uncertainFile };
      if (there.isFolder || there.isShortcut || there.driveId !== d.lib.driveId || there.parentId !== folder.id || !there.versionId) return { ok: false, code: "uncertain", message: MSG.uncertainFile };
      if (there.size > a.rules.maxBytes) return { ok: false, code: "uncertain", message: MSG.uncertainFile };
      const waiting = await d.port.readVersion(there.id, there.versionId, a.rules.maxBytes);
      if (sha256Hex(waiting) !== a.declared.sha256 || waiting.length !== a.declared.size) return { ok: false, code: "conflict", message: MSG.uncertainFile };
    }
    const bind = { actorId: a.actorId, recordKey: attemptKey({ ...binding, content: a.declared.sha256 }), driveId: d.lib.driveId, folderId: folder.id, name, sizeBytes: a.declared.size };   // the chosen content is part of the attempt: finishing it with other bytes proves nothing
    const attempt = deps.attempt.issue(bind);
    if (!attempt) return { ok: false, code: "no_attempt", message: MSG.unproven };
    if (there) return { ok: true, session: null, attempt, name };
    const s = await d.port.createUploadSession(folder.id, name);
    return { ok: true, session: { address: s.address, expiresAt: s.expiresAt }, attempt, name };
  } catch (e) { return { ok: false, code: kindOf(e), message: MSG.unavailable }; }
}

/** The approved root must be a folder of the approved drive before anything is created or sent (the owner-approved tenant and site were already matched when the library was resolved). */
async function rootAgrees(d: { lib: PrivateLibrary; port: CloudFilePort }): Promise<boolean> {
  const root = await d.port.getItem(d.lib.rootItemId);
  return !!root && root.isFolder && !root.isShortcut && root.driveId === d.lib.driveId;
}

export type FinaliseArgs = {
  family: Family; actorId: string; authority: () => Promise<FamilyAuthority>;
  scopeKey: string;                      // the same key prepare used (the one-time submission id for a new record)
  recordId: string; slot?: string; purpose: string; /** the real business destination the attempt was started for (see attemptKey) */ destination: string; declared: Declared; rules: FamilyRules; attempt: string | null; replace?: boolean; legacySource?: string | null;
  /** A file the person chose: the attempt MUST carry the SHA-256 of that file (a digest-free attempt proves nothing). */ requireContent?: boolean;
  /** The digest remembered next to the attempt (a hint only: it is checked against the signed attempt and the bytes read back). */ contentHint?: string;
  /** For files the SERVER generated: the SHA-256 of the bytes it meant to store. What is persisted must be exactly that, or nothing is recorded. */ expectedSha256?: string;
};
export type FinaliseResult = { ok: true; refId: string; itemId: string; versionId: string; sha256: string; size: number } | { ok: false; message: string; code: string };

/** Step 3: decide AGAIN, find the item by its opaque name in the server-derived folder, prove it is that upload by that person, read the exact revision back, check size and content, hash it, and only then record the reference. */
export async function finaliseUpload(deps: PrivateDeps, a: FinaliseArgs): Promise<FinaliseResult> {
  const d = await decide(deps, a.family, a.replace ? "replace" : "finalise", a.authority);
  if (!d.ok) return d;
  try {
    const binding = { family: a.family, actorId: a.actorId, companyId: d.companyId, scopeKey: a.scopeKey, recordId: a.recordId, slot: a.slot, purpose: a.purpose, destination: a.destination };
    const place = placementOf(binding);
    const chain = folderSegments(a.family, d.companyId, place);
    const folder = await ensureChain(d, chain);
    const name = opaqueName(a.family, d.companyId, place, a.declared.type);
    const bindFor = (content?: string) => ({ actorId: a.actorId, recordKey: attemptKey({ ...binding, content }), driveId: d.lib.driveId, folderId: folder.id, name, sizeBytes: a.declared.size });
    const it = await findByName(d.port, folder.id, name);
    if (!it) {
      const hint = a.declared.sha256 ?? a.contentHint;
      const tied = (hint !== undefined && deps.attempt.check(a.attempt, bindFor(hint)).ok) || (!a.requireContent && deps.attempt.check(a.attempt, bindFor(undefined)).ok);   // nothing there yet: say "unproven" for an attempt that is not this one's
      return tied ? { ok: false, code: "not_arrived", message: MSG.notArrived } : { ok: false, code: "unproven", message: MSG.unproven };
    }
    if (it.isFolder || it.isShortcut || it.driveId !== d.lib.driveId || it.parentId !== folder.id) return { ok: false, code: "refused", message: MSG.notArrived };
    if (it.size !== a.declared.size) return { ok: false, code: "size_differs", message: MSG.sizeDiffers };
    if (!it.versionId) return { ok: false, code: "retry", message: MSG.unavailable };
    if (a.declared.size > a.rules.maxBytes) return { ok: false, code: "invalid", message: a.rules.meta({ ...a.declared, size: a.rules.maxBytes + 1 }) ?? MSG.sizeDiffers };
    const bytes = await d.port.readVersion(it.id, it.versionId, a.rules.maxBytes);
    if (bytes.length !== a.declared.size) return { ok: false, code: "size_differs", message: MSG.sizeDiffers };
    const bad = a.rules.content(bytes, a.declared); if (bad) return { ok: false, code: "content", message: bad };
    const sha = sha256Hex(bytes);
    if (a.expectedSha256 && sha !== a.expectedSha256) return { ok: false, code: "conflict", message: MSG.differentFile };
    // the attempt token carries the SHA-256 the person's browser declared at prepare: it proves the bytes found here are the file that was chosen. A digest-free attempt is accepted only for a file that was not
    // chosen in a browser (requireContent false); for a chosen file it proves nothing.
    if (!deps.attempt.check(a.attempt, bindFor(sha)).ok && !(!a.requireContent && deps.attempt.check(a.attempt, bindFor(undefined)).ok)) return { ok: false, code: "unproven", message: MSG.unproven };
    // JUST BEFORE REGISTRATION: authority and the library are decided again, and the item is looked for again where it must be (exact chain, name, revision, size). Anything moved, replaced or withdrawn while
    // the bytes were being read refuses here and records nothing.
    const d2 = await decide(deps, a.family, a.replace ? "replace" : "finalise", a.authority);
    if (!d2.ok) return d2;
    if (d2.companyId !== d.companyId || d2.lib.driveId !== d.lib.driveId || d2.lib.siteRef !== d.lib.siteRef || d2.lib.tenantRef !== d.lib.tenantRef || d2.lib.rootItemId !== d.lib.rootItemId) return { ok: false, code: "changed", message: MSG.changedDuring };
    const again = await d.port.getItem(it.id);
    if (!again || again.isFolder || again.isShortcut || again.driveId !== d.lib.driveId || again.name !== name || again.parentId !== folder.id || again.versionId !== it.versionId || again.size !== it.size) return { ok: false, code: "changed", message: MSG.changedDuring };
    if (!(await exactlyUnder(d, again, chain))) return { ok: false, code: "changed", message: MSG.changedDuring };
    const id = await deps.refs.register({ actor: a.actorId, company: d.companyId, family: a.family, record: a.recordId, slot: a.slot ?? "file", purpose: a.purpose, lib: d.lib, itemId: it.id, versionId: it.versionId, size: bytes.length, sha256: sha, mime: a.declared.type, opaque: name, submission: place, replace: !!a.replace, legacySource: a.legacySource ?? null, destination: a.destination });
    return { ok: true, refId: id, itemId: it.id, versionId: it.versionId, sha256: sha, size: bytes.length };
  } catch (e) { return e instanceof RefConflict ? { ok: false, code: "conflict", message: MSG.differentFile } : { ok: false, code: kindOf(e), message: e instanceof CloudError && e.kind === "not_found" ? MSG.notArrived : MSG.unavailable }; }
}

export type PutArgs = { family: Family; actorId: string; authority: () => Promise<FamilyAuthority>; scopeKey: string; recordId: string; slot?: string; purpose: string; /** the real business destination (see attemptKey) */ destination: string; bytes: Uint8Array; mime: string; replace?: boolean; rules: FamilyRules; declaredName?: string };
/** For files the SERVER generates (a letter, a pinned quotation asset, a logo it has already validated): same decision, same checks, the bytes go to a Microsoft upload session from here. */
export async function putGenerated(deps: PrivateDeps, a: PutArgs): Promise<FinaliseResult> {
  const declared = { name: a.declaredName ?? `file.${EXT[a.mime] ?? "bin"}`, size: a.bytes.length, type: a.mime, sha256: sha256Hex(a.bytes) };
  if (a.bytes.length === 0) return { ok: false, code: "invalid", message: MSG.empty };
  const prep = await prepareUpload(deps, { family: a.family, actorId: a.actorId, authority: a.authority, scopeKey: a.scopeKey, recordId: a.recordId, slot: a.slot, purpose: a.purpose, destination: a.destination, declared, rules: a.rules });
  if (!prep.ok) return prep;
  if (prep.session) {
    try {
      const opts: UploadOptions = { fetchImpl: deps.fetchImpl, sleep: async () => undefined };
      await uploadFileToSession(Object.assign(new Blob([a.bytes as BlobPart]), { name: prep.name }), prep.session, opts);
    } catch { return { ok: false, code: "upload", message: MSG.unavailable }; }
  }
  return finaliseUpload(deps, { family: a.family, actorId: a.actorId, authority: a.authority, scopeKey: a.scopeKey, recordId: a.recordId, slot: a.slot, purpose: a.purpose, destination: a.destination, declared, rules: a.rules, attempt: prep.attempt, replace: a.replace, expectedSha256: sha256Hex(a.bytes) });
}

export type OpenArgs = { family: Family; actorId: string; authority: () => Promise<FamilyAuthority>; recordId: string; slot?: string; download?: boolean; /** What the OS record says this file belongs to (see the destination rules below): a reference filed for anything else is refused. Required. */ destination: DestinationRule };
/**
 * THE EXPECTED DESTINATION comes from the trusted record, never from the reference being checked, and it is matched EXACTLY (no prefix: extra path components never pass). The few accepted forms are named:
 * exactly the destination, a project's destination with its restriction flag, or a pinned picture's destination for a given path.
 */
export type DestinationRule = (destination: string) => boolean;
export const destExact = (expected: string): DestinationRule => (d) => d === expected;
export const destWithRestriction = (base: string): DestinationRule => (d) => d === `${base}|restricted=0` || d === `${base}|restricted=1`;
/** A pinned quotation picture: the issuing enquiry plus the pin's own path, or the migrated form that carries the old path. */
export const destPinned = (path: string): DestinationRule => (d) => d === `quotation-asset:${path}` || (d.endsWith(`|${path}`) && /^opportunity:[0-9a-f-]{36}$/i.test(d.slice(0, d.length - path.length - 1)));
export const destAny = (...rules: DestinationRule[]): DestinationRule => (d) => rules.some((r) => r(d));
/** A null destination can never grant access: every file, native or migrated, must carry the exact business destination it was filed for. */
const destinationOk = (ref: RefRow, rule: DestinationRule | undefined) => ref.destination != null && ref.destination !== "" && typeof rule === "function" && rule(ref.destination);
/** The folder names a file must sit under, derived from its own reference (never from the item): [area, company, scope]. null = the reference carries no positive binding, so nothing opens. */
const expectedFolders = (ref: RefRow): string[] | null => {
  const scope = ref.submission_key ? ref.submission_key : ref.legacy_source ? physicalScopeSegment({ family: ref.family, companyId: ref.company_id, recordId: ref.record_id, slot: ref.slot }) : null;
  return scope ? [AREA[ref.family], ref.company_id, scope] : null;
};
export type OpenResult = { ok: true; address: string; expiresAt: string | null; sha256: string; size: number } | { ok: false; message: string; code: string };

/** Authorise NOW, read the recorded reference, and issue an address for that exact revision, in the approved library, still under its approved folder. The address is returned once to the caller and never stored. */
export async function openPrivate(deps: PrivateDeps, a: OpenArgs): Promise<OpenResult> {
  const d = await decide(deps, a.family, a.download ? "download" : "view", a.authority);
  if (!d.ok) return d;
  let ref: RefRow | null;
  try { ref = await deps.refs.current(a.family, a.recordId, a.slot ?? "file"); } catch { return { ok: false, code: "unreadable", message: MSG.authUnreadable }; }
  if (!ref) return { ok: false, code: "no_file", message: MSG.noFile };
  // the reference must belong to the company the record belongs to and to the approved library as configured NOW
  if (ref.company_id !== d.companyId || ref.drive_ref !== d.lib.driveId || ref.tenant_ref !== d.lib.tenantRef || ref.site_ref !== d.lib.siteRef) return { ok: false, code: "moved", message: MSG.moved };
  if (!destinationOk(ref, a.destination)) return { ok: false, code: "moved", message: MSG.moved };
  const o: BoundOpen = await openRecordedRevision(d.port, d.lib.driveId, { itemId: ref.item_id, revision: ref.version_id, size: ref.size_bytes }, async (item) => {
    if (item.name !== ref!.opaque_name) return MSG.moved;
    return (await exactlyUnder(d, item, expectedFolders(ref!))) ? null : MSG.moved;
  });
  if (!o.ok) return { ok: false, code: o.state, message: o.message };
  return { ok: true, address: o.address, expiresAt: o.expiresAt, sha256: ref.sha256, size: ref.size_bytes };
}

export type ReadBytesResult = { ok: true; bytes: Uint8Array; sha256: string; size: number; mime: string } | { ok: false; message: string; code: string };
/**
 * The BYTES of a recorded file, for the server's own use (a quotation export or a pin): authorised by the caller from the record NOW, then bound to the exact recorded revision, size and SHA-256.
 * A changed item, a moved item or different bytes is a refusal, never "the current bytes". A missing reference is `no_file` (the caller decides whether an older store is read); an unreadable
 * answer is `unreadable` (never a reason to read another copy).
 */
export async function readPrivateBytes(deps: PrivateDeps, a: { family: Family; recordId: string; slot?: string; companyId: string; maxBytes: number; destination: DestinationRule }): Promise<ReadBytesResult> {
  const d = await decide(deps, a.family, "view", async () => ({ allow: true, companyId: a.companyId }));
  if (!d.ok) return d;
  let ref: RefRow | null;
  try { ref = await deps.refs.current(a.family, a.recordId, a.slot ?? "file"); } catch { return { ok: false, code: "unreadable", message: MSG.authUnreadable }; }
  if (!ref) return { ok: false, code: "no_file", message: MSG.noFile };
  if (ref.company_id !== d.companyId || ref.drive_ref !== d.lib.driveId || ref.tenant_ref !== d.lib.tenantRef || ref.site_ref !== d.lib.siteRef) return { ok: false, code: "moved", message: MSG.moved };
  if (!destinationOk(ref, a.destination)) return { ok: false, code: "moved", message: MSG.moved };
  if (ref.size_bytes > a.maxBytes) return { ok: false, code: "too_big", message: MSG.unavailable };
  try {
    const it = await d.port.getItem(ref.item_id);
    if (!it || it.isFolder || it.isShortcut || it.driveId !== d.lib.driveId || it.name !== ref.opaque_name || it.versionId !== ref.version_id || it.size !== ref.size_bytes) return { ok: false, code: "changed", message: MSG.moved };
    if (!(await exactlyUnder(d, it, expectedFolders(ref)))) return { ok: false, code: "moved", message: MSG.moved };
    const bytes = await d.port.readVersion(it.id, ref.version_id, a.maxBytes);
    if (bytes.length !== ref.size_bytes || sha256Hex(bytes) !== ref.sha256) return { ok: false, code: "changed", message: MSG.moved };
    // the item is looked for again AFTER the read: if it moved, changed or was replaced while the bytes were coming, none of them are returned
    const after = await d.port.getItem(ref.item_id);
    if (!after || after.isFolder || after.isShortcut || after.driveId !== d.lib.driveId || after.name !== ref.opaque_name || after.parentId !== it.parentId || after.versionId !== ref.version_id || after.size !== ref.size_bytes) return { ok: false, code: "changed", message: MSG.moved };
    if (!(await exactlyUnder(d, after, expectedFolders(ref)))) return { ok: false, code: "moved", message: MSG.moved };
    return { ok: true, bytes, sha256: ref.sha256, size: bytes.length, mime: ref.mime_type };
  } catch { return { ok: false, code: "unavailable", message: MSG.unavailable }; }
}

/** The item's parent chain is EXACTLY <root>/<area>/<company>/<scope> (names, folders, same drive): a sibling folder under the same approved root is not enough. */
async function exactlyUnder(d: { port: CloudFilePort; lib: PrivateLibrary }, item: CloudItem, names: string[] | null): Promise<boolean> {
  if (!names) return false;
  let cur: CloudItem = item;
  for (let i = names.length - 1; i >= 0; i--) {
    if (!cur.parentId) return false;
    const p = await d.port.getItem(cur.parentId);
    if (!p || p.id !== cur.parentId || !p.isFolder || p.isShortcut || p.driveId !== d.lib.driveId || p.name !== names[i]) return false;
    cur = p;
  }
  return cur.parentId === d.lib.rootItemId;
}
/** Remove = the reference stops being current. The bytes stay in Microsoft under its own retention (nothing is deleted from here); a replacement supersedes through finalise({replace:true}). */
export async function removePrivate(deps: PrivateDeps, a: { family: Family; actorId: string; authority: () => Promise<FamilyAuthority>; recordId: string; slot?: string }): Promise<{ ok: true } | { ok: false; message: string; code: string }> {
  const d = await decide(deps, a.family, "remove", a.authority);
  if (!d.ok) return d;
  try {
    const ref = await deps.refs.current(a.family, a.recordId, a.slot ?? "file");
    if (!ref) return { ok: true };
    if (ref.company_id !== d.companyId) return { ok: false, code: "denied", message: MSG.denied };
    await deps.refs.remove(a.actorId, ref.id);
    return { ok: true };
  } catch { return { ok: false, code: "unreadable", message: MSG.authUnreadable }; }
}
