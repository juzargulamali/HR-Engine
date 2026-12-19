import { CloudError, type CloudFilePort, type CloudItem, type CloudVersion, type CopyHandle, type CopyStatus, type Page } from "./types";

// Microsoft Graph adapter. EVERY ENDPOINT AND BEHAVIOUR BELOW IS UNVERIFIED against the live service: the Microsoft documentation host was not reachable from the build
// environment and no tenant was used. The shapes follow the documented v1.0 driveItem / driveItemVersion resources and must be confirmed in the owner's later empty-test-site
// pilot (docs/enginious-os/modules/m365-files.md, "Assumptions and blockers"). Nothing here is constructed unless the integration is switched on (config.ts).
//
// Intended permission: Sites.Selected, granted by the owner to ONE test site only (application permission on a single-tenant app registration of its own). Calls are scoped to
// the one configured drive; there is no tenant-wide search, no sharing-link creation and no personal credential. A token is requested by a caller-supplied function and is
// never logged, stored or put in an error message; neither are temporary download URLs or upload sessions.

const GRAPH = "https://graph.microsoft.com/v1.0";
const MAX_PAGES = 50;                                                                       // bounded paging: a runaway or looping history is an error, not an endless read
const MAX_HOPS = 3;
const SAFE_HOST = /^(graph\.microsoft\.com|[a-z0-9-]+\.sharepoint\.com|[a-z0-9-]+-my\.sharepoint\.com)$/i;

export type GraphDeps = { driveId: string; getToken: () => Promise<string>; fetchImpl?: typeof fetch; timeoutMs?: number };

export function createGraphAdapter(deps: GraphDeps): CloudFilePort {
  const f = deps.fetchImpl ?? fetch;
  const drive = `${GRAPH}/drives/${encodeURIComponent(deps.driveId)}`;
  const guardUrl = (u: string) => {
    const url = new URL(u);                                                                // a continuation or monitor URL from the service is followed only if it is https on a Microsoft host
    if (url.protocol !== "https:" || !SAFE_HOST.test(url.hostname)) throw new CloudError("unavailable", "refused a link that does not point at Microsoft");
    return url.toString();
  };
  async function call(method: string, url: string, init: { body?: unknown; auth?: boolean; raw?: boolean } = {}): Promise<Response> {
    const headers: Record<string, string> = { Accept: "application/json" };
    if (init.auth !== false) headers.Authorization = `Bearer ${await deps.getToken()}`;
    if (init.body !== undefined) headers["Content-Type"] = "application/json";
    let res: Response;
    try { res = await f(url, { method, headers, body: init.body === undefined ? undefined : JSON.stringify(init.body), signal: AbortSignal.timeout(deps.timeoutMs ?? 15_000), redirect: init.raw ? "follow" : "manual" }); }
    catch (e) { throw new CloudError((e as Error).name === "TimeoutError" || (e as Error).name === "AbortError" ? "timeout" : "unavailable", "request failed"); }
    if (res.status === 429 || res.status === 503) throw new CloudError("throttled", "the service asked us to slow down");
    if (res.status === 401 || res.status === 403) throw new CloudError("forbidden", "the app is not allowed to do this");
    return res;
  }
  const toItem = (j: Record<string, any>): CloudItem => ({
    id: String(j.id), name: String(j.name ?? ""), parentId: j.parentReference?.id ?? null, isFolder: !!j.folder, isShortcut: !!j.remoteItem,
    driveId: String(j.parentReference?.driveId ?? deps.driveId), size: Number(j.size ?? 0), etag: j.eTag ?? null, contentTag: j.cTag ? String(j.cTag) : null, versionId: null, modifiedAt: j.lastModifiedDateTime ?? null,
  });
  const SELECT = "$select=id,name,size,eTag,cTag,file,folder,remoteItem,parentReference,lastModifiedDateTime";

  return {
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
    async getItem(itemId) {
      const res = await call("GET", `${drive}/items/${encodeURIComponent(itemId)}?${SELECT}`);
      if (res.status === 404) return null;
      if (!res.ok) throw new CloudError("unavailable", `could not read the item (${res.status})`);
      const item = toItem(await res.json());
      if (item.isFolder || item.isShortcut) return item;
      const versions = await this.listVersions(item.id);                                     // the first entry is the current version (UNVERIFIED ordering: confirm in the owner's test site)
      return { ...item, versionId: versions[0]?.id ?? null };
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
      const out: CloudVersion[] = [];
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
      // driveItem copy copies the item's CURRENT content. An exact older version cannot be copied this way, so the adapter refuses unless the chosen version is still current.
      const cur = await this.getItem(itemId);
      if (!cur) throw new CloudError("not_found", "item");
      if (cur.versionId !== versionId) throw new CloudError("conflict", "the chosen version is no longer the current one, so it cannot be copied exactly");
      const res = await call("POST", `${drive}/items/${encodeURIComponent(itemId)}/copy`, { body: { parentReference: { driveId: deps.driveId, id: destFolderId }, name: newName } });
      if (res.status === 409) throw new CloudError("conflict", "an item with that name already exists");
      const monitor = res.headers.get("Location");
      if (res.status !== 202 || !monitor) throw new CloudError("unavailable", `the copy was not accepted (${res.status})`);
      return { monitor: guardUrl(monitor) };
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
      if (res.status === 202) return { state: "pending" };
      return { state: "failed" };
    },
    async readVersion(itemId, versionId, maxBytes) {
      let res = await call("GET", `${drive}/items/${encodeURIComponent(itemId)}/versions/${encodeURIComponent(versionId)}/content`);
      for (let hop = 0; res.status >= 300 && res.status < 400; hop++) {                       // the content URL is pre-authorised: follow it by hand, only to a Microsoft host, without the app token
        const to = res.headers.get("Location");
        if (!to || hop >= MAX_HOPS) throw new CloudError("unavailable", "could not follow the download");
        res = await call("GET", guardUrl(to), { auth: false });
      }
      if (res.status === 404) throw new CloudError("not_found", "version");
      if (!res.ok) throw new CloudError("unavailable", `could not read the version (${res.status})`);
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
    },
  };
}
