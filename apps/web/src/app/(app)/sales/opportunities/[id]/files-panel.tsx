import { canRemoveFile } from "@enginious-hr/domain";
import { FileText, Link2 } from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { formatDate, formatFileSize } from "@/components/sales/format";
import { AddFileForms } from "./file-forms";
import { fileDisplayName, filePurposeLabel, filePurposeNote, isHttpsUrl } from "./helpers";
import { Muted, Panel } from "./parts";
import { OpenFileButton, RemoveFileButton } from "./quick-actions";
import { LoadError } from "@/components/workspace/states";
import { anyFailed, type OppView } from "./view";

/** Files and links on this opportunity. Files are private: opening one asks for a short-lived link each time. */
export function FilesPanel({ view }: { view: OppView }) {
  const { detail, ctx, opp, isLost } = view;
  const ref = { companyId: opp.company_id, ownerId: opp.owner_id };
  // Files, proposals, estimates and payment records are commercial: only the enquiry's owner and the two designated authorities can read or add them. Not "none yet".
  if (opp.commercial_visible === false) {
    return <Panel title="Files and links" description="Proposals, purchase orders, authorised e-mails and the client's brief."><Muted>Restricted. The files and proposals of this enquiry can be opened only by its owner, Juzar Gulamali and Rafi Ullah. Ask the owner if you need something from it.</Muted></Panel>;
  }
  if (anyFailed(view, "files", "proposals")) {
    return <Panel title="Files and links" description="Proposals, purchase orders, authorised emails and the client's brief."><LoadError what="the files and links" retryHref={`/sales/opportunities/${opp.id}?tab=proposals`} note="This is not an empty list, and nothing can be added or removed here until it loads." /></Panel>;
  }
  const proposalFileIds = new Map(detail.proposals.filter((p) => p.file_id).map((p) => [p.file_id as string, p.version]));
  return (
    <Panel title="Files and links" description="Proposals, purchase orders, authorised emails and the client's brief.">
      {detail.files.length === 0 ? (
        <Muted>No files or links yet.</Muted>
      ) : (
        <ul className="divide-y divide-border/70">
          {detail.files.map((f) => {
            const name = fileDisplayName(f);
            const note = filePurposeNote(f.purpose);
            const version = proposalFileIds.get(f.id);
            return (
              <li key={f.id} className="flex flex-wrap items-start justify-between gap-3 py-3 first:pt-0 last:pb-0">
                <div className="flex min-w-0 flex-1 gap-2.5">
                  {f.kind === "file" ? <FileText className="mt-0.5 h-4 w-4 flex-none text-muted-foreground" aria-hidden /> : <Link2 className="mt-0.5 h-4 w-4 flex-none text-muted-foreground" aria-hidden />}
                  <div className="min-w-0">
                    <p className="break-words text-sm font-medium [overflow-wrap:anywhere]">{name}</p>
                    <div className="mt-1 flex flex-wrap items-center gap-1.5">
                      <Badge variant="outline">{f.kind === "link" ? "Link" : "File"}</Badge>
                      <Badge variant="secondary">{filePurposeLabel(f.purpose)}</Badge>
                      {version ? <Badge variant="outline">Proposal version {version}</Badge> : null}
                    </div>
                    {note ? <p className="mt-1 text-sm text-muted-foreground">{note}{f.purpose !== "proposal" ? ". Adding it does not by itself make the opportunity Won." : "."}</p> : null}
                    <p className="mt-0.5 break-words text-sm text-muted-foreground">
                      {f.kind === "file" && f.original_name && f.label ? `${f.original_name} · ` : ""}
                      {formatFileSize(f.size_bytes)}{f.size_bytes != null ? " · " : ""}added by {ctx.personName(f.uploaded_by)} on {formatDate(f.created_at)}
                    </p>
                    {f.kind === "link" && f.url ? <p className="mt-0.5 break-all text-sm text-muted-foreground">{f.url}</p> : null}
                  </div>
                </div>
                <div className="flex flex-wrap items-start gap-1.5">
                  {f.kind === "file" ? <OpenFileButton fileId={f.id} name={name} /> : isHttpsUrl(f.url) ? (
                    <a href={f.url} target="_blank" rel="noopener noreferrer" aria-label={`Open ${name} (opens in a new tab)`} className="inline-flex min-h-10 in-[.os-signature]:pointer-coarse:min-h-[40px] items-center rounded-md border border-input px-3 text-sm font-medium hover:border-accent/60 hover:bg-secondary/70 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring">Open link</a>
                  ) : null}
                  {canRemoveFile(ctx.grants, { uploadedBy: f.uploaded_by }, ref, ctx.userId) && !isLost ? <RemoveFileButton fileId={f.id} name={name} isLink={f.kind === "link"} /> : null}
                </div>
              </li>
            );
          })}
        </ul>
      )}
      {isLost ? (
        <Muted className="mt-4">A lost opportunity can no longer be updated, so nothing can be added.</Muted>
      ) : (
        <div className="mt-5 border-t border-border/70 pt-4">
          <h3 className="mb-3 text-sm font-semibold">Add a file or link</h3>
          <AddFileForms opportunityId={opp.id} />
        </div>
      )}
    </Panel>
  );
}
