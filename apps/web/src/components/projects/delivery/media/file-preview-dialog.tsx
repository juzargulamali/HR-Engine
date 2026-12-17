"use client";

import { useEffect, useState } from "react";
import { FileText, ImageIcon, Link2 } from "lucide-react";
import { Modal } from "@/components/ui/modal";
import { Button } from "@/components/ui/button";
import { Alert } from "@/components/ui/alert";
import { getPlanFilePreview, type PlanFilePreview } from "@/lib/actions/projectsMedia";
import { previewKind, sizeText, typeText } from "@/lib/projects/media";

export interface PreviewTarget { fileId: string; label: string; mime: string | null; kind: "file" | "link"; size: number | null }

/**
 * Opens ONE file. Nothing is requested until this dialog is open; then at most one request mints a 60 second URL for an image or a PDF (a file of any other type, and a link, need none until
 * the person presses Download or Open). The URL lives in this component's state only while the dialog is open: it is dropped on close, never stored, never put in the address.
 * Original image shown at most the dialog's width (no resizing service). PDF in a sandboxed frame with a Download fallback.
 */
export function FilePreviewDialog({ projectId, target, onClose }: { projectId: string; target: PreviewTarget | null; onClose: () => void }) {
  if (!target) return null;
  return <PreviewBody key={target.fileId} projectId={projectId} target={target} onClose={onClose} />;
}

function PreviewBody({ projectId, target, onClose }: { projectId: string; target: PreviewTarget; onClose: () => void }) {
  const shape = previewKind(target.mime, target.kind);
  const needsUrl = shape === "image" || shape === "pdf";
  const [state, setState] = useState<{ loading: boolean; res: PlanFilePreview | null }>({ loading: needsUrl, res: null });
  const [extra, setExtra] = useState<{ busy: boolean; error: string | null }>({ busy: false, error: null });

  useEffect(() => {
    if (!needsUrl) return undefined;
    let live = true;
    getPlanFilePreview(target.fileId, projectId).then((res) => { if (live) setState({ loading: false, res }); }, () => { if (live) setState({ loading: false, res: { kind: null, url: null, name: null, mime: null, error: "The file could not be opened." } }); });
    return () => { live = false; };
  }, [needsUrl, target.fileId, projectId]);

  async function openFresh(download: boolean) {
    setExtra({ busy: true, error: null });
    try {
      const r = await getPlanFilePreview(target.fileId, projectId, { download });
      if (r.error || !r.url) return setExtra({ busy: false, error: r.error ?? "The file could not be opened." });
      setExtra({ busy: false, error: null });
      window.open(r.url, "_blank", "noopener,noreferrer");
    } catch {
      setExtra({ busy: false, error: "The file could not be opened." });
    }
  }

  const res = state.res;
  const url = res?.url ?? null;
  const Icon = shape === "image" ? ImageIcon : shape === "link" ? Link2 : FileText;
  const meta = [typeText(target.mime, target.kind), sizeText(target.size)].filter(Boolean).join(" · ");
  return (
    <Modal open onClose={onClose} title={target.label} description={meta} size="wide">
      <div className="space-y-3 p-5" data-testid="file-preview">
        {needsUrl && state.loading ? <p role="status" className="text-sm text-muted-foreground">Opening the file…</p> : null}
        {needsUrl && !state.loading && res?.error ? <Alert variant="destructive" role="alert">{res.error}</Alert> : null}
        {shape === "image" && url ? (
          // eslint-disable-next-line @next/next/no-img-element -- a short-lived private URL: the image optimiser must never receive it
          <img src={url} alt={target.label} loading="lazy" decoding="async" className="mx-auto h-auto max-h-[70vh] w-auto max-w-full rounded-md border border-border object-contain" />
        ) : null}
        {shape === "pdf" && url ? <iframe src={url} title={`${target.label} (PDF)`} sandbox="allow-same-origin" referrerPolicy="no-referrer" className="h-[70vh] w-full rounded-md border border-border" /> : null}
        {shape === "other" || shape === "link" ? (
          <div className="flex items-start gap-3 rounded-md border border-border p-4" data-testid="file-preview-card">
            <Icon aria-hidden className="mt-0.5 h-6 w-6 shrink-0 text-muted-foreground" />
            <div className="min-w-0"><p className="break-words text-sm font-medium">{target.label}</p><p className="text-os-ui text-muted-foreground">{meta}. This type cannot be shown here.</p></div>
          </div>
        ) : null}
        <div className="flex flex-wrap items-center gap-2">
          <Button type="button" variant="outline" disabled={extra.busy || (needsUrl && state.loading)} onClick={() => openFresh(shape !== "link")} className="min-h-11">
            {extra.busy ? "Working…" : shape === "link" ? "Open link" : "Download"}
          </Button>
          <Button type="button" variant="ghost" onClick={onClose} className="min-h-11">Close</Button>
        </div>
        <p aria-live="polite" className="text-os-ui text-destructive">{extra.error}</p>
      </div>
    </Modal>
  );
}
