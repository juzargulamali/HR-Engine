import Link from "next/link";
import { redirect } from "next/navigation";
import { getCurrentSession } from "@/lib/auth/session";
import { createClient } from "@/lib/supabase/server";
import { longDate } from "@/lib/hr/exit";
import { isCaseList, notInstalled } from "@/lib/hr/lifecycle";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { LoadError } from "@/components/workspace/states";
import { LifecycleForm } from "@/components/hr/lifecycle-form";
import { CaseCard } from "./case-card";

export const metadata = { title: "Resignation and employment cases" };

/**
 * Resignation (the person's own) and every employment case the signed-in person takes part in. What is listed, and what each row carries, is decided
 * by the database (lc_cases): a confidential termination is simply not there for anyone who may not know about it.
 */
export default async function EmploymentPage({ searchParams }: { searchParams: Promise<{ employee?: string }> }) {
  const session = await getCurrentSession();
  if (!session) redirect("/login");
  const { employee } = await searchParams;
  const only = employee && /^[0-9a-f-]{36}$/i.test(employee) ? employee : null;
  const supabase = await createClient();
  const [{ data, error }, me] = await Promise.all([
    supabase.rpc("lc_cases", { p_employee_id: only }),
    session.employeeId ? supabase.from("employees").select("id, employment_status, country_code").eq("id", session.employeeId).maybeSingle() : Promise.resolve({ data: null, error: null }),
  ]);
  const cases = !error && isCaseList(data) ? data : null;
  // names for recording cover: only HR sees the form, and the database checks the colleague again
  const coverNeeded = cases?.some((c) => c.viewer.hr && !c.viewer.subject && c.kind === "resignation" && ["open", "scheduled"].includes(c.status));
  const colleaguesRes = coverNeeded ? await supabase.from("employees").select("id, first_name, last_name").is("deleted_at", null).neq("employment_status", "terminated").not("user_id", "is", null).order("first_name").limit(500) : null;
  const colleagues = (colleaguesRes?.data ?? []).map((e) => ({ value: e.id, label: `${e.first_name} ${e.last_name}` }));
  const mine = cases?.filter((c) => c.viewer.subject) ?? [];
  const others = cases?.filter((c) => !c.viewer.subject) ?? [];
  const canResign = !only && me.data && me.data.employment_status !== "terminated" && !mine.some((c) => c.kind === "resignation" && !["withdrawn", "rejected", "closed"].includes(c.status));

  return (
    <div className="max-w-3xl space-y-6">
      <div>
        <h1 className="text-2xl font-semibold">Resignation and employment cases</h1>
        {only ? <p className="text-sm"><Link href="/employment" className="underline underline-offset-2">Show all cases</Link></p> : null}
      </div>
      {cases === null ? (
        <LoadError what="the employment cases" retryHref="/employment" note={notInstalled(error) ? "This needs database update 108, which is not installed here yet." : "This does not mean there are none."} />
      ) : (
        <>
          {canResign ? (
            <Card data-testid="resign-card">
              <CardHeader><CardTitle>Resign</CardTitle></CardHeader>
              <CardContent className="space-y-3">
                <p className="text-sm text-muted-foreground">Sent privately to HR and your manager. The CEO and CTO are told only that it was recorded. Your employment does not change until HR confirms the final arrangements. To take it back later you ask HR.</p>
                <details>
                  <summary className="min-h-11 cursor-pointer text-sm font-medium">Send my resignation</summary>
                  <div className="mt-3">
                    <LifecycleForm step="resign" submit="Send resignation" fields={[
                      { name: "lastDay", label: "Proposed last day", type: "date", required: true },
                      { name: "reason", label: "Reason (optional)", type: "textarea" },
                      { name: "letterRef", label: "Where your letter is kept (optional)" },
                    ]} />
                  </div>
                </details>
              </CardContent>
            </Card>
          ) : null}
          {mine.map((c) => <CaseCard key={c.id} c={c} longDate={longDate} />)}
          {others.map((c) => <CaseCard key={c.id} c={c} longDate={longDate} colleagues={colleagues} />)}
          {cases.length === 0 ? <p className="text-sm text-muted-foreground" data-testid="no-cases">There is no case for you to see.</p> : null}
        </>
      )}
    </div>
  );
}
