// Browser-side direct upload to a Microsoft upload session. No React, no server round trip for bytes: the file is cut with Blob.slice and each slice is PUT straight to the session
// address the server created. The address is a temporary pre-authenticated secret: it is never put in an error, a log line or a header other than the request target, and no
// Authorization header is ever sent. Memory is bounded to ONE slice (the whole file is never read). Unverified against a real tenant (see fake.ts for the local protocol model).

export const SLICE_UNIT_BYTES = 320 * 1024;                  // slices must be multiples of 320 KiB (all but the last)
export const DEFAULT_SLICE_BYTES = 25 * SLICE_UNIT_BYTES;    // 8,192,000 bytes

export type UploadSessionRef = { address: string; expiresAt?: string | null };
export type UploadableFile = Blob & { name: string; size: number };
export type UploadErrorKind = "name_conflict" | "expired" | "cancelled" | "network" | "refused" | "unconfirmed";
export class UploadError extends Error {
  /** `confirmed` (name_conflict only): Microsoft's reply itself said nameAlreadyExists. Ordinary recovery treats any 409 as a name clash; a diagnostic pass needs the confirmation. */
  constructor(public kind: UploadErrorKind, message: string, public confirmed = false) { super(message); this.name = "UploadError"; }
}
/** The completion receipt. `ctag`/`etag` are the content/entity tags Microsoft reported for the revision that finished; the server compares a fresh read with them (null = not reported, which proves nothing). */
export type UploadedItem = { id: string; name: string; size: number; etag?: string | null; ctag?: string | null };
export type UploadOptions = {
  onProgress?: (sentBytes: number, totalBytes: number) => void;
  signal?: AbortSignal;
  fetchImpl?: typeof fetch;
  sliceBytes?: number;
  /** Ask the session which range it expects before sending anything (continuing an earlier attempt with the same file). */
  resume?: boolean;
  /** Consecutive failures tolerated per slice before giving up (default 5). */
  maxRetries?: number;
  /** Backoff pause; injectable so tests do not wait. Default: 500 ms doubling, capped at 8 s. */
  sleep?: (ms: number, signal?: AbortSignal) => Promise<void>;
};

const MSG = {
  conflict: "A file with this name already exists in the folder. Upload it as a new name, or open the existing file.",
  conflictUnconfirmed: "Microsoft refused the upload because of a conflict it did not explain, so this may not be a duplicate name. Nothing was replaced. Check the folder, then try again.",
  expired: "The upload expired before it finished. Start the upload again.",
  cancelled: "The upload was cancelled.",
  network: "The upload was interrupted and could not be continued. Check the connection and try again.",
  refused: "Microsoft refused this upload. Try again, or use the OneDrive app for very large files and then select the file here.",
  unconfirmed: "The upload may have finished, but the answer was lost. Open the folder and check before uploading again.",
  empty: "This file is empty, so it cannot be uploaded.",
} as const;

const defaultSleep = (ms: number, signal?: AbortSignal) => new Promise<void>((resolve, reject) => {
  const t = setTimeout(() => { signal?.removeEventListener("abort", onAbort); resolve(); }, ms);
  const onAbort = () => { clearTimeout(t); reject(new UploadError("cancelled", MSG.cancelled)); };
  if (signal?.aborted) { onAbort(); return; }
  signal?.addEventListener("abort", onAbort, { once: true });
});

/** First byte the session expects next, from a `nextExpectedRanges` entry such as "8192000-" or "8192000-9999999". */
export function parseExpectedStart(json: unknown): number | null {
  const r = (json as { nextExpectedRanges?: unknown } | null)?.nextExpectedRanges;
  if (!Array.isArray(r) || typeof r[0] !== "string") return null;
  const m = /^(\d+)-/.exec(r[0]);
  return m ? Number(m[1]) : null;
}

type Outcome = { kind: "done"; item: UploadedItem } | { kind: "next"; start: number | null } | { kind: "conflict"; confirmed: boolean } | { kind: "gone" } | { kind: "resync" } | { kind: "retry" } | { kind: "refused" };

export async function uploadFileToSession(file: UploadableFile, session: UploadSessionRef, opts: UploadOptions = {}): Promise<UploadedItem> {
  const f = opts.fetchImpl ?? fetch;
  const total = file.size;
  if (!(total > 0)) throw new UploadError("refused", MSG.empty);
  const unit = Math.floor((opts.sliceBytes ?? DEFAULT_SLICE_BYTES) / SLICE_UNIT_BYTES) * SLICE_UNIT_BYTES;
  if (unit < SLICE_UNIT_BYTES) throw new UploadError("refused", MSG.refused);
  const maxRetries = opts.maxRetries ?? 5;
  const sleep = opts.sleep ?? defaultSleep;
  const { signal } = opts;

  const cancelled = async (): Promise<never> => {
    try { await f(session.address, { method: "DELETE" }); } catch { /* best effort: the session also expires by itself */ }   // no signal: the DELETE must still go out
    throw new UploadError("cancelled", MSG.cancelled);
  };
  const guard = async <T>(run: () => Promise<T>): Promise<T> => {
    if (signal?.aborted) return cancelled();
    try { return await run(); }
    catch (e) { if (signal?.aborted && !(e instanceof UploadError && e.kind === "cancelled")) return cancelled(); throw e; }
  };

  const asJson = async (res: Response): Promise<unknown> => { try { return await res.json(); } catch { return null; } };
  const expected = async (): Promise<{ start: number | null; gone: boolean } | "failed"> => {
    try {
      const res = await f(session.address, { method: "GET", signal });
      if (res.status === 404 || res.status === 410) return { start: null, gone: true };
      if (!res.ok) return "failed";
      return { start: parseExpectedStart(await asJson(res)), gone: false };
    } catch { if (signal?.aborted) return cancelled(); return "failed"; }
  };

  let offset = 0;
  let sent = 0;
  if (opts.resume) {
    const e = await guard(expected);
    if (e === "failed") throw new UploadError("network", MSG.network);
    if (e.gone) throw new UploadError("expired", MSG.expired);
    if (e.start !== null && e.start < total) { offset = e.start; sent = offset; }
  }
  let failures = 0; let resyncs = 0; let lostFinal = false;
  while (offset < total) {
    if (signal?.aborted) return cancelled();
    const end = Math.min(offset + unit, total);
    const final = end === total;
    const body = file.slice(offset, end);                                                     // one slice in memory at a time
    let out: Outcome;
    try {
      const res = await f(session.address, { method: "PUT", headers: { "Content-Range": `bytes ${offset}-${end - 1}/${total}` }, body, signal });
      if (res.status === 200 || res.status === 201) {
        const j = (await asJson(res)) as Record<string, unknown> | null;
        out = final && j && typeof j.id === "string" ? { kind: "done", item: { id: j.id, name: String(j.name ?? file.name), size: Number(j.size ?? total), etag: typeof j.eTag === "string" ? j.eTag : null, ctag: typeof j.cTag === "string" ? j.cTag : null } } : { kind: "refused" };
      }
      else if (res.status === 202) out = { kind: "next", start: parseExpectedStart(await asJson(res)) };
      else if (res.status === 409) { const j = (await asJson(res)) as { error?: { code?: unknown; innerError?: { code?: unknown } } } | null; out = { kind: "conflict", confirmed: /^nameAlreadyExists$/i.test(String(j?.error?.innerError?.code ?? j?.error?.code ?? "")) }; }
      else if (res.status === 404 || res.status === 410) out = { kind: "gone" };
      else if (res.status === 416) out = { kind: "resync" };
      else if (res.status === 429 || res.status >= 500) out = { kind: "retry" };
      else out = { kind: "refused" };
    } catch {
      if (signal?.aborted) return cancelled();
      out = { kind: "resync" };                                                               // a network failure: the slice may or may not have landed, so ask the session
      if (final) lostFinal = true;
      failures += 1;
      if (failures > maxRetries) throw new UploadError("network", MSG.network);
      await guard(() => sleep(Math.min(500 * 2 ** (failures - 1), 8000), signal));
    }
    switch (out.kind) {
      case "done": opts.onProgress?.(total, total); return out.item;
      case "conflict": throw new UploadError("name_conflict", out.confirmed ? MSG.conflict : MSG.conflictUnconfirmed, out.confirmed);
      case "gone": throw new UploadError(lostFinal ? "unconfirmed" : "expired", lostFinal ? MSG.unconfirmed : MSG.expired);
      case "refused": throw new UploadError("refused", MSG.refused);
      case "next": {
        failures = 0; lostFinal = false;
        const next = out.start ?? end;
        if (next > total) throw new UploadError("refused", MSG.refused);
        if (next !== end) { resyncs += 1; if (resyncs > 10) throw new UploadError("refused", MSG.refused); }
        offset = next; sent = next; opts.onProgress?.(sent, total);
        break;
      }
      case "retry": {
        failures += 1;
        if (failures > maxRetries) throw new UploadError("network", MSG.network);
        await guard(() => sleep(Math.min(500 * 2 ** (failures - 1), 8000), signal));
        break;
      }
      case "resync": {
        resyncs += 1; if (resyncs > 20) throw new UploadError("network", MSG.network);
        const e = await guard(expected);
        if (e === "failed") { failures += 1; if (failures > maxRetries) throw new UploadError("network", MSG.network); await guard(() => sleep(Math.min(500 * 2 ** (failures - 1), 8000), signal)); break; }
        if (e.gone) throw new UploadError(lostFinal ? "unconfirmed" : "expired", lostFinal ? MSG.unconfirmed : MSG.expired);
        if (e.start !== null && e.start <= total) { offset = e.start; sent = e.start; opts.onProgress?.(sent, total); }
        break;
      }
    }
  }
  // Every byte was accepted but no final item answer arrived (the session said it expects nothing more): the outcome is unknown, never "done".
  throw new UploadError("unconfirmed", MSG.unconfirmed);
}

/** Cancel an upload session from outside a running upload (for example after the page's cancel button when no upload call is active). Best effort. */
export async function cancelUploadSession(session: UploadSessionRef, fetchImpl: typeof fetch = fetch): Promise<void> {
  try { await fetchImpl(session.address, { method: "DELETE" }); } catch { /* the session expires by itself */ }
}
