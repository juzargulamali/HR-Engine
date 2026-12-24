"use client";

import { useState, useTransition } from "react";
import { Button } from "@/components/ui/button";
import { openEnquiryMicrosoftFile, openEnquiryMicrosoftFolder } from "@/lib/actions/crmCloudFiles";

/** Use a temporary address the moment it is issued (opened or downloaded); it is never shown, stored or kept. The tab is opened inside the click so it is not blocked. */
function useAddressAction(fileId: string) {
  const [pending, start] = useTransition(); const [error, setError] = useState<string | null>(null); const [notice, setNotice] = useState<string | null>(null);
  const go = (mode: "open" | "download") => {
    setError(null); setNotice(null);
    const w = mode === "open" && typeof window !== "undefined" ? window.open("", "_blank") : null;
    start(async () => {
      let r: Awaited<ReturnType<typeof openEnquiryMicrosoftFile>>;
      try { r = await openEnquiryMicrosoftFile(fileId); } catch { w?.close(); setError("The file could not be opened just now. Try again."); return; }
      if (!r.ok) { w?.close(); setError(r.message); return; }
      setNotice(r.notice);                                                                  // a temporary address may stay usable until it expires: say so where it was used
      if (mode === "open") { if (w) { w.opener = null; w.location.href = r.address; } else window.location.href = r.address; return; }
      const a = document.createElement("a"); a.href = r.address; a.download = r.name; a.rel = "noopener noreferrer"; document.body.appendChild(a); a.click(); a.remove();
    });
  };
  return { pending, error, notice, go };
}

/** Open and Download for a Microsoft-managed enquiry file (the record, not a SharePoint link). */
export function OpenMicrosoftFileButtons({ fileId, name }: { fileId: string; name: string }) {
  const { pending, error, notice, go } = useAddressAction(fileId);
  return (
    <div>
      <div className="flex gap-1.5">
        <Button type="button" size="sm" variant="outline" disabled={pending} aria-label={`Open ${name}`} onClick={() => go("open")}>{pending ? "Opening…" : "Open"}</Button>
        <Button type="button" size="sm" variant="outline" disabled={pending} aria-label={`Download ${name}`} onClick={() => go("download")}>Download</Button>
      </div>
      {error ? <p role="alert" className="mt-1 text-xs text-destructive">{error}</p> : null}
      {notice ? <p role="status" className="mt-1 text-xs text-muted-foreground" data-testid="address-notice">{notice}</p> : null}
    </div>
  );
}

/** Open the enquiry's Microsoft working folder (a tab opened in the click, pointed at the folder once the server confirms access). */
export function OpenMicrosoftFolderButton({ opportunityId, onError }: { opportunityId: string; onError: (m: string | null) => void }) {
  const [pending, start] = useTransition();
  return (
    <Button type="button" size="sm" variant="outline" disabled={pending} onClick={() => {
      onError(null); const w = window.open("", "_blank");
      start(async () => {
        let r: Awaited<ReturnType<typeof openEnquiryMicrosoftFolder>> | null = null;
        try { r = await openEnquiryMicrosoftFolder(opportunityId); } catch { r = null; }
        if (r?.ok && r.webUrl) { if (w) { w.opener = null; w.location.href = r.webUrl; } else window.location.href = r.webUrl; }
        else { w?.close(); onError(r?.message ?? "The folder could not be opened just now. Try again."); }
      });
    }}>Open folder</Button>
  );
}
