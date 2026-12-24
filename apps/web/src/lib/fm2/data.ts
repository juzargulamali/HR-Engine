import "server-only";
import type { SupabaseClient } from "@supabase/supabase-js";
import { createClient } from "@/lib/supabase/server";
import { cache } from "react";
import { mapGate, type CompletionGate } from "@/lib/m365/fm1/store";
import { emptyCounts, normalizeItem, normalizeNotice } from "./model";
import { FM2_EXCEPTION_CODES, type Fm2Delivery, type Fm2List, type Fm2RawItem, type Fm2ReviewerNotices, type Fm2Scope } from "./types";

// FM2 loaders. Each is ONE database call that returns a page of items with their owner, due date, status, file health and exceptions already worked out (never a call per file, never a Microsoft
// call). A failed read is "failed" (the screen says it could not load), never an empty list; the feature being off is "off" (the screen renders nothing). The database decides who may see what.
export const FM2_PAGE_MAX = 50;
export type Fm2Page = { limit?: number; offset?: number };
const clamp = (p?: Fm2Page) => ({ limit: Math.min(FM2_PAGE_MAX, Math.max(1, Math.trunc(p?.limit ?? FM2_PAGE_MAX))), offset: Math.max(0, Math.trunc(p?.offset ?? 0)) });

type Raw = { items?: Fm2RawItem[] | null; total?: number | string | null; counts?: Record<string, number> | null; can_manage?: boolean | null; flags?: { fm2?: boolean } | null; has_more?: boolean | null; next_offset?: number | string | null; today?: string | null } | null;

function toList(data: Raw, page: { limit: number; offset: number }): Fm2List {
  if (data && data.flags && data.flags.fm2 === false) return { kind: "off" };
  if (!data || !Array.isArray(data.items)) return { kind: "failed" };          // an answer with no item list is a failed read, never "nothing to do"
  const items = data.items.map((r) => normalizeItem(r));        // the database's order is kept (stable and total: paging never repeats or skips an item)
  const counts = emptyCounts();
  for (const c of FM2_EXCEPTION_CODES) counts[c] = Number(data.counts?.[c] ?? 0) || 0;
  // counts cover the whole list on the server; if the server sent none, count what is on this page so the strip is never silently zero
  if (!data.counts) for (const i of items) for (const c of i.exceptions) counts[c] += 1;
  const total = Number(data.total);
  const next = data.next_offset === null || data.next_offset === undefined ? null : Number(data.next_offset);
  return { kind: "ok", items, total: Number.isFinite(total) && total >= items.length ? total : items.length, counts, canManage: data.can_manage === true, page, hasMore: data.has_more === true, nextOffset: next !== null && Number.isFinite(next) ? next : null, today: typeof data.today === "string" ? data.today : null };
}

async function call(name: string, args: Record<string, unknown>, page: { limit: number; offset: number }, client?: SupabaseClient): Promise<Fm2List> {
  try {
    const db = client ?? ((await createClient()) as unknown as SupabaseClient);
    const { data, error } = await db.rpc(name, args);
    if (error) {
      // a database without the migration (row 92) behaves exactly as before: the feature is off, not broken
      if (/PGRST202|42883|could not find the function/i.test(`${error.code ?? ""} ${error.message}`)) return { kind: "off" };
      console.error(`[fm2] ${name} failed`, error.message);
      return { kind: "failed" };
    }
    return toList(data as Raw, page);
  } catch (e) {
    console.error(`[fm2] ${name} threw`, e);
    return { kind: "failed" };
  }
}

export function loadFm2Items(kind: Fm2Scope, scopeId: string, page?: Fm2Page, client?: SupabaseClient): Promise<Fm2List> {
  const p = clamp(page);
  return call("fm2_items_list", { p_scope_kind: kind, p_scope: scopeId, p_limit: p.limit, p_offset: p.offset }, p, client);
}
/** My Work. `scope` narrows to one kind (Projects My Work asks for "project") and, with an id, to one record. The database applies it BEFORE counts and paging, so Sales items can neither crowd out a project's items nor change its counts. */
export function loadFm2MyWork(page?: Fm2Page, client?: SupabaseClient, scope?: { kind: Fm2Scope; id?: string }): Promise<Fm2List> {
  const p = clamp(page);
  return call("fm2_my_items", { p_limit: p.limit, p_offset: p.offset, ...(scope ? { p_scope_kind: scope.kind, ...(scope.id ? { p_scope: scope.id } : {}) } : {}) }, p, client);
}
/** The ONE documentation decision of a project (fm2_completion_gate): the same answer the move uses. A failed read is "failed", never clear. */
export async function loadFm2Gate(projectId: string, client?: SupabaseClient): Promise<{ kind: "ok"; gate: CompletionGate } | { kind: "off" } | { kind: "failed" }> {
  try {
    const db = client ?? ((await createClient()) as unknown as SupabaseClient);
    const { data, error } = await db.rpc("fm2_completion_gate", { p_project: projectId });
    if (error) return /PGRST202|42883|could not find the function/i.test(`${error.code ?? ""} ${error.message}`) ? { kind: "off" } : { kind: "failed" };
    const g = mapGate(data);
    return (data as { reason?: string } | null)?.reason === "off" ? { kind: "off" } : { kind: "ok", gate: g };
  } catch { return { kind: "failed" }; }
}
/** The reviewer notices of a project's awaiting PROTECTED submissions: ONE call per project page (cached for the request), never one per version. [] for ordinary outputs and outside the pilot. */
export const loadFm2ReviewNotices = cache(async (projectId: string): Promise<Fm2ReviewerNotices> => {
  try {
    const db = (await createClient()) as unknown as SupabaseClient;
    const { data, error } = await db.rpc("fm2_review_revision_notices", { p_project: projectId });
    if (error) return /PGRST202|42883|could not find the function/i.test(`${error.code ?? ""} ${error.message}`) ? { kind: "off" } : { kind: "failed" };
    if (!Array.isArray(data)) return { kind: "failed" };
    const byVersion: Record<string, ReturnType<typeof normalizeNotice>> = {};
    for (const r of data as { version_id?: string; notice?: Record<string, unknown> | null }[]) if (r.version_id && r.notice && (r.notice as { off?: boolean }).off !== true) byVersion[r.version_id] = normalizeNotice(r.notice);
    return { kind: "ok", byVersion };
  } catch { return { kind: "failed" }; }
});
export async function loadFm2Flags(client?: SupabaseClient): Promise<{ kind: "ok"; fm2: boolean } | { kind: "failed" }> {
  try {
    const db = client ?? ((await createClient()) as unknown as SupabaseClient);
    const { data, error } = await db.rpc("fm2_flags");
    if (error) return /PGRST202|42883|could not find the function/i.test(`${error.code ?? ""} ${error.message}`) ? { kind: "ok", fm2: false } : { kind: "failed" };
    return { kind: "ok", fm2: (data as { fm2?: boolean } | null)?.fm2 === true };
  } catch { return { kind: "failed" }; }
}

/** The delivery fact of one project (one database call, no Microsoft call). Off when the function or the company switch is absent; a failed read is "failed", never zero. */
export async function loadFm2Delivery(projectId: string, client?: SupabaseClient): Promise<Fm2Delivery> {
  try {
    const db = client ?? ((await createClient()) as unknown as SupabaseClient);
    const { data, error } = await db.rpc("fm2_delivery_view", { p_project: projectId });
    if (error) return /PGRST202|42883|could not find the function/i.test(`${error.code ?? ""} ${error.message}`) ? { kind: "off" } : { kind: "failed" };
    const d = (data as { delivery?: { deliverables?: number | string; accepted?: number | string; open?: number | string }; documentation?: { reason?: string } } | null);
    if (!d || !d.delivery) return { kind: "failed" };
    if (d.documentation?.reason === "off") return { kind: "off" };                         // the company's switch is off: nothing new is shown
    const n = (v: unknown) => Math.max(0, Number(v) || 0);
    return { kind: "ok", deliverables: n(d.delivery.deliverables), accepted: n(d.delivery.accepted), open: n(d.delivery.open) };
  } catch { return { kind: "failed" }; }
}
