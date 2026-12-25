"use client";

import { useEffect, useRef, useState } from "react";
import { cancelUploadSession, parseExpectedStart, uploadFileToSession, UploadError } from "@/lib/m365/upload-client";
import { DIAG_FILE, DIAG_SIZE, DIAG_SLICE, diagnosticBytes, sameBytes } from "@/lib/m365/diagnostic-payload";
import type { DiagReport } from "@/lib/m365/diagnostic";
import {
  diagnosticCheckCopy, diagnosticCleanupGuidance, diagnosticCopy, diagnosticDownloadAddress, diagnosticPermissions, diagnosticReadRevision, diagnosticStartDuplicate,
  diagnosticStartUpload, diagnosticVerifyDuplicate, diagnosticVerifyUpload, getDiagnosticAvailable,
} from "@/lib/actions/m365Diagnostic";

// TEMPORARY founder-only Microsoft capability diagnostic panel. Renders NOTHING unless the server says the diagnostic is available (Production, M365_DIAGNOSTIC=1, pilot, active
// founder, the approved fictional enquiry). Results live in this component's state only: never stored, never logged. Upload addresses and download addresses are used once and dropped.
// NOT RUN against anything real (Unverified). Removal plan: docs/enginious-os/modules/m365-capability-diagnostic-removal.md
type Line = DiagReport | { step: string; pass: boolean; reason: string; sizes?: DiagReport["sizes"]; inconclusive?: boolean };
const verdict = (l: Line) => (l.inconclusive ? "INCONCLUSIVE" : l.pass ? "PASS" : "FAIL");

export function M365DiagnosticPanel({ opportunityId }: { opportunityId: string }) {
  const [available, setAvailable] = useState(false);
  const [lines, setLines] = useState<Line[]>([]);
  const [busy, setBusy] = useState(false);
  const [cleanup, setCleanup] = useState<string[] | null>(null);
  const session = useRef<{ address: string; expiresAt: string | null } | null>(null);
  useEffect(() => { let live = true; getDiagnosticAvailable(opportunityId).then((a) => { if (live) setAvailable(a); }).catch(() => undefined); return () => { live = false; }; }, [opportunityId]);
  if (!available) return null;

  const add = (l: Line) => setLines((x) => [...x, l]);
  const go = async (f: () => Promise<void>) => { setBusy(true); try { await f(); } catch { add({ step: "error", pass: false, reason: "The step could not run. Nothing was stored." }); } finally { setBusy(false); } };
  const server = async (r: { ok: boolean; message?: string; report?: DiagReport }) => { if (r.ok && r.report) add(r.report); else add({ step: "refused", pass: false, reason: r.message ?? "Not available." }); return r.ok ? r.report : undefined; };
  const file = () => new File([diagnosticBytes() as BlobPart], DIAG_FILE, { type: "application/octet-stream" });

  // (1) session, then (2) the browser's direct upload with a deliberately lost reply after slice 1, so the client must ask the session what it expects (the resume check).
  const upload = () => go(async () => {
    const r = await diagnosticStartUpload(opportunityId); await server(r);
    if (!r.ok || !r.session || !r.report.pass) return;
    session.current = r.session;
    let gets = 0; let resumeFrom: number | null = null; let dropped = false;
    const spy: typeof fetch = async (input, init) => {
      const m = (init?.method ?? "GET").toUpperCase();
      const res = await fetch(input, init);
      if (m === "GET") { gets += 1; try { resumeFrom = parseExpectedStart(await res.clone().json()); } catch { /* unreadable */ } }
      if (m === "PUT" && !dropped && /^bytes 0-/.test(String((init?.headers as Record<string, string> | undefined)?.["Content-Range"] ?? ""))) { dropped = true; throw new TypeError("simulated lost reply"); }
      return res;
    };
    try {
      const it = await uploadFileToSession(file(), r.session, { fetchImpl: spy, sliceBytes: DIAG_SLICE });
      add({ step: "upload", pass: it.size === DIAG_SIZE, reason: "The browser sent the file directly in two slices.", sizes: { expected: DIAG_SIZE, actual: it.size } });
      add({ step: "resume", pass: gets > 0 && resumeFrom === DIAG_SLICE, reason: gets > 0 && resumeFrom === DIAG_SLICE ? "After a lost reply the session reported the next expected byte and the upload continued from it." : "The session did not report the expected position after a lost reply." });
    } catch (e) { add({ step: "upload", pass: false, reason: e instanceof UploadError ? e.message : "The upload failed." }); await cancelUploadSession(r.session).catch(() => undefined); }
    finally { session.current = null; }
  });
  // (3) duplicate name: second session; the browser's FINAL PUT must be refused; then the server checks nothing changed.
  const duplicate = () => go(async () => {
    const r = await diagnosticStartDuplicate(opportunityId); await server(r);
    // The server's baseline of the ORIGINAL item (id, parent, revision, eTag, cTag, size, created time) is handed back for the check afterwards; without it the check is inconclusive, never a pass.
    if (!r.ok || !r.session || !r.report.pass) return;
    const baseline = r.baseline;
    let refused = false;
    try { await uploadFileToSession(file(), r.session, { sliceBytes: DIAG_SLICE }); } catch (e) { refused = e instanceof UploadError && e.kind === "name_conflict" && e.confirmed === true; if (!refused) await cancelUploadSession(r.session).catch(() => undefined); }
    await server(await diagnosticVerifyDuplicate(opportunityId, refused, baseline));
  });
  // (6) download address, then every byte compared in the browser (and a SHA-256 of both, computed here). Only pass/fail and sizes are reported.
  const download = () => go(async () => {
    const seed = diagnosticBytes();
    const seedHash = await digest(seed);
    for (const which of ["source", "copy"] as const) {
      const r = await diagnosticDownloadAddress(opportunityId, which);
      if (!r.ok) { add({ step: "refused", pass: false, reason: r.message }); return; }
      if (!r.address) { add({ ...r.report, step: "download" }); continue; }
      try {
        const res = await fetch(r.address);                                                       // direct from Microsoft; the address is not kept or shown
        const got = new Uint8Array(await res.arrayBuffer());
        const same = res.ok && sameBytes(got, seed) && (await digest(got)) === seedHash;
        add({ step: `download (${which})`, pass: same, reason: same ? "Every byte matches the seed; the SHA-256 computed in the browser matches." : "The downloaded bytes differ from the seed, or the download failed.", sizes: { expected: seed.length, actual: got.length } });
      } catch { add({ step: `download (${which})`, pass: false, reason: "The browser could not download from the temporary address." }); }
    }
  });
  return (
    <section aria-label="Microsoft capability diagnostic" className="rounded-lg border border-amber-300 bg-amber-50 p-4 text-sm">
      <h3 className="font-semibold">Microsoft capability diagnostic (temporary, founder only)</h3>
      <p className="text-xs text-slate-700">Works only in the fixed test folders of this fictional enquiry. Nothing here is saved; the report disappears when you leave. Not run against Microsoft yet. &ldquo;Inconclusive&rdquo; means the evidence needed to judge was not visible to the app; it is neither a pass nor a failure of the test. Nothing here deletes anything; cleanup guidance names only the two disposable test files.</p>
      <ol className="mt-3 flex flex-wrap gap-2">
        <li><button type="button" disabled={busy} onClick={upload} className="rounded border px-2 py-1">1-2. Upload and resume check</button></li>
        <li><button type="button" disabled={busy} onClick={() => go(async () => { await server(await diagnosticVerifyUpload(opportunityId)); })} className="rounded border px-2 py-1">3. Check uploaded file</button></li>
        <li><button type="button" disabled={busy} onClick={duplicate} className="rounded border px-2 py-1">4. Duplicate-name test</button></li>
        <li><button type="button" disabled={busy} onClick={() => go(async () => { await server(await diagnosticCopy(opportunityId)); })} className="rounded border px-2 py-1">5. Copy to Protected-like folder</button></li>
        <li><button type="button" disabled={busy} onClick={() => go(async () => { await server(await diagnosticCheckCopy(opportunityId)); })} className="rounded border px-2 py-1">Check again</button></li>
        <li><button type="button" disabled={busy} onClick={() => go(async () => { await server(await diagnosticReadRevision(opportunityId)); })} className="rounded border px-2 py-1">6. Read revision details</button></li>
        <li><button type="button" disabled={busy} onClick={download} className="rounded border px-2 py-1">7. Download and compare bytes</button></li>
        <li><button type="button" disabled={busy} onClick={() => go(async () => { await server(await diagnosticPermissions(opportunityId)); })} className="rounded border px-2 py-1">8. Permission visibility</button></li>
        <li><button type="button" disabled={busy} onClick={() => go(async () => { const r = await diagnosticCleanupGuidance(opportunityId); if (r.ok) setCleanup(r.lines); else add({ step: "refused", pass: false, reason: r.message }); })} className="rounded border px-2 py-1">9. Cleanup guidance</button></li>
      </ol>
      <ul className="mt-3 space-y-1" aria-live="polite">
        {lines.map((l, i) => (<li key={i}><strong data-testid="diag-verdict">{verdict(l)}</strong> {l.step}: {l.reason}{l.sizes ? ` (expected ${l.sizes.expected ?? "-"} bytes, got ${l.sizes.actual ?? "-"})` : ""}</li>))}
      </ul>
      {cleanup ? <div className="mt-3 text-xs">{cleanup.map((t, i) => <p key={i}>{t}</p>)}</div> : null}
    </section>
  );
}

async function digest(b: Uint8Array): Promise<string> {
  const h = new Uint8Array(await crypto.subtle.digest("SHA-256", b as BufferSource));
  return Array.from(h, (x) => x.toString(16).padStart(2, "0")).join("");
}
