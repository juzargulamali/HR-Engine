"use client";
import { useEffect, useRef, useState } from "react";
import { EvidencePanel } from "@/components/projects/deliverables/evidence-panel";

/**
 * The evidence of an EARLIER version, inside the "Version history" disclosure. Each panel reads its own status, so mounting 50 of them on page load cost 50 requests for versions nobody
 * opened. The panel is mounted only once the disclosure around it is open (nothing is hidden: opening it shows the evidence as before).
 */
export function DeferredEvidence({ projectId, versionId }: { projectId: string; versionId: string }) {
  const ref = useRef<HTMLSpanElement>(null);
  const [open, setOpen] = useState(false);
  useEffect(() => {
    const d = ref.current?.closest("details"); if (!d) { setOpen(true); return; }          // not inside a disclosure: nothing to wait for
    if (d.open) setOpen(true);
    const on = () => { if (d.open) setOpen(true); };
    d.addEventListener("toggle", on); return () => d.removeEventListener("toggle", on);
  }, []);
  return <span ref={ref}>{open ? <EvidencePanel projectId={projectId} versionId={versionId} canRecheck={false} /> : null}</span>;
}
