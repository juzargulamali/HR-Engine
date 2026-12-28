"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import { addLink } from "@/lib/actions/crm";
import { getEnquiryUploadRoute } from "@/lib/actions/crmFiles";
import { registerEnquiryUpload, selectEnquiryFileReference, startEnquiryUpload, cancelEnquiryUpload } from "@/lib/actions/crmCloudFiles";
import { MicrosoftUpload, type DirectUploadAdapter } from "@/components/files/microsoft-upload";
import { Alert } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { InfoHint } from "@/components/ui/info-hint";
import { Input } from "@/components/ui/input";
import { Select } from "@/components/ui/select";
import { cn } from "@/lib/utils";
import { ActionForm, Field } from "@/components/sales/action-form";
import { FILE_PURPOSES } from "./helpers";
import { CRM_FILE_ACCEPT, FILE_RULES_HELP, useCrmUpload } from "./use-crm-upload";

/**
 * Upload a file or add a link. A file goes browser -> private quarantine storage (Vercel functions accept at most 4.5 MB of
 * request body, so it cannot pass through the app) and is then checked by the server; it only becomes available once it
 * passes. See lib/actions/crmFiles.ts.
 */
export function AddFileForms({ opportunityId, onBusyChange }: { opportunityId: string; onBusyChange?: (busy: boolean) => void }) {
  const [mode, setMode] = useState<"file" | "link">("file");
  return (
    <div className="space-y-3">
      <fieldset className="flex flex-wrap gap-2">
        <legend className="sr-only">How to add it</legend>
        {([["file", "Upload a file"], ["link", "Add a link"]] as const).map(([v, l]) => (
          <label key={v} className={cn("flex cursor-pointer items-center gap-2 rounded-md border px-3 py-1.5 text-sm font-medium", mode === v ? "border-accent bg-accent/10" : "border-border")}>
            <input type="radio" name="add-file-mode" checked={mode === v} onChange={() => setMode(v)} />
            {l}
          </label>
        ))}
      </fieldset>
      {mode === "file" ? (
        <UploadFileForm opportunityId={opportunityId} onBusyChange={onBusyChange} />
      ) : (
        <ActionForm action={addLink} submitLabel="Add link" resetOnSuccess>
          <input type="hidden" name="id" value={opportunityId} />
          <Field label="Link" htmlFor="ln-url" hint="Must start with https://." help="A link is only as private as its own sharing settings, which you control, not this system.">
            <Input id="ln-url" name="url" type="url" inputMode="url" required placeholder="https://" />
          </Field>
          <div className="grid gap-3 sm:grid-cols-2">
            <Field label="What is it" htmlFor="ln-purpose">
              <Select id="ln-purpose" name="purpose" defaultValue="other">{FILE_PURPOSES.map((p) => <option key={p.id} value={p.id}>{p.label}</option>)}</Select>
            </Field>
            <Field label="Label (optional)" htmlFor="ln-label"><Input id="ln-label" name="label" placeholder="e.g. Canva proposal" /></Field>
          </div>
        </ActionForm>
      )}
    </div>
  );
}

const CLOUD_PURPOSES = ["brief", "other"] as const;

function UploadFileForm({ opportunityId, onBusyChange }: { opportunityId: string; onBusyChange?: (busy: boolean) => void }) {
  const router = useRouter();
  const { busy, phaseText, upload } = useCrmUpload(opportunityId);
  const [error, setError] = useState<string | null>(null);
  const [done, setDone] = useState<string | null>(null);
  const [msBusy, setMsBusy] = useState(false);
  useEffect(() => { onBusyChange?.(busy || msBusy); }, [busy, msBusy, onBusyChange]);
  const [purpose, setPurpose] = useState<string>("other");
  const [label, setLabel] = useState("");
  // Where a new file goes is the database's answer (never guessed from the screen): a Microsoft-managed enquiry takes briefs and other files through the Microsoft upload (browser straight to Microsoft); commercial
  // purposes (proposal, purchase order, authorised e-mail) always keep the private path. The server refuses the private upload of an eligible file for a managed enquiry, so a stale form cannot write one.
  const [route, setRoute] = useState<"cloud" | "legacy" | "unknown" | null>(null);
  useEffect(() => { let live = true; getEnquiryUploadRoute(opportunityId).then((r) => { if (live) setRoute(r?.route === "cloud" || r?.route === "legacy" ? r.route : "unknown"); }).catch(() => { if (live) setRoute("unknown"); }); return () => { live = false; }; }, [opportunityId]);
  const eligible = (CLOUD_PURPOSES as readonly string[]).includes(purpose);
  const viaMicrosoft = route === "cloud" && eligible;
  const blocked = route === "unknown" && eligible;
  const adapter: DirectUploadAdapter = useMemo(() => ({
    start: async (name, sizeBytes) => { const r = await startEnquiryUpload({ opportunityId, name, sizeBytes, purpose: purpose as "brief" | "other" }); return r.ok ? { ok: true, address: r.session.address, expiresAt: r.session.expiresAt, attempt: r.attempt } : { ok: false, message: r.message, suggestedName: "suggestedName" in r ? (r as { suggestedName?: string }).suggestedName : undefined }; },
    abandon: async (name, sizeBytes, attempt) => { await cancelEnquiryUpload({ opportunityId, name, sizeBytes, attempt: attempt ?? undefined }); },
    register: async (name, sizeBytes, rc) => {
      const r = await registerEnquiryUpload({ opportunityId, name, sizeBytes, purpose: purpose as "brief" | "other", label: label.trim() || undefined, itemId: rc.itemId, etag: rc.etag, ctag: rc.ctag, attempt: rc.attempt ?? undefined });
      if (r.ok) return { ok: true, item: { id: r.itemId, versionId: r.versionId } };
      return "candidates" in r ? { ok: false, message: r.message, code: r.code, unconfirmed: { candidates: r.candidates } } : { ok: false, message: r.message, code: r.code };
    },
    // Explicit choice of a file now in the enquiry's folder (after an unconfirmed upload). Same purpose and label as the form; no checklist row is touched, nothing is uploaded again.
    select: async (c, name, size, attempt) => {
      const r = await selectEnquiryFileReference({ opportunityId, itemId: c.id, versionId: c.versionId!, purpose: purpose as "brief" | "other", label: label.trim() || undefined, ...(attempt ? { upload: { name, sizeBytes: size, attempt } } : {}) });
      return r.ok ? { ok: true, item: { id: r.itemId, versionId: r.versionId } } : { ok: false, message: r.message, code: r.code };
    },
  }), [opportunityId, purpose, label]);

  const sending = useRef(false);        // a second click or Enter before the first upload's state shows must not start a second upload
  async function onSubmit(e: React.FormEvent<HTMLFormElement>) {
    e.preventDefault();
    if (busy || sending.current || viaMicrosoft || blocked) return;
    sending.current = true;
    const form = e.currentTarget;
    const data = new FormData(form);
    const file = data.get("file");
    setError(null);
    setDone(null);
    const result = await upload(file instanceof File ? file : null, String(data.get("purpose") ?? "other"), String(data.get("label") ?? "")).finally(() => { sending.current = false; });
    if (result.error !== null) return setError(result.error);
    setDone(`${file instanceof File ? file.name : "The file"} was added.`);
    form.reset();
    router.refresh();
  }

  return (
    <form onSubmit={onSubmit} className="space-y-4">
      {viaMicrosoft ? (
        <div className="space-y-2" data-testid="add-file-cloud">
          <Alert role="status" data-testid="add-file-cloud-note">This enquiry&apos;s briefs and other files are saved in its Microsoft folder. <InfoHint label="where this file goes">The file goes straight from your device to the enquiry&apos;s Microsoft folder. Nothing is stored in the normal Sales store.</InfoHint></Alert>
          <MicrosoftUpload adapter={adapter} onBusyChange={setMsBusy} successResetKey={purpose} onStart={() => setDone(null)} onRecorded={() => { setDone("The file was saved in the Microsoft folder."); router.refresh(); }} onRefresh={() => router.refresh()} />
        </div>
      ) : blocked ? (
        <Alert variant="warning" role="alert" data-testid="add-file-unknown">Where this file should be kept could not be checked, so no upload is offered. Reload to try again. Nothing was changed.</Alert>
      ) : (
        <Field label="File" htmlFor="up-file" help={FILE_RULES_HELP}>
          <Input id="up-file" name="file" type="file" required accept={CRM_FILE_ACCEPT} disabled={busy} onChange={() => setDone(null)} />
        </Field>
      )}
      <div className="grid gap-3 sm:grid-cols-2">
        <Field label="What is it" htmlFor="up-purpose" help="Choose what it is so the history can tell a proposal from a purchase order.">
          <Select id="up-purpose" name="purpose" value={purpose} onChange={(e) => { setPurpose(e.target.value); setDone(null); }} disabled={busy}>{FILE_PURPOSES.map((p) => <option key={p.id} value={p.id}>{p.label}</option>)}</Select>
        </Field>
        <Field label="Label (optional)" htmlFor="up-label"><Input id="up-label" name="label" placeholder="e.g. Proposal v2, signed PO" value={label} onChange={(e) => setLabel(e.target.value)} disabled={busy} /></Field>
      </div>
      {route === "cloud" && !eligible ? <p className="text-xs text-muted-foreground" data-testid="commercial-stays-here">Proposals, purchase orders and authorising e-mails are kept in the normal Sales store, not in Microsoft. Upload it here.</p> : null}
      {error ? <Alert variant="destructive" role="alert">{error}</Alert> : null}
      {done ? <Alert role="status">{done}</Alert> : null}
      {viaMicrosoft || blocked ? null : (
        <div className="flex items-center justify-end gap-3">
          {busy ? <span role="status" className="text-sm text-muted-foreground">{phaseText}</span> : null}
          <Button type="submit" disabled={busy}>{busy ? "Working…" : "Upload file"}</Button>
        </div>
      )}
    </form>
  );
}
