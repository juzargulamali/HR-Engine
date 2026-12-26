import Link from "next/link";
import { PageHeader, Panel, Muted } from "@/components/projects/parts";
import { AccessNotice } from "@/components/os/access-notice";
import { AppointForm, EndAppointmentButton } from "@/components/people-access/appointments";
import { getCurrentSession } from "@/lib/auth/session";
import { createClient } from "@/lib/supabase/server";
import { createAdminClient } from "@/lib/supabase/admin";

export const metadata = { title: "Country CEO and CTO appointments" };

// For the two verified global founders only: appoint and end a country CEO or CTO, one company at a time (Round 2, row 98 enforces it).
export default async function AppointmentsPage() {
  const session = await getCurrentSession();
  if (!session) return null;
  const supabase = await createClient();
  const founder = await supabase.rpc("is_global_founder");
  if (founder.error) return <AccessNotice title="Country CEO and CTO appointments">Could not check your access, so this page could not load. Reload to try again.</AccessNotice>;
  if (founder.data !== true) return <AccessNotice title="Country CEO and CTO appointments">Only the CEO and CTO can appoint or end a country CEO or CTO.</AccessNotice>;

  const admin = createAdminClient();
  const [grants, people, companies] = await Promise.all([
    supabase.from("user_roles").select("id, user_id, role, company_id").in("role", ["ceo", "cto"]).not("company_id", "is", null).is("revoked_at", null),
    admin.from("profiles").select("id, full_name, email").eq("account_status", "active").order("full_name").limit(500),
    admin.from("companies").select("id, legal_name").order("legal_name"),
  ]);
  if (grants.error || people.error || companies.error) return <AccessNotice title="Country CEO and CTO appointments">Could not load the appointments. Reload to try again; nothing was changed.</AccessNotice>;
  const name = new Map((people.data ?? []).map((p) => [p.id, p.full_name ?? p.email]));
  const co = new Map((companies.data ?? []).map((c) => [c.id, c.legal_name]));
  const rows = (grants.data ?? []).map((g) => ({ id: g.id, who: name.get(g.user_id) ?? "Unknown person", role: g.role === "ceo" ? "CEO" : "CTO", company: co.get(g.company_id as string) ?? "Unknown company" }));

  return (
    <div className="space-y-6">
      <Link href="/people-access" className="inline-block text-sm text-muted-foreground underline-offset-2 hover:text-foreground hover:underline">&larr; Back to People &amp; Access</Link>
      <PageHeader title="Country CEO and CTO appointments" description="Appoint or end a country CEO or CTO for one company. The global CEO and CTO posts are fixed and are not changed here." />
      <div className="grid gap-6 lg:grid-cols-2">
        <Panel title="Appoint">
          <AppointForm people={(people.data ?? []).filter((p) => p.id !== session.userId).map((p) => ({ id: p.id, name: p.full_name ?? p.email }))} companies={(companies.data ?? []).map((c) => ({ id: c.id, name: c.legal_name }))} />
        </Panel>
        <Panel title="Current appointments">
          {rows.length === 0 ? <Muted>No country CEO or CTO is appointed.</Muted> : (
            <ul className="divide-y">{rows.map((r) => (
              <li key={r.id} className="flex flex-wrap items-center justify-between gap-2 py-2">
                <span className="text-sm"><strong>{r.who}</strong>, {r.role} of {r.company}</span>
                <EndAppointmentButton grantId={r.id} label={`${r.who}, ${r.role} of ${r.company}`} />
              </li>))}</ul>
          )}
        </Panel>
      </div>
    </div>
  );
}
