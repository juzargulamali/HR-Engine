"use server";

import { z } from "zod";
import { createClient } from "@/lib/supabase/server";
import { expenseRpc } from "@/lib/expenses/data";
import { callOnce, COULD_NOT_CONFIRM, databaseAnswered } from "./uncertain-outcome";
import { plainMessage } from "@/lib/messages/plain";

async function call<T>(fn: string, args: Record<string, unknown>): Promise<{ data: T | null; error: string | null }> {
  const supabase = await createClient();
  const { data, error } = await callOnce(() => expenseRpc(supabase, fn, args));
  return { data: (data as T) ?? null, error: error ? (databaseAnswered(error) ? (plainMessage(error?.message, "That was not saved.")) : COULD_NOT_CONFIRM) : null };
}

const id = z.string().uuid();
export type SavedRow = { claim_id: string; client_key: string; stage: string; version: number; has_receipt?: boolean };
export type Batch = { id: string; version: number; company_id: string | null; source: string; file_name: string | null; rows: unknown[]; saved: SavedRow[] };

export async function saveBatch(batch: string | null, version: number | null, fileName: string, rows: unknown[]) {
  if ((batch && !id.safeParse(batch).success) || !Array.isArray(rows) || rows.length > 200) return { data: null, error: "A batch holds up to 200 rows." };
  return call<{ id: string; version: number }>("expense_batch_save", { p_batch: batch, p_version: version, p_company: null, p_source: "import", p_file_name: fileName, p_rows: rows });
}
export async function getBatch(batch: string) {
  if (!id.safeParse(batch).success) return { data: null, error: "That batch was not found." };
  return call<Batch>("expense_batch_get", { p_batch: batch });
}
/** For each row: whether that person may be entered on that job on that date, existing expenses it could repeat, and who each distinct job goes to. One server call, not 50 from the browser. */
export async function checkRows(rows: { key: string; employeeId: string; amount: string; currency: string; date: string; kind: "project" | "internal"; projectId: string }[]) {
  const supabase = await createClient();
  const { data: { user } } = await supabase.auth.getUser();
  const { data: me } = await supabase.from("employees").select("id").eq("user_id", user?.id ?? "").is("deleted_at", null).maybeSingle();
  const matches: Record<string, number> = {};
  const routes: Record<string, string> = {};
  const problems: Record<string, string> = {};
  let failed = false;
  const list = rows.slice(0, 200);
  for (let i = 0; i < list.length; i += 10) {
    await Promise.all(list.slice(i, i + 10).map(async (r) => {
      const employee = r.employeeId || me?.id;
      const route = `${r.kind}|${r.projectId}|${r.employeeId}`;
      if (r.employeeId !== "?" && !(route in routes)) {
        routes[route] = "";
        const { data, error } = await expenseRpc(supabase, "expense_route_preview", { p_kind: r.kind, p_project: r.projectId || null, p_employee: r.employeeId || null });
        if (error) failed = true; else routes[route] = String(data ?? "");
      }
      if (r.employeeId === "?" || !/^\d{4}-\d{2}-\d{2}$/.test(r.date)) return;                  // unresolved rows are checked once they are chosen
      const may = await expenseRpc(supabase, "expense_row_problem", { p_employee: r.employeeId || null, p_project: r.kind === "project" ? r.projectId || null : null, p_on: r.date });
      if (may.error) failed = true; else if (typeof may.data === "string" && may.data) problems[r.key] = may.data;
      if (!employee || !(Number(r.amount) > 0) || !/^[A-Z]{3}$/.test(r.currency)) return;
      const { data, error } = await expenseRpc(supabase, "expense_matches", { p_employee: employee, p_amount: Number(r.amount), p_currency: r.currency, p_date: r.date });
      if (error) failed = true; else if (Array.isArray(data) && data.length > 0) matches[r.key] = data.length;
    }));
  }
  return { matches, routes, problems, failed };
}
