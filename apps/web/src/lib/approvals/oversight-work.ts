import { hasInvCapability, hasProjCapability, isCrmFounder } from "@enginious-hr/domain";
import { getCrmContext } from "@/lib/crm/context";
import { getInventoryContext } from "@/lib/inventory/context";
import { getProjectsContext } from "@/lib/projects/context";
import { handoverHref } from "@/lib/projects/handover-list";
import { handoverWaitsOnMe } from "@/lib/projects/work-logic";
import { logServerError } from "@/lib/log";
import type { createClient } from "@/lib/supabase/server";
import { dateText } from "@/lib/projects/format";

type Client = Awaited<ReturnType<typeof createClient>>;
export interface OversightRow { key: string; what: string; who: string; next: string; since: string | null; done?: string | null; then?: string | null; href?: string }
export interface WorkOversight { rows: OversightRow[]; failed: boolean; limited: boolean }

/** Newest-needed first is oldest waiting first; each kind is bounded and says so when there is more. */
const LIMIT = 40;
const day = (iso: string | null) => (iso ? dateText(iso.slice(0, 10)) : null);

async function names(supabase: Client, ids: (string | null)[]): Promise<Map<string, string>> {
  const wanted = [...new Set(ids.filter((x): x is string => !!x))];
  const map = new Map<string, string>();
  if (wanted.length === 0) return map;
  const { data } = await supabase.from("profiles").select("id, full_name").in("id", wanted);
  for (const p of data ?? []) if (p.full_name?.trim()) map.set(p.id, p.full_name.trim());
  return map;
}

/** Handovers waiting for a Project Manager to be assigned or to accept, or for Sales to answer. */
async function handovers(supabase: Client): Promise<{ rows: OversightRow[]; limited: boolean }> {
  const ctx = await getProjectsContext();
  if (!ctx || !ctx.installed) return { rows: [], limited: false };
  if (ctx.loadFailed) throw new Error("Projects access could not be loaded");
  const { data, error } = await supabase
    .from("proj_handovers")
    .select("id, company_id, status, pm_user_id, pm_assigned_at, sales_owner_id, prepared_by, crm_reference, title, submitted_at, clarification_requested_at, updated_at")
    .in("status", ["submitted", "pm_assigned", "clarification_requested"])
    .order("updated_at")
    .limit(LIMIT + 1);
  if (error) throw error;
  const theirs = (data ?? []).filter((h) => !handoverWaitsOnMe(h, ctx.userId, (c) => hasProjCapability(ctx.grants, c, "assign_pm"))
    && !(h.status === "clarification_requested" && (h.sales_owner_id === ctx.userId || h.prepared_by === ctx.userId)));
  const who = await names(supabase, theirs.flatMap((h) => [h.pm_user_id, h.sales_owner_id]));
  return {
    limited: (data ?? []).length > LIMIT,
    rows: theirs.slice(0, LIMIT).map((h) => {
      const base = { key: `handover:${h.id}`, what: `Project handover ${h.crm_reference}: ${h.title}`, href: handoverHref(h.id) };
      const sent = day(h.submitted_at);
      const done = sent ? `Sent by Sales ${sent}` : null;
      if (h.status === "submitted") return { ...base, who: "Someone who assigns Project Managers", next: "Assign a Project Manager", since: h.submitted_at ?? h.updated_at, done, then: "The Project Manager accepts" };
      if (h.status === "pm_assigned") return { ...base, who: who.get(h.pm_user_id ?? "") ?? "The Project Manager", next: "Accept the handover or ask a question", since: h.pm_assigned_at ?? h.updated_at, done: [done, h.pm_assigned_at ? `Manager assigned ${day(h.pm_assigned_at)}` : null].filter(Boolean).join(" · ") || null, then: "The project starts" };
      return { ...base, who: who.get(h.sales_owner_id) ?? "The Sales owner", next: "Answer the question and send it again", since: h.clarification_requested_at ?? h.updated_at, done, then: "The Project Manager accepts" };
    }),
  };
}

/** Commercial approvals a person can see but does not decide. */
async function commercial(supabase: Client): Promise<{ rows: OversightRow[]; limited: boolean }> {
  const ctx = await getCrmContext();
  if (ctx?.loadFailed) throw new Error("Sales access could not be loaded");
  if (!ctx || ctx.grants.length === 0) return { rows: [], limited: false };
  const { data, error } = await supabase.from("crm_approvals").select("id, opportunity_id, company_id, requested_by, requested_at").eq("state", "pending").order("requested_at").limit(LIMIT + 1);
  if (error) throw error;
  const theirs = (data ?? []).filter((a) => !isCrmFounder(ctx.grants, a.company_id));
  if (theirs.length === 0) return { rows: [], limited: false };
  const [who, opps] = await Promise.all([
    names(supabase, theirs.map((a) => a.requested_by)),
    supabase.from("crm_opportunities").select("id, reference, title").in("id", [...new Set(theirs.map((a) => a.opportunity_id))]),
  ]);
  const named = new Map((opps.data ?? []).map((o) => [o.id, `${o.reference}: ${o.title}`]));
  return {
    limited: (data ?? []).length > LIMIT,
    rows: theirs.slice(0, LIMIT).map((a) => ({
      key: `commercial:${a.id}`, what: `Commercial approval ${named.get(a.opportunity_id) ?? "for an enquiry"}`, who: "A Sales founder", next: "Approve or ask for changes", since: a.requested_at,
      done: `Sent by ${who.get(a.requested_by) ?? "Sales"} ${day(a.requested_at)}`, then: "The quotation can go to the client", href: `/sales/opportunities/${a.opportunity_id}`,
    })),
  };
}

/** Equipment jobs the person asked for, or on projects they manage, that the warehouse still has to finish. */
async function equipment(supabase: Client): Promise<{ rows: OversightRow[]; limited: boolean }> {
  const ctx = await getInventoryContext();
  if (ctx?.loadFailed) throw new Error("Inventory access could not be loaded");
  if (!ctx || !ctx.installed) return { rows: [], limited: false };
  const managed = await supabase.from("proj_projects").select("id").eq("pm_user_id", ctx.userId).limit(200);
  const projectIds = (managed.data ?? []).map((p) => p.id);
  const mine = [`requested_by.eq.${ctx.userId}`, ...(projectIds.length > 0 ? [`project_id.in.(${projectIds.join(",")})`] : [])].join(",");
  const { data, error } = await supabase.from("inv_requests").select("id, company_id, code, title, status, requested_by, submitted_at, needed_from, updated_at").in("status", ["submitted", "in_progress"]).or(mine).order("updated_at").limit(LIMIT + 1);
  if (error) throw error;
  const theirs = (data ?? []).filter((r) => !hasInvCapability(ctx.grants, r.company_id, "warehouse"));
  const who = await names(supabase, theirs.map((r) => r.requested_by));
  return {
    limited: (data ?? []).length > LIMIT,
    rows: theirs.slice(0, LIMIT).map((r) => ({
      key: `equipment:${r.id}`, what: `Equipment ${r.code}: ${r.title}${r.needed_from ? `, needed ${day(r.needed_from)}` : ""}`, who: "The warehouse",
      next: r.status === "submitted" ? "Reserve and prepare the items" : "Finish issuing or taking the items back", since: r.submitted_at ?? r.updated_at,
      done: r.submitted_at ? `Sent by ${who.get(r.requested_by) ?? "the requester"} ${day(r.submitted_at)}` : null, then: r.status === "submitted" ? "Items are issued, then returned" : null,
      href: `/inventory/requests/${r.id}`,
    })),
  };
}

/** Oversight of Sales, Projects and Inventory work, read with the person's own access. A part that cannot be read is reported, never shown as empty. */
export async function loadWorkOversight(supabase: Client): Promise<WorkOversight> {
  const parts = await Promise.allSettled([handovers(supabase), commercial(supabase), equipment(supabase)]);
  for (const p of parts) if (p.status === "rejected") logServerError({ route: "/approvals", operation: "load work oversight" }, p.reason);
  const ok = parts.flatMap((p) => (p.status === "fulfilled" ? [p.value] : []));
  return { rows: ok.flatMap((p) => p.rows), failed: ok.length < parts.length, limited: ok.some((p) => p.limited) };
}
