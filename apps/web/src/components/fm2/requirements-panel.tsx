"use client";

import { useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { Alert } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { fm2ActivationName, fm2LanguageName, groupByActivation } from "@/lib/fm2/model";
import { loadMoreFm2Items, seedRequirements } from "@/lib/actions/fm2Accountability";
import { checkWorkspaceNow } from "@/lib/actions/fileWorkspace";
import type { Fm2Item, Fm2List, Fm2Scope } from "@/lib/fm2/types";
import type { FileChoice, Person } from "./action-dialog";
import { Fm2ExceptionStrip } from "./exception-strip";
import { Fm2ItemRow } from "./item-row";

/**
 * Every required file with an owner, a date and an outcome. The list comes from one server read. Off renders nothing; a failed read says it could not load (never an empty list or zero counts);
 * empty says nothing is listed. The reminder names what is still to be collected from email or WhatsApp: the OS never reads those, so it only reminds and the file is attached when it arrives.
 */
export function Fm2Requirements({ scope, scopeId, list, people, files, title = "Required files" }: { scope: Fm2Scope; scopeId: string; list: Fm2List; people?: Person[]; files?: FileChoice[]; title?: string }) {
  const router = useRouter();
  const [pending, start] = useTransition();
  const [msg, setMsg] = useState<string | null>(null);
  const [more, setMore] = useState<{ items: Fm2Item[]; hasMore: boolean; next: number | null; base: Fm2List } | null>(null);
  if (list.kind === "off") return null;
  if (list.kind === "failed") return <Alert variant="destructive" role="alert" data-testid="fm2-failed">The required files could not load. Nothing was changed. Refresh the page to try again.</Alert>;
  const seed = () => start(async () => { setMsg(null); const r = await seedRequirements({ scope, scopeId }); setMsg(r.error ?? `${r.seeded ?? 0} items added.`); router.refresh(); });
  // "Show more": the next bounded page from the database (never everything at once). A fresh server list (after any change) replaces the extra pages, so nothing shown can be stale or doubled.
  const extra = more && more.base === list ? more : null;
  const all = extra ? [...list.items, ...extra.items] : list.items;
  const hasMore = extra ? extra.hasMore : list.hasMore === true;
  const nextOffset = extra ? extra.next : (list.nextOffset ?? null);
  const showMore = () => start(async () => {
    if (nextOffset === null) return;
    const r = await loadMoreFm2Items(scope, scopeId, nextOffset);
    if (r.kind !== "ok") { setMsg("More files could not load. Nothing was changed. Try again."); return; }
    setMsg(null);
    const ids = new Set(all.map((i) => i.id));
    setMore({ items: [...(extra?.items ?? []), ...r.items.filter((i) => !ids.has(i.id))], hasMore: r.hasMore === true, next: r.nextOffset ?? null, base: list });
  });
  const canRecheck = list.items.some((i) => i.allowed.includes("recheck"));
  const recheck = () => start(async () => { setMsg(null); const r = await checkWorkspaceNow(scope, scopeId); setMsg(r.message); router.refresh(); });   // the existing read-only "Check now" of the workspace: it only looks, then the list re-derives each file's health
  // the email / WhatsApp reminder is for genuine requests to the client only (the Sales checklist); an internal or activation requirement is never described that way
  const collect = all.filter((i) => i.external === true && (i.status === "pending" || i.status === "awaiting_client"));
  const groups = groupByActivation(all);
  return (
    <section id="fm2-files" aria-label={title} className="space-y-3 rounded-md border p-3 text-sm" data-testid="fm2-requirements">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <p className="font-medium">{title} <span className="text-xs font-normal text-muted-foreground" data-testid="fm2-total">({list.total})</span></p>
        <div className="flex flex-wrap gap-2">
          {canRecheck ? <Button type="button" size="sm" variant="outline" disabled={pending} onClick={recheck} data-testid="fm2-recheck">Check files now</Button> : null}
          {list.canManage ? <Button type="button" size="sm" variant="outline" disabled={pending} onClick={seed}>Add the standard list</Button> : null}
        </div>
      </div>
      <Fm2ExceptionStrip counts={list.counts} />
      {msg ? <Alert role="status" data-testid="fm2-seed-msg">{msg}</Alert> : null}
      {list.items.length === 0 ? <p className="text-xs text-muted-foreground" data-testid="fm2-empty">No required files are listed yet.{list.canManage ? " Add the standard list to start." : ""}</p> : (
        <>
          {collect.length ? <div className="rounded-md bg-secondary/60 p-2 text-xs" data-testid="fm2-collect"><p className="font-medium">Still to collect from email or WhatsApp</p><p className="text-muted-foreground">The app does not read email or WhatsApp. When a file arrives, attach it to its item.</p><ul className="mt-1 list-disc pl-4">{collect.map((i) => <li key={i.id}>{i.label}{i.language ? ` (${fm2LanguageName(i.language)})` : ""}</li>)}</ul></div> : null}
          {groups.map((g) => (
            <div key={g.activationItemId ?? "general"} className="space-y-2">
              {groups.length > 1 || g.activationItemId ? <p className="break-words text-xs font-medium text-muted-foreground" data-testid={g.activationItemId ? `fm2-group-${g.activationItemId}` : "fm2-group-general"}>{g.activationItemId ? `Activation: ${g.name}` : "General"}</p> : null}
              <ul className="space-y-2">{g.items.map((i) => <Fm2ItemRow key={i.id} item={i} people={people} files={files} />)}</ul>
            </div>
          ))}
          {list.total > all.length || hasMore ? <p className="text-xs text-muted-foreground" data-testid="fm2-partial">Showing {all.length} of {list.total}, most urgent first.</p> : null}
          {hasMore ? <Button type="button" size="sm" variant="outline" disabled={pending} onClick={showMore} data-testid="fm2-show-more">Show more</Button> : null}
        </>
      )}
    </section>
  );
}
