import { getCurrentSession } from "@/lib/auth/session";
import { viewerTimeZone } from "@/lib/format/business-date";
import { createClient } from "@/lib/supabase/server";
import { companyToday, expenseRpc, type Colleague, type ExpenseJob } from "@/lib/expenses/data";
import { BackLink } from "@/components/workspace/list-memory";
import { LoadError } from "@/components/workspace/states";
import { ImportExpenses } from "./import-expenses";
import { UnusedUploads, type UnusedUpload } from "../unused-uploads";

export const metadata = { title: "Add several expenses" };

export default async function ImportExpensesPage({ searchParams }: { searchParams: Promise<{ batch?: string }> }) {
  const session = await getCurrentSession();
  if (!session) return null;
  const supabase = await createClient();
  const [jobs, people, batches, company, unused] = await Promise.all([
    expenseRpc(supabase, "expense_jobs", { p_query: null }),
    expenseRpc(supabase, "expense_colleagues", { p_query: null }),
    expenseRpc(supabase, "expense_batch_list"),
    session.employeeId ? supabase.from("employees").select("first_name, last_name, employee_number, companies(default_currency)").eq("id", session.employeeId).maybeSingle() : Promise.resolve({ data: null, error: null }),
    expenseRpc(supabase, "expense_unused_uploads"),
  ]);
  const me = company.data as { first_name: string; last_name: string; employee_number: string; companies: { default_currency: string } | null } | null;
  const currency = me?.companies?.default_currency;
  return (
    <div className="space-y-5">
      <BackLink section="reimbursements" fallback="/reimbursements">Back to reimbursements</BackLink>
      <h1 className="text-2xl font-semibold">Add several expenses</h1>
      {!session.employeeId ? <p>No employee record is linked to your account.</p>
        : jobs.error || people.error || batches.error || !currency ? <LoadError what="your jobs, people and saved imports" retryHref="/reimbursements/import" />
        : <ImportExpenses self={{ name: `${me!.first_name} ${me!.last_name}`, employee_number: me!.employee_number }} jobs={jobs.data as ExpenseJob[]} people={people.data as Colleague[]} saved={(batches.data ?? []) as { id: string; file_name: string | null; created_at: string; rows: number; version: number }[]}
            currency={currency} today={await companyToday(supabase, session.employeeId)} open={(await searchParams).batch ?? null} />}
      {!session.employeeId ? null : unused.error ? <LoadError what="your unused uploads" retryHref="/reimbursements/import" /> : <UnusedUploads files={(unused.data ?? []) as UnusedUpload[]} timeZone={await viewerTimeZone(supabase, session.employeeId)} />}
    </div>
  );
}
