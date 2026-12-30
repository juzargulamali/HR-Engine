import Link from "next/link";
import { createClient } from "@/lib/supabase/server";
import { expenseRpc, money } from "@/lib/expenses/data";
import { LoadError } from "@/components/workspace/states";

type Cost = { claim_id: string; claimant: string; purpose: string | null; date: string; currency: string; amount: number; counted: number; state: "pending" | "cleared" | "in_final_expenses"; budget: string };
const STATE = { pending: "Pending review", cleared: "Cleared, not yet in final expenses", in_final_expenses: "Counted in final expenses" } as const;

/** Employee expenses charged to this project, each cost in one state only. Shown to the company's Finance and budget viewers (the database decides). */
export async function EmployeeCosts({ projectId }: { projectId: string }) {
  const { data, error } = await expenseRpc(await createClient(), "expense_project_costs", { p_project: projectId });
  if (error) return <LoadError what="the employee expenses on this project" />;
  // one line per cost: its parts on this project are added together, and what is already in the final expenses is shown once
  const byClaim = new Map<string, Cost>();
  for (const r of (data ?? []) as Cost[]) {
    const seen = byClaim.get(r.claim_id);
    byClaim.set(r.claim_id, seen ? { ...seen, amount: Number(seen.amount) + Number(r.amount) } : { ...r, amount: Number(r.amount), counted: Number(r.counted ?? 0) });
  }
  const rows = [...byClaim.values()];
  if (rows.length === 0) return null;
  const totals = new Map<string, number>();
  const add = (state: Cost["state"], currency: string, value: number) => { if (value > 0) totals.set(`${STATE[state]} (${currency})`, (totals.get(`${STATE[state]} (${currency})`) ?? 0) + value); };
  for (const r of rows) {
    const counted = Math.min(r.counted, r.amount);
    add("in_final_expenses", r.currency, counted);
    add(r.state, r.currency, r.amount - counted);
  }
  return (
    <section className="space-y-2" data-testid="employee-costs">
      <h2 className="text-lg font-semibold">Employee expenses</h2>
      <ul className="text-sm">{[...totals].map(([k, v]) => <li key={k}>{k}: <strong className="tabular-nums">{v.toFixed(2)}</strong></li>)}</ul>
      <ul className="divide-y divide-border text-sm">
        {rows.map((r) => (
          <li key={r.claim_id} className="flex flex-wrap justify-between gap-x-3 py-1.5">
            <Link href={`/reimbursements/${r.claim_id}`} className="min-w-0 break-words hover:underline">{r.date} · {r.claimant} · {r.purpose ?? ""}</Link>
            <span className="tabular-nums">{money(r.currency, r.amount)} · {STATE[r.state]}{r.counted > 0 && r.state !== "in_final_expenses" ? ` · ${money(r.currency, r.counted)} already in final expenses` : ""}{["over", "no_budget", "not_approved"].includes(r.budget) ? " · outside approved budget" : ""}</span>
          </li>
        ))}
      </ul>
    </section>
  );
}
