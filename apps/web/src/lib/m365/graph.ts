import { CloudError, type OpenReason, type CloudFilePort, type CloudItem, type CloudVersion, type CopyHandle, type CopyStatus, type BoundAddress, type DownloadAddress, type Page, type PermissionEntry, type PermissionsView, type UploadSession } from "./types";

// Microsoft Graph adapter. EVERY ENDPOINT AND BEHAVIOUR BELOW IS UNVERIFIED against the live service: the Microsoft documentation host was not reachable from the build
// environment and no tenant was used. The shapes follow the documented v1.0 driveItem / driveItemVersion resources and must be confirmed in the owner's later empty-test-site
// pilot (docs/enginious-os/modules/m365-files.md, "Assumptions and blockers"). Nothing here is constructed unless the integration is switched on (config.ts).
//
// Intended permission: Sites.Selected, granted by the owner to ONE test site only (application permission on a single-tenant app registration of its own). Calls are scoped to
// the one configured drive; there is no tenant-wide search, no sharing-link creation and no personal credential. A token is requested by a caller-supplied function and is
// never logged, stored or put in an error message; neither are temporary download URLs or upload sessions.

const GRAPH_ORIGIN = "https://graph.microsoft.com";
const GRAPH = `${GRAPH_ORIGIN}/v1.0`;
/** The CURRENT content of a file is not in the service's version list; it is read from the item itself. Its id here is "current:" plus the content tag, so a later edit gives a different id and the old choice can no longer be read. */
const CUR = "current:";
const MAX_PAGES = 50;                                                                       // bounded paging: a runaway or looping history is an error, not an endless read
const MAX_HOPS = 3;
const MAX_PERMISSION_PAGES = 5;
/**
 * The hosts the adapter will ever send a request to or hand out as an upload / download / monitor / paging address. Exactly: graph.microsoft.com, a tenant SharePoint host (one label: `contoso.sharepoint.com`, which also
 * covers the multi-geo `contoso-eur.sharepoint.com`) and a tenant OneDrive-for-work host (`contoso-my.sharepoint.com`, used by personal upload sessions under /personal/...). Deliberately NOT allowed: consumer onedrive.live.com /
 * api.onedrive.com, sovereign clouds, a host with more labels, a look-alike (`sharepoint.com.evil.example`), a trailing dot, a non-default port, an http address, or an address carrying credentials.
 * Live tenant compatibility of these formats is UNVERIFIED (no real tenant was used). The check never logs or returns the address.
 */
const SAFE_HOST = /^(graph\.microsoft\.com|[a-z0-9-]+\.sharepoint\.com|[a-z0-9-]+-my\.sharepoint\.com)$/i;
export function isAllowedMicrosoftAddress(u: unknown): boolean {
  try { const url = new URL(String(u)); return url.protocol === "https:" && url.port === "" && !url.username && !url.password && SAFE_HOST.test(url.hostname); } catch { return false; }
}

export type GraphDeps = { driveId: string; getToken: () => Promise<string>; fetchImpl?: typeof fetch; timeoutMs?: number; /** The owner-provisioned restricted folder under which protected copies live. */ protectedRootId?: string; /** Our own application (client) id: the only application allowed to write in the Protected area. */ clientId?: string; /** Object ids of the people or groups EXPECTED to read the Protected area (the reviewers). A reader not listed here is unexpected, so protection is not proven. Empty: no person or group may be listed at all. */ readerIds?: string[] };

export function createGraphAdapter(deps: GraphDeps): CloudFilePort {
  const f = deps.fetchImpl ?? fetch;
  const drive = `${GRAPH}/drives/${encodeURIComponent(deps.driveId)}`;
  const guardUrl = (u: string) => {
    if (!isAllowedMicrosoftAddress(u)) throw new CloudError("unavailable", "refused a link that does not point at Microsoft");   // a continuation, monitor, upload or download address is used only if it is https on an approved Microsoft host
    return new URL(u).toString();
  };
  async function call(method: string, url: string, init: { body?: unknown; auth?: boolean; raw?: boolean; headers?: Record<string, string> } = {}): Promise<Response> {
    const headers: Record<string, string> = { Accept: "application/json" };
    if (init.auth !== false && new URL(url).origin === GRAPH_ORIGIN) headers.Authorization = `Bearer ${await deps.getToken()}`;   // the app token goes to the Graph origin ONLY, never to a download, monitor or paging link elsewhere
    if (init.body !== undefined) headers["Content-Type"] = "application/json";
    if (init.headers) Object.assign(headers, init.headers);
    let res: Response;
    try { res = await f(url, { method, headers, body: init.body === undefined ? undefined : JSON.stringify(init.body), signal: AbortSignal.timeout(deps.timeoutMs ?? 15_000), redirect: init.raw ? "follow" : "manual" }); }
    catch (e) { throw new CloudError((e as Error).name === "TimeoutError" || (e as Error).name === "AbortError" ? "timeout" : "unavailable", "request failed"); }
    if (res.status === 429 || res.status === 503) throw new CloudError("throttled", "the service asked us to slow down");
    if (res.status === 401 || res.status === 403) throw new CloudError("forbidden", "the app is not allowed to do this");
    return res;
  }
  /** A 409 from an upload start or a copy: only Microsoft's own `nameAlreadyExists` code is a filename collision. Anything else (a lock, an activity limit, an unreadable body) is a different conflict and is never reported as a duplicate name. The body is read for its code only and never kept or logged. */
  async function conflictOf(res: Response): Promise<CloudError> {
    let code = "";
    try { const j = (await res.json()) as { error?: { code?: unknown; innerError?: { code?: unknown } } }; code = String(j?.error?.innerError?.code ?? j?.error?.code ?? ""); } catch { code = ""; }
    return /^nameAlreadyExists$/i.test(code)
      ? new CloudError("conflict", "an item with that name already exists", "name_exists")
      : new CloudError("conflict", "the service refused the request with a conflict that is not a name collision", "other_conflict");
  }
  const webUrlOf = (u: unknown): string | null => { try { const x = new URL(String(u)); return x.protocol === "https:" && SAFE_HOST.test(x.hostname) ? x.toString() : null; } catch { return null; } };
  const toItem = (j: Record<string, any>): CloudItem => ({
    id: String(j.id), name: String(j.name ?? ""), parentId: j.parentReference?.id ?? null, isFolder: !!j.folder, isShortcut: !!j.remoteItem,
    driveId: String(j.parentReference?.driveId ?? deps.driveId), size: Number(j.size ?? 0), etag: j.eTag ?? null, contentTag: j.cTag ? String(j.cTag) : null, versionId: !j.folder && !j.remoteItem && j.cTag ? `${CUR}${j.cTag}` : null, modifiedAt: j.lastModifiedDateTime ?? null,
    isRoot: !!j.root,
    webUrl: j.remoteItem ? null : webUrlOf(j.webUrl),
    createdAt: typeof j.createdDateTime === "string" ? j.createdDateTime : null,
    quickXorHash: typeof j.file?.hashes?.quickXorHash === "string" ? j.file.hashes.quickXorHash : null,    // never sha256Hash: this is the only digest read, and only when the service reports it
  });
  const SELECT = "$select=id,name,size,eTag,cTag,file,folder,root,remoteItem,parentReference,lastModifiedDateTime,createdDateTime,webUrl";

  return {
    provesProtection: false,                                                                  // see protectionOf: a non-owner caller can refute protection, never prove it
    async ensureFolder(parentId, name) {
      const res = await call("POST", `${drive}/items/${encodeURIComponent(parentId)}/children`, { body: { name, folder: {}, "@microsoft.graph.conflictBehavior": "fail" } });
      if (res.status === 201 || res.status === 200) return toItem(await res.json());
      if (res.status === 409) {                                                             // already there: find it by exact name, never create "name 1"
        let cursor: string | null = null;
        do {
          const page = await this.listChildren(parentId, cursor);
          const hit = page.items.find((i) => i.isFolder && i.name === name);
          if (hit) return hit;
          cursor = page.nextCursor;
        } while (cursor);
      }
      throw new CloudError("unavailable", `could not create the folder (${res.status})`);
    },
    async moveItem(itemId, newParentId, opts) {
      // Documented shape: PATCH /items/{id} with parentReference. UNVERIFIED against the live service (synchronous completion for a large folder, id stability, unique-permission copying). Only the parent changes: never the name.
      const res = await call("PATCH", `${drive}/items/${encodeURIComponent(itemId)}?${SELECT}`, { body: { parentReference: { id: newParentId, driveId: deps.driveId }, "@microsoft.graph.conflictBehavior": "fail" }, headers: opts?.ifMatchEtag ? { "If-Match": opts.ifMatchEtag } : undefined });
      if (res.status === 409 || res.status === 412) throw new CloudError("conflict", "the item changed or the name is already used there");
      if (res.status === 404) throw new CloudError("not_found", "item or destination");
      if (!res.ok) throw new CloudError("unavailable", `could not move the item (${res.status})`);
      const j = (await res.json().catch(() => null)) as Record<string, any> | null;
      if (!j || typeof j.id !== "string") throw new CloudError("unavailable", "the move was not confirmed");
      const out = toItem(j);
      if (out.id !== itemId || out.parentId !== newParentId || out.driveId !== deps.driveId) throw new CloudError("unavailable", "the service answered with a different item or place");   // never trusted: the caller re-reads by id
      return out;
    },
    async getItem(itemId) {
      const res = await call("GET", `${drive}/items/${encodeURIComponent(itemId)}?${SELECT}`);
      if (res.status === 404) return null;
      if (!res.ok) throw new CloudError("unavailable", `could not read the item (${res.status})`);
      return toItem(await res.json());                                                       // no version-history call here: listing a folder must not cost one request per file
    },
    async listChildren(folderId, cursor): Promise<Page<CloudItem>> {
      const url = cursor ? guardUrl(cursor) : `${drive}/items/${encodeURIComponent(folderId)}/children?$top=200&${SELECT}`;
      const res = await call("GET", url);
      if (res.status === 404) throw new CloudError("not_found", "folder");
      if (!res.ok) throw new CloudError("unavailable", `could not list the folder (${res.status})`);
      const j = await res.json();
      return { items: (j.value ?? []).map(toItem), nextCursor: j["@odata.nextLink"] ? guardUrl(j["@odata.nextLink"]) : null };
    },
    async listVersions(itemId): Promise<CloudVersion[]> {
      const cur = await this.getItem(itemId);
      if (!cur) throw new CloudError("not_found", "item");
      const out: CloudVersion[] = cur.versionId ? [{ id: cur.versionId, size: cur.size, modifiedAt: cur.modifiedAt }] : [];   // the current content first, then the PREVIOUS versions
      let url: string | null = `${drive}/items/${encodeURIComponent(itemId)}/versions`;
      for (let page = 0; url; page++) {
        if (page >= MAX_PAGES) throw new CloudError("unavailable", "the version history is too long to read safely");
        const res: Response = await call("GET", url);
        if (res.status === 404) throw new CloudError("not_found", "item");
        if (!res.ok) throw new CloudError("unavailable", `could not read versions (${res.status})`);
        const j: Record<string, any> = await res.json();
        for (const v of j.value ?? []) out.push({ id: String(v.id), size: Number(v.size ?? 0), modifiedAt: v.lastModifiedDateTime ?? null });
        url = j["@odata.nextLink"] ? guardUrl(j["@odata.nextLink"]) : null;
      }
      return out;
    },
    async startCopy(itemId, versionId, destFolderId, newName): Promise<CopyHandle> {
      // A driveItem copy copies the item's CURRENT content. An earlier version cannot be copied exactly, so only the pinned current content is accepted, and only while it is still current.
      if (!versionId.startsWith(CUR)) throw new CloudError("conflict", "an earlier version cannot be copied exactly; the chosen version is no longer the current one");
      const cur = await this.getItem(itemId);
      if (!cur) throw new CloudError("not_found", "item");
      if (cur.versionId !== versionId) throw new CloudError("conflict", "the chosen version is no longer the current one, so it cannot be copied exactly");
      const res = await call("POST", `${drive}/items/${encodeURIComponent(itemId)}/copy?@microsoft.graph.conflictBehavior=fail`, { body: { parentReference: { driveId: deps.driveId, id: destFolderId }, name: newName } });
      if (res.status === 409) throw await conflictOf(res);
      const monitor = res.headers.get("Location");
      if (res.status !== 202 || !monitor) throw new CloudError("unavailable", `the copy was not accepted (${res.status})`);
      return { monitor: guardUrl(monitor) };
    },
    async createUploadSession(parentId, name): Promise<UploadSession> {
      // Documented shape: POST /items/{parent}:/{name}:/createUploadSession. The browser sends the bytes to the returned address; this server only makes this small call.
      const res = await call("POST", `${drive}/items/${encodeURIComponent(parentId)}:/${encodeURIComponent(name)}:/createUploadSession`, { body: { item: { "@microsoft.graph.conflictBehavior": "fail", name } } });
      if (res.status === 409) throw await conflictOf(res);
      if (res.status === 404) throw new CloudError("not_found", "folder");
      if (!res.ok) throw new CloudError("unavailable", `could not start the upload (${res.status})`);
      const j = (await res.json().catch(() => ({}))) as Record<string, any>;
      if (typeof j.uploadUrl !== "string") throw new CloudError("unavailable", "the service did not return an upload address");
      return { address: guardUrl(j.uploadUrl), expiresAt: typeof j.expirationDateTime === "string" ? j.expirationDateTime : null };
    },
    async downloadAddress(itemId, versionId): Promise<DownloadAddress> {
      // Ask for the content with redirects NOT followed: the answer is a redirect to a short-lived pre-authenticated address. No byte is read here.
      const old = versionId && !versionId.startsWith(CUR);
      const route = old ? `${drive}/items/${encodeURIComponent(itemId)}/versions/${encodeURIComponent(versionId)}/content` : `${drive}/items/${encodeURIComponent(itemId)}/content`;
      const res = await call("GET", route);
      if (res.status === 404) throw new CloudError("not_found", "item");
      const to = res.headers.get("Location");
      if (res.status < 300 || res.status >= 400 || !to) { await res.body?.cancel().catch(() => undefined); throw new CloudError("unavailable", `could not get a download address (${res.status})`); }
      return { address: guardUrl(to), expiresAt: null };
    },
    async issueBoundAddress(itemId, versionId): Promise<BoundAddress> {
      // ONE call returns the item metadata and its short-lived pre-authenticated address (@microsoft.graph.downloadUrl), so the address belongs to exactly the metadata that is compared. UNVERIFIED against the live service.
      if (versionId.startsWith(CUR)) {
        // The address and the revision evidence must come from ONE Microsoft response (the BoundAddress contract). Two supported request shapes are tried, each judged on its own single answer:
        // (A) $select that names the annotation, (B) the plain item response, which carries the annotation by default. If neither answer carries identity, revision, location evidence AND an address,
        // nothing is issued and the FIRST failure (the original one) is reported with its fixed reason code. Never a second request that is merely compared with the first.
        const shapes = [`?${SELECT},@microsoft.graph.downloadUrl`, ""];
        let original: CloudError | null = null;
        const soft = (reason: OpenReason, why: string) => new CloudError("unavailable", why, reason);
        for (const q of shapes) {
          let res: Response;
          try { res = await call("GET", `${drive}/items/${encodeURIComponent(itemId)}${q}`); }
          catch (e) {
            // a network failure keeps its own fixed reason; on the SECOND request the ORIGINAL failure is the one reported. Refusal and throttling keep their kinds.
            if (e instanceof CloudError && (e.kind === "timeout" || e.kind === "unavailable")) { if (original) throw original; throw new CloudError(e.kind, "the address request failed", "address_request_failed"); }
            throw e;
          }
          if (res.status === 404) throw new CloudError("not_found", "item");
          if (!res.ok) { original ??= soft(res.status >= 500 ? "metadata_error_5xx" : "metadata_refused_4xx", "the item could not be read"); continue; }
          const j = (await res.json().catch(() => null)) as Record<string, any> | null;
          if (!j || typeof j !== "object" || Array.isArray(j)) { original ??= soft("metadata_unreadable", "the item could not be read"); continue; }
          // 1. EXPLICIT contradictions are judged first, on whatever the answer does say, and are never retried or masked by missing fields.
          if (j.id !== undefined && j.id !== itemId) throw soft("metadata_mismatch", "the service answered with a different item");
          if (j.parentReference?.driveId !== undefined && j.parentReference.driveId !== deps.driveId) throw soft("metadata_mismatch", "the item is in a different library");
          if (j.folder || j.remoteItem) throw new CloudError("not_found", "item");
          if (j.cTag !== undefined && `${CUR}${j.cTag}` !== versionId) throw new CloudError("conflict", "the file is no longer the recorded revision");
          const to = j["@microsoft.graph.downloadUrl"] ?? j["@content.downloadUrl"];
          if (to !== undefined && to !== "" && (typeof to !== "string" || !isAllowedMicrosoftAddress(to))) throw soft("address_untrusted", "refused a link that does not point at Microsoft");
          // 2. Only then is a MISSING piece of evidence a reason to try the other supported shape. The drive identity must be stated by this very answer: it is never filled in from configuration.
          const complete = typeof j.id === "string" && typeof j.cTag === "string" && j.cTag !== "" && typeof j.eTag === "string" && typeof j.size === "number" && typeof j.parentReference?.id === "string"
            && typeof j.parentReference?.driveId === "string" && j.file !== null && typeof j.file === "object";
          if (!complete) { original ??= soft("metadata_incomplete", "the item answer is missing identity or revision evidence"); continue; }
          if (typeof to !== "string" || to === "") { original ??= soft("no_address", "the answer carried no address"); continue; }
          const item = toItem(j);
          if (item.versionId !== versionId) throw new CloudError("conflict", "the file is no longer the recorded revision");
          return { address: guardUrl(to), expiresAt: null, item };
        }
        throw original ?? new CloudError("unavailable", "no address", "no_address");
      }
      const item = await this.getItem(itemId);
      if (!item || item.isFolder || item.isShortcut) throw new CloudError("not_found", "item");
      const a = await this.downloadAddress(itemId, versionId);                               // a real earlier version has its own content address
      return { ...a, item };
    },
    async permissionsView(itemId): Promise<PermissionsView> {
      // A failed request, a timeout, a refusal or an unreadable body is NOT the same as an empty list: it is `readable:false`. A listing that worked is still never `complete` here: the app
      // sees only the permissions it is shown (inheritedFrom is omitted in SharePoint libraries and some grants are hidden from a non-owner).
      try {
        const entries: PermissionEntry[] = [];
        let url: string | null = `${drive}/items/${encodeURIComponent(itemId)}/permissions`;
        for (let page = 0; url; page++) {
          if (page >= MAX_PERMISSION_PAGES) return { readable: false, complete: false, entries: [] };
          const res: Response = await call("GET", url);
          if (!res.ok) return { readable: false, complete: false, entries: [] };
          const j = (await res.json()) as { value?: unknown; "@odata.nextLink"?: string };
          if (!Array.isArray(j.value)) return { readable: false, complete: false, entries: [] };
          for (const g of j.value as Record<string, any>[]) entries.push(...permissionEntries(g));
          url = j["@odata.nextLink"] ? guardUrl(j["@odata.nextLink"]) : null;
        }
        return { readable: true, complete: false, entries };
      } catch { return { readable: false, complete: false, entries: [] }; }
    },
    async getCopyStatus(handle): Promise<CopyStatus> {
      const res = await call("GET", guardUrl(handle.monitor), { auth: false });                 // the monitor URL is pre-authorised; the app token is not sent to it
      if (res.status === 303 || res.status === 200) {
        const j = await res.json().catch(() => ({} as Record<string, any>));
        if (j.status === "failed") return { state: "failed" };
        const fromLocation = /\/items\/([^/?#]+)/.exec(res.headers.get("Location") ?? "")?.[1];       // a 303 names the new item in its Location when the body does not
        const resultId = j.resourceId ? String(j.resourceId) : fromLocation ? decodeURIComponent(fromLocation) : undefined;
        if (j.status === "completed" || res.status === 303) return { state: "completed", resultItemId: resultId };
        return { state: "pending" };
      }
      // Only Microsoft's explicit terminal answer (status "failed" in the monitor body) is a failure. Any other answer (500/502/504, 404, 400, an unreadable reply) says nothing about whether the accepted copy
      // will finish, so it is "pending" (unknown): the attempt, its grace period and "Check again" stay. Throttling and network errors already throw from call() and are treated as unknown by the caller.
      return { state: "pending" };
    },
    async readVersion(itemId, versionId, maxBytes) {
      const pinned = versionId.startsWith(CUR);
      const still = async () => { const now = await this.getItem(itemId); if (!now || now.versionId !== versionId) throw new CloudError("conflict", "the chosen version is no longer the current one"); };
      if (pinned) await still();                                                             // metadata checked BEFORE the read ...
      const route = pinned ? `${drive}/items/${encodeURIComponent(itemId)}/content` : `${drive}/items/${encodeURIComponent(itemId)}/versions/${encodeURIComponent(versionId)}/content`;
      const out = await readBounded(await follow(route), maxBytes);
      if (pinned) await still();                                                             // ... and AFTER it: an edit during the read means the bytes cannot be vouched for
      return out;
    },
    /**
     * Can the OS PROVE that this exact item (a folder or the copy itself) is closed to everyone except the app and plain readers? Graph cannot say who inherits what in a SharePoint
     * library (inheritedFrom is omitted there) and lists only the permissions visible to the app, so a name, a position under the protected root, or an empty list proves nothing.
     * (Historical wording, kept for the refusal rules below; the live adapter no longer returns "restricted": see the end of the function.) A refusal ("inherited") needs one of these on the item's OWN permission list: it was read completely (bounded paging, no unread page), every entry names who it is for, there is
     * no sharing link, no application other than ours, no person or group with more than read, the app itself holds a write role (so the list really is the item's), and nothing is
     * reported as inherited from outside the protected root. Anything else is "inherited" (a way in exists) or "unknown" (cannot prove): both keep submission and approval unavailable.
     */
    async protectionOf(itemId) {
      try {
        const grants: Record<string, any>[] = [];
        let url: string | null = `${drive}/items/${encodeURIComponent(itemId)}/permissions`;
        for (let page = 0; url; page++) {
          if (page >= MAX_PERMISSION_PAGES) return "unknown";                              // more pages than we read: incomplete, never "restricted"
          const res = await call("GET", url);
          if (!res.ok) return "unknown";                                                    // the app may not be allowed to read permissions: cannot prove
          const j = (await res.json()) as { value?: Record<string, any>[]; "@odata.nextLink"?: string };
          grants.push(...(j.value ?? []));
          url = j["@odata.nextLink"] ? guardUrl(j["@odata.nextLink"]) : null;
        }
        if (!deps.protectedRootId || !deps.clientId || grants.length === 0) return "unknown";
        let appWrites = false;
        for (const g of grants) {
          const roles: string[] = Array.isArray(g.roles) ? g.roles : [];
          if (g.link) { if (g.link.scope === "existingAccess") continue; return "inherited"; }       // a sharing link is a way in the OS did not create; an existingAccess link only repeats access that already exists (no new reader), so it is neither a way in nor proof
          const apps = [g.grantedToV2?.application, g.grantedTo?.application, ...(g.grantedToIdentitiesV2 ?? []).map((x: any) => x?.application)].filter(Boolean);
          const people = [g.grantedToV2?.user, g.grantedToV2?.group, g.grantedToV2?.siteUser, g.grantedToV2?.siteGroup, g.grantedTo?.user, ...(g.grantedToIdentitiesV2 ?? []).flatMap((x: any) => [x?.user, x?.group, x?.siteUser, x?.siteGroup])].filter(Boolean);
          if (apps.length === 0 && people.length === 0) return "unknown";                   // an entry that does not say who it is for cannot be judged
          if (roles.length === 0) return "unknown";
          if (g.inheritedFrom?.id && g.inheritedFrom.id !== deps.protectedRootId) return "inherited";   // inherited from the project or library: ordinary staff access
          if (apps.some((a: any) => a.id !== deps.clientId)) return "inherited";            // an unexpected application
          if (apps.length > 0 && people.length > 0) return "unknown";                        // a mixed application and person grant cannot be judged entry by entry
          if (apps.length > 0) { if (roles.some((r) => r === "write" || r === "owner")) appWrites = true; continue; }
          if (roles.some((r) => r !== "read")) return "inherited";                          // a person or group may only read: no view-plus-edit, no delete
          if (!people.every((x: any) => typeof x.id === "string" && (deps.readerIds ?? []).includes(x.id))) return "unknown";   // a reader nobody named as the expected audience (reviewers) is unexpected: not proof
        }
        // NOTHING THE LIVE ADAPTER CAN READ PROVES RESTRICTED ACCESS. The list is only what THIS caller is shown (a non-owner sees the applicable sharing permissions only, and a SharePoint
        // library omits inheritedFrom), so "the app plus every expected reader, read-only, no link" is still compatible with a hidden grant, an extra editor or inherited access. Paging,
        // seeing all expected readers or an empty reader list cannot show completeness. The live adapter therefore REFUTES ("inherited") but never PROVES: it answers "unknown" and real
        // protected submission and approval stay unavailable until the owner records an independent, reviewed way to show completeness. The positive path exists only in the local
        // simulation (fake.ts). Unverified on a real tenant; no permission is widened and there is no manual override.
        return "unknown";
      } catch { return "unknown"; }
    },
  };
  function permissionEntries(g: Record<string, any>): PermissionEntry[] {
    const roles: string[] = Array.isArray(g.roles) ? g.roles.map(String) : [];
    const inheritedFromId = typeof g.inheritedFrom?.id === "string" ? g.inheritedFrom.id : undefined;
    const permissionId = typeof g.id === "string" ? g.id : undefined;
    const str = (v: unknown) => (typeof v === "string" && v ? v : undefined);
    const mk = (kind: PermissionEntry["kind"], id: unknown, source: "v2" | "legacy", extra: Partial<PermissionEntry> = {}): PermissionEntry =>
      ({ kind, ...(typeof id === "string" && id ? { id } : {}), roles, source, ...(permissionId ? { permissionId } : {}), ...(inheritedFromId ? { inheritedFromId } : {}), ...extra });
    const out: PermissionEntry[] = [];
    if (g.link) {
      // A sharing link is one entry. Whoever a link is addressed to (grantedToIdentities*: users, groups, site users) is a RECIPIENT of the link, never a new independent grant, so those are
      // not counted. But a grant that sits in the same permission on its own account (grantedToV2 / grantedTo) or an application anywhere in it is an independent grant: it is read and
      // judged exactly like any other, so a harmless existing-access link can never hide a contradictory one beside it.
      out.push(mk("link", undefined, "v2", { ...(str(g.link.scope) ? { linkScope: str(g.link.scope) } : {}), ...(str(g.link.type) ? { linkType: str(g.link.type) } : {}) }));
      const own = [g.grantedToV2, g.grantedTo].filter(Boolean) as Record<string, any>[];
      const apps = [...(Array.isArray(g.grantedToIdentitiesV2) ? g.grantedToIdentitiesV2 : []), ...(Array.isArray(g.grantedToIdentities) ? g.grantedToIdentities : [])].filter((x: any) => x?.application) as Record<string, any>[];
      for (const x of [...own, ...apps]) {
        const legacyOnly = x === g.grantedTo;
        const src = legacyOnly ? "legacy" : "v2";
        if (x.application) out.push(mk("application", x.application.id, src));
        if (x.user) out.push(mk("user", x.user.id, src));
        if (x.siteUser && !legacyOnly) out.push(mk("siteUser", x.siteUser.id, src));
        if (x.group) out.push(mk("group", x.group.id, src));
        if (x.siteGroup && !legacyOnly) out.push(mk("siteGroup", x.siteGroup.id, src));
      }
      return out;
    }
    const v2 = [g.grantedToV2, ...(Array.isArray(g.grantedToIdentitiesV2) ? g.grantedToIdentitiesV2 : [])].filter(Boolean) as Record<string, any>[];
    const legacy = [g.grantedTo, ...(Array.isArray(g.grantedToIdentities) ? g.grantedToIdentities : [])].filter(Boolean) as Record<string, any>[];
    // Only identifiers are read (never a display name, email or login name), and the two namespaces stay apart: directory ids (user, group) and site-local ids (siteUser, siteGroup).
    for (const x of v2) {
      if (x.application) out.push(mk("application", x.application.id, "v2"));
      if (x.user) out.push(mk("user", x.user.id, "v2"));
      if (x.siteUser) out.push(mk("siteUser", x.siteUser.id, "v2"));
      if (x.group) out.push(mk("group", x.group.id, "v2"));
      if (x.siteGroup) out.push(mk("siteGroup", x.siteGroup.id, "v2"));
    }
    for (const x of legacy) {
      if (x.application) out.push(mk("application", x.application.id, "legacy"));
      if (x.user) out.push(mk("user", x.user.id, "legacy"));
      if (x.group) out.push(mk("group", x.group.id, "legacy"));
    }
    return out.length ? out : [mk("unknown", undefined, "v2")];
  }
  async function follow(route: string): Promise<Response> {
    let res = await call("GET", route);
    for (let hop = 0; res.status >= 300 && res.status < 400; hop++) {                       // the content URL is pre-authorised: follow it by hand, only to a Microsoft host, without the app token
      const to = res.headers.get("Location");
      if (!to || hop >= MAX_HOPS) throw new CloudError("unavailable", "could not follow the download");
      res = await call("GET", guardUrl(to));
    }
    if (res.status === 404) throw new CloudError("not_found", "version");
    if (!res.ok) throw new CloudError("unavailable", `could not read the version (${res.status})`);
    return res;
  }
  async function readBounded(res: Response, maxBytes: number): Promise<Uint8Array> {
      const declared = Number(res.headers.get("Content-Length") ?? 0);
      if (declared > maxBytes) { await res.body?.cancel().catch(() => undefined); throw new CloudError("too_large", "larger than the pilot verifies"); }
      if (!res.body) { const b = new Uint8Array(await res.arrayBuffer()); if (b.length > maxBytes) throw new CloudError("too_large", "larger than the pilot verifies"); return b; }
      const reader = res.body.getReader();                                                   // bounded: stops as soon as the limit is passed, even with no length header
      const chunks: Uint8Array[] = []; let total = 0;
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        total += value.length;
        if (total > maxBytes) { await reader.cancel().catch(() => undefined); throw new CloudError("too_large", "larger than the pilot verifies"); }
        chunks.push(value);
      }
      const out = new Uint8Array(total); let at = 0;
      for (const c of chunks) { out.set(c, at); at += c.length; }
      return out;
  }
}
