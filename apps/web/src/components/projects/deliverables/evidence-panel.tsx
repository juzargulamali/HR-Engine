"use client";

import { useEffect, useState, useTransition } from "react";
import { Button } from "@/components/ui/button";
import { getEvidenceView, getSubmittedCopyAddress, recheckEvidence, type EvidenceView } from "@/lib/actions/fileWorkspace";

// What the screen may say depends on HOW the evidence was made. A byte comparison and a stored review snapshot belong to the digest path only. The Microsoft-managed (metadata) path checks the recorded revision, size and
// location and says exactly that. When the kind (or the comparison) is not known, the screen claims neither: it says what is known and what could not be loaded.
const COMMON: Record<EvidenceView["state"], string> = {
  none: "", pending: "Evidence pending: the copy is not verified yet. This version cannot be approved.", verified: "",
  changed: "Changed: the protected copy no longer matches what was recorded when it was submitted. This version cannot be approved.", withdrawn: "Withdrawn: the protected copy is no longer available. This version cannot be approved.",
  unknown: "The evidence could not be loaded. Reload to try again.",
};
export function evidenceWords(v: Pick<EvidenceView, "state" | "kind">): string {
  if (v.state !== "verified") return COMMON[v.state];
  if (v.kind === "digest") return "Verified: the stored review file is byte for byte the file that was submitted.";
  if (v.kind === "metadata") return "Verified: the copy in the Protected folder has the same recorded revision and size, and is in the expected folder, as the file that was submitted. Microsoft holds the file; its contents were not compared byte by byte.";
  return "Verified, but how it was checked could not be loaded. This screen does not claim that the file contents were compared or that a copy was kept.";
}

/** Under a version in the deliverables register: only for a version submitted from a cloud working file. Absent for every other version. */
export function EvidencePanel({ projectId, versionId, canRecheck }: { projectId: string; versionId: string; canRecheck: boolean }) {
  const [v, setV] = useState<EvidenceView | null>(null);
  const [note, setNote] = useState<string | null>(null);
  const [pending, start] = useTransition();
  useEffect(() => { let live = true; getEvidenceView(versionId).then((r) => { if (live) setV(r); }).catch(() => { if (live) setV({ state: "unknown" }); }); return () => { live = false; }; }, [versionId]);
  if (!v || v.state === "none") return null;
  const meta = v.kind === "metadata";
  const fail = (m: string) => setNote(m);
  // The address is requested at the click, used at once and never shown or kept.
  const shown = (r: { notice?: string }) => { if (r.notice) setNote(r.notice); };
  const open = () => { setNote(null); const w = window.open("", "_blank"); getSubmittedCopyAddress(projectId, versionId).then((r) => { if (r.ok) { shown(r); if (w) { w.opener = null; w.location.href = r.address; } else window.location.href = r.address; } else { w?.close(); fail(r.message); } }).catch(() => { w?.close(); fail("The file could not be opened just now. Try again."); }); };
  const download = () => { setNote(null); getSubmittedCopyAddress(projectId, versionId).then((r) => { if (!r.ok) { fail(r.message); return; } const a = document.createElement("a"); a.href = r.address; a.download = r.name; shown(r); a.rel = "noopener noreferrer"; a.click(); }).catch(() => fail("The file could not be downloaded just now. Try again.")); };
  const recheck = () => start(async () => { const r = await recheckEvidence(projectId, versionId); setNote(r.message); setV(await getEvidenceView(versionId)); });
  return (
    <div className={`rounded-md border p-2 text-xs ${v.state === "verified" ? "border-emerald-300" : "border-amber-400"}`} data-testid={`evidence-${v.state}`} role="status">
      <p className="font-medium">{evidenceWords(v)}</p>
      {meta && v.canAct && v.state === "verified" ? (
        <p className="mt-1 flex flex-wrap items-center gap-2">
          <Button type="button" size="sm" variant="outline" onClick={open}>Open submitted file</Button>
          <Button type="button" size="sm" variant="outline" onClick={download}>Download</Button>
        </p>
      ) : null}
      {v.canAct && v.sha256 && v.kind === "digest" ? <p className="mt-0.5 text-muted-foreground">{v.sizeBytes} bytes, SHA-256 <span className="font-mono">{v.sha256.slice(0, 16)}…</span></p> : null}
      {v.canAct === false ? <p className="mt-0.5 text-muted-foreground">{v.detailsUnavailable ? "The details could not be loaded just now. The status above is unchanged." : "Microsoft is not available to you on this record, so the copy cannot be re-checked here."} {v.kind === "digest" ? "The stored review file stays available to open." : ""}</p> : null}
      {canRecheck && v.canAct && v.kind === "digest" ? <Button type="button" size="sm" variant="outline" className="mt-1" disabled={pending} onClick={recheck}>Check the protected copy again</Button> : null}
      {note ? <p className="mt-1" data-testid="evidence-note">{note}</p> : null}
    </div>
  );
}
