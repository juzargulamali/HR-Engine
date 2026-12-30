import Link from "next/link";
import { createClient } from "@/lib/supabase/server";
import { expenseRpc, money } from "@/lib/expenses/data";
import { LoadError } from "@/components/workspace/states";

import { costLines, costTotals, type Cost } from "./cost-lines";
const STATE = { pending: "Pending review", cleared: "Cleared, not yet in final expenses", in_final_expenses: "Counted in final expenses" } as const;

/** Employee expenses charged to this project, each cost in one state only. Shown to the company's Finance and budget viewers (the database decides). */
export async function EmployeeCosts({ projectId }: { projectId: string }) {
  const { data, error } = await expenseRpc(await createClient(), "expense_project_costs", { p_project: projectId });
  if (error) return <LoadError what="the employee expenses on this project" />;
  const rows = costLines((data ?? []) as Cost[]);
  if (rows.length === 0) return null;
  const totals = costTotals(rows);
  return (
    <section className="space-y-2" data-testid="employee-costs">
      <h2 className="text-lg font-semibold">Employee expenses</h2>
      <ul className="text-sm">{totals.map((t) => <li key={`${t.state}:${t.currency}`}>{STATE[t.state]}: <strong className="tabular-nums">{money(t.currency, t.value)}</strong></li>)}</ul>
      <ul className="divide-y divide-border text-sm">
        {rows.map((r) => (
          <li key={`${r.claim_id}:${r.currency}`} className="flex flex-wrap justify-between gap-x-3 py-1.5">
            <Link href={`/reimbursements/${r.claim_id}`} className="min-w-0 break-words hover:underline">{r.date} · {r.claimant} · {r.purpose ?? ""}</Link>
            <span className="tabular-nums">{money(r.currency, r.amount)} · {STATE[r.state]}{r.counted > 0 && r.state !== "in_final_expenses" ? ` · ${money(r.currency, r.counted)} already in final expenses` : ""}{["over", "no_budget", "not_approved"].includes(r.budget) ? " · outside approved budget" : ""}</span>
          </li>
        ))}
      </ul>
    </section>
  );
}
