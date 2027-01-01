import { MyDayCard } from "@/components/my-day/card-shell";
import type { SupabaseClient } from "@supabase/supabase-js";
import { createClient } from "@/lib/supabase/server";
import { logServerError } from "@/lib/log";
import { formatFileSize } from "@/components/sales/format";
import { AddFromFolder, OpenSharedFile } from "@/components/my-day/shared-files-client";

type SharedProject = { project_id: string; name: string; reference: string; finished: boolean; files: { file_id: string; name: string; size: number | null }[] };
type SiteFile = { file_id: string; name: string; activity: string; project_name: string; expires_at: string };

// PostgREST says the function is missing (PGRST202) or Postgres does (42883) until the database change has been applied: then there is simply nothing to show.
const NOT_INSTALLED = (e: { code?: string } | null) => e?.code === "PGRST202" || e?.code === "42883";

const when = (iso: string) => new Date(iso).toLocaleString("en-GB", { dateStyle: "medium", timeStyle: "short" });

/**
 * "Files shared with you": for a colleague given a project's FILES only (and for a site-only technician, the few files picked for their assignment, each with when access ends). It shows
 * nothing at all when there is nothing, and it never shows the rest of the project. A failed read says so; it is never shown as "no files". It works for someone with no Projects access.
 */
export async function SharedFilesCard() {
  const supabase = (await createClient()) as unknown as SupabaseClient;      // these two operations are new and not in the generated list yet
  const [mine, site] = await Promise.all([supabase.rpc("proj_my_file_projects"), supabase.rpc("proj_my_site_files")]);
  const missing = NOT_INSTALLED(mine.error) && NOT_INSTALLED(site.error);
  if (missing) return null;
  const failed = (mine.error && !NOT_INSTALLED(mine.error)) || (site.error && !NOT_INSTALLED(site.error));
  if (failed) {
    logServerError({ route: "/", operation: "load files shared with me" }, mine.error ?? site.error);
    return <MyDayCard title="Files shared with you" tone="cool"><p role="status" className="text-sm text-muted-foreground" data-testid="shared-files-failed">Your shared files could not be loaded. Refresh in a moment.</p></MyDayCard>;
  }
  const projects = (Array.isArray(mine.data) ? mine.data : []) as unknown as SharedProject[];
  const siteFiles = (Array.isArray(site.data) ? site.data : []) as unknown as SiteFile[];
  if (projects.length === 0 && siteFiles.length === 0) return null;
  return (
    <MyDayCard title="Files shared with you" tone="cool">
      <div className="space-y-4" data-testid="shared-files">
        {projects.map((p) => (
          <div key={p.project_id} className="space-y-2">
            <p className="break-words text-sm font-medium">{p.name} <span className="font-normal text-muted-foreground">{p.reference}{p.finished ? " · completed, files are read only" : ""}</span></p>
            {p.files.length === 0 ? <p className="text-sm text-muted-foreground">No files on the list yet.</p> : (
              <ul className="divide-y divide-border rounded-md border border-border">
                {p.files.map((f) => (
                  <li key={f.file_id} className="flex flex-wrap items-center justify-between gap-2 px-3 py-2">
                    <span className="min-w-0 break-words text-sm">{f.name}{f.size ? <span className="ml-2 text-os-ui text-muted-foreground">{formatFileSize(f.size)}</span> : null}</span>
                    <OpenSharedFile kind="project" projectId={p.project_id} fileId={f.file_id} label={f.name} />
                  </li>
                ))}
              </ul>
            )}
            {p.finished ? null : <AddFromFolder projectId={p.project_id} />}
          </div>
        ))}
        {siteFiles.length > 0 ? (
          <div className="space-y-2">
            <p className="text-sm font-medium">For your site assignment <span className="font-normal text-muted-foreground">(view only)</span></p>
            <ul className="divide-y divide-border rounded-md border border-border">
              {siteFiles.map((f) => (
                <li key={f.file_id} className="flex flex-wrap items-center justify-between gap-2 px-3 py-2">
                  <span className="min-w-0 break-words text-sm">{f.name}<span className="block text-os-ui text-muted-foreground">{f.project_name} · {f.activity} · until {when(f.expires_at)}</span></span>
                  <OpenSharedFile kind="site" projectId="" fileId={f.file_id} label={f.name} />
                </li>
              ))}
            </ul>
          </div>
        ) : null}
      </div>
    </MyDayCard>
  );
}
