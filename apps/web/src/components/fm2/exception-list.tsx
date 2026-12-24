import Link from "next/link";
import { Alert } from "@/components/ui/alert";
import { Badge } from "@/components/ui/badge";
import { fm2ActivationName, fm2LanguageName } from "@/lib/fm2/model";
import type { Fm2Item, Fm2List } from "@/lib/fm2/types";
import { Fm2ExceptionStrip } from "./exception-strip";
import { blockerText, permittedNextAction } from "./next-action";

const SHOWN = 10;
const fmtDay = (d: string) => new Date(`${d}T00:00:00Z`).toLocaleDateString([], { dateStyle: "medium", timeZone: "UTC" });

/** The exception list: project file items that need attention (count, category, owner, deadline, what blocks it, what this person may do next). Project items only: Sales items and commercial detail never appear in a project view. */
export function Fm2ExceptionList({ list }: { list: Fm2List }) {
  if (list.kind === "off") return null;
  if (list.kind === "failed") return <Alert variant="destructive" role="alert" data-testid="fm2-mywork-failed">The files that need attention could not load. Nothing was changed. Refresh the page to try again.</Alert>;
  const mine = list.items.filter((i): i is Fm2Item => i.scope === "project" && i.exceptions.length > 0);
  if (mine.length === 0) return <section aria-label="Files that need attention" className="space-y-2 rounded-md border p-3 text-sm" data-testid="fm2-mywork"><p className="font-medium">Files that need attention <span className="text-xs font-normal text-muted-foreground">(0)</span></p><p className="text-xs text-muted-foreground" data-testid="fm2-mywork-none">Nothing needs attention.</p></section>;
  return (
    <section aria-label="Files that need attention" className="space-y-2 rounded-md border p-3 text-sm" data-testid="fm2-mywork">
      <p className="font-medium">Files that need attention <span className="text-xs font-normal text-muted-foreground" data-testid="fm2-mywork-count">({mine.length})</span></p>
      <Fm2ExceptionStrip counts={list.counts} />
      <ul className="space-y-2">
        {mine.slice(0, SHOWN).map((i) => (
          <li key={i.id} className="space-y-1 rounded-md border p-2 text-xs" data-testid={`fm2-mywork-${i.id}`}>
            <div className="flex flex-wrap items-center gap-2"><span className="break-words font-medium">{i.label}</span><Badge variant="outline">{i.category.replace(/_/g, " ")}</Badge>{i.language ? <Badge variant="outline">{fm2LanguageName(i.language)}</Badge> : null}</div>
            {i.activationItemId ? <p data-testid={`fm2-mywork-activation-${i.id}`}><span className="text-muted-foreground">Activation: </span>{fm2ActivationName(i)}</p> : null}
            <p><span className="text-muted-foreground">Responsible: </span>{i.ownerName ?? "Nobody yet"}<span className="text-muted-foreground"> · Due: </span>{i.due ? fmtDay(i.due) : "No date"}</p>
            <p><span className="text-muted-foreground">Blocked by: </span>{blockerText(i)}</p>
            <p><span className="text-muted-foreground">Next: </span>{permittedNextAction(i)} · <Link className="underline" href={`/projects/${i.scopeId}/documents#fm2-files`}>Open the project files</Link>{i.folder && i.folder.state === "ready" ? <> · <Link className="underline" href={`/projects/${i.scopeId}#fm1-job-folder`} data-testid={`fm2-mywork-folder-${i.id}`}>Job folder</Link></> : i.folder ? <span className="text-muted-foreground" data-testid={`fm2-mywork-folder-${i.id}`}> · Job folder: {i.folder.state === "moving" ? "being moved" : "needs a manager's review"}</span> : null}</p>
          </li>
        ))}
      </ul>
      {mine.length > SHOWN || list.total > list.items.length ? <p className="text-xs text-muted-foreground" data-testid="fm2-mywork-more">Showing the first {Math.min(SHOWN, mine.length)}. The rest are in each project&apos;s files list.</p> : null}
    </section>
  );
}
