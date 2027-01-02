import Link from "next/link";
import { PRESETS, REPORTS, queryString, readQuery, type Preset, type ReportKey } from "@/lib/reports/model";
import { readReport, readReportOptions } from "@/lib/reports/read";
import { Alert } from "@/components/ui/alert";
import { Button, buttonVariants } from "@/components/ui/button";
import { Card, CardContent } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Select } from "@/components/ui/select";
import { LoadError } from "@/components/workspace/states";
import { cn } from "@/lib/utils";
import { ReportTable } from "./report-table";
import { CompanyMemory } from "./company-memory";

export const metadata = { title: "Reports & Statements" };
const PAGE_SIZE = 30;

const STATUS: Partial<Record<ReportKey, [string, string][]>> = {
  directory: [["active", "Active"], ["former", "Former"]],
  leave: [["annual", "Annual Leave"], ["unpaid", "Unpaid leave"], ["sick", "Sick leave"]],
  recovery: [["earned", "Earned"], ["redeemed", "Used"], ["expired", "Expired"], ["adjustment", "Adjusted or forfeited"]],
  attendance: [["recorded", "Recorded"], ["exception", "With exceptions"]],
  payroll: [["draft", "Draft"], ["submitted", "Submitted"], ["pending_approval", "Waiting for approval"], ["approved", "Approved"], ["sent", "Sent"]],
  reimbursements: [["submitted", "Submitted"], ["outstanding", "Approved, outstanding"], ["reconciled", "Reconciled"], ["paid_directly", "Reimbursed directly"], ["direct_not_confirmed", "Held for direct payment"], ["reversal_held", "Held: bank reversal"], ["in_final_settlement", "Included in final settlement"], ["settlement_paid", "Paid with the final settlement"], ["settlement_unconfirmed", "Finance needs to confirm payment"], ["company_card", "Company card"], ["company_bill", "Billed to the company"], ["advance", "Cash advance"], ["outside_employment", "Held: date outside employment"], ["rejected", "Rejected"]],
  loans: [["loan", "Loan"], ["cash_advance", "Cash advance"]],
  internship: [["active", "Active"], ["expiring", "Ending within 30 days"], ["expired", "Awaiting a decision"], ["completed", "Completed"], ["converted", "Converted"]],
  movements: [["Joined", "Joined"], ["Rehired", "Rehired"], ["Resigned", "Resigned"], ["Terminated", "Terminated"], ["Internship extended", "Extensions"], ["Converted from intern", "Conversions"]],
};

export default async function ReportsPage({ searchParams }: { searchParams: Promise<Record<string, string | undefined>> }) {
  const params = await searchParams;
  const asked = readQuery(params);
  const opts = await readReportOptions(asked.company);
  if ("error" in opts) {
    return opts.error === "not_installed"
      ? <Alert variant="warning">Reports need database update 111, which is not installed here yet. Nothing is missing from the records.</Alert>
      : <LoadError what="the reports" retryHref="/reports" />;
  }
  const { options, today } = opts;
  const available = options.reports ?? [];
  if (available.length === 0) return <Alert>No reports are available to your account.</Alert>;

  const chosen = available.find((r) => r.key === asked.report) ?? available[0]!;
  const companyIds = options.companies.map((c) => c.id);
  // start with the person's own company; with several and no company of their own, ask rather than guess
  const company = asked.company && (asked.company === "all" || companyIds.includes(asked.company)) ? asked.company : options.own_company && companyIds.includes(options.own_company) ? options.own_company : companyIds.length === 1 ? companyIds[0]! : "";
  const query = { ...asked, report: chosen.key, company: company || undefined };
  const page = Math.max(1, Number(params.page) || 1);
  const read = company ? await readReport(query, today, "screen", page, PAGE_SIZE) : null;
  const pages = read && "data" in read ? Math.max(1, Math.ceil(read.data.total_rows / PAGE_SIZE)) : 1;
  const inCompany = <T extends { company: string }>(list: T[]) => (company && company !== "all" ? list.filter((x) => x.company === company) : list);

  return (
    <div className="space-y-5">
      <CompanyMemory allowed={companyIds} />
      <div>
        <h1 className="text-2xl font-semibold">Reports &amp; Statements</h1>
        <p className="text-sm text-muted-foreground">Read-only. Made when you ask, from the records as they are now. Corrections are made on the record itself, never here.</p>
      </div>
      <nav aria-label="Reports" className="flex flex-wrap gap-2">
        {available.map((r) => (
          <Link key={r.key} href={`/reports?${queryString({ ...query, report: r.key, status: undefined })}`} aria-current={r.key === chosen.key ? "page" : undefined}
            className={cn(buttonVariants({ variant: r.key === chosen.key ? "default" : "outline", size: "sm" }), "min-h-11")}>
            {REPORTS[r.key]}
          </Link>
        ))}
      </nav>
      <Card>
        <CardContent className="pt-5">
          <form method="get" action="/reports" className="grid gap-3 sm:grid-cols-3 lg:grid-cols-4" aria-label="Report filters">
            <input type="hidden" name="report" value={chosen.key} />
            <Field id="preset" label="Period">
              <Select id="preset" name="preset" defaultValue={query.preset} className="min-h-11">
                {(Object.keys(PRESETS) as Preset[]).map((k) => <option key={k} value={k}>{PRESETS[k]}</option>)}
              </Select>
            </Field>
            <Field id="from" label="From (custom dates)"><Input id="from" type="date" name="from" defaultValue={query.from} className="min-h-11" /></Field>
            <Field id="to" label="To (custom dates)"><Input id="to" type="date" name="to" defaultValue={query.to} className="min-h-11" /></Field>
            <Field id="company" label="Company">
              <Select id="company" name="company" defaultValue={company} className="min-h-11" required>
                {company ? null : <option value="">Choose a company</option>}
                {options.companies.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}
                {companyIds.length > 1 ? <option value="all">All my companies</option> : null}
              </Select>
            </Field>
            <Field id="employee" label="Employee">
              <Select id="employee" name="employee" defaultValue={query.employee ?? ""} className="min-h-11">
                <option value="">Everyone I can see</option>
                {inCompany(options.people).map((p) => <option key={p.id} value={p.id}>{p.name} ({p.number})</option>)}
              </Select>
            </Field>
            {options.departments.length > 0 ? (
              <Field id="department" label="Department">
                <Select id="department" name="department" defaultValue={query.department ?? ""} className="min-h-11">
                  <option value="">All</option>
                  {inCompany(options.departments).map((d) => <option key={d.id} value={d.id}>{d.name}</option>)}
                </Select>
              </Field>
            ) : null}
            {options.managers.length > 0 ? (
              <Field id="manager" label="Manager">
                <Select id="manager" name="manager" defaultValue={query.manager ?? ""} className="min-h-11">
                  <option value="">All</option>
                  {options.managers.map((m) => <option key={m.id} value={m.id}>{m.name}</option>)}
                </Select>
              </Field>
            ) : null}
            <Field id="type" label="Employment type">
              <Select id="type" name="type" defaultValue={query.type ?? ""} className="min-h-11">
                <option value="">All</option><option value="full_time">Full time</option><option value="part_time">Part time</option><option value="contractor">Contractor</option><option value="intern">Intern</option>
              </Select>
            </Field>
            <Field id="employment" label="Employment">
              <Select id="employment" name="employment" defaultValue={query.employment ?? "all"} className="min-h-11">
                <option value="all">Current and former</option><option value="active">Current only</option><option value="former">Former only</option>
              </Select>
            </Field>
            {STATUS[chosen.key] ? (
              <Field id="status" label="Status">
                <Select id="status" name="status" defaultValue={query.status ?? ""} className="min-h-11">
                  <option value="">All</option>
                  {STATUS[chosen.key]!.map(([v, l]) => <option key={v} value={v}>{l}</option>)}
                </Select>
              </Field>
            ) : null}
            <div className="flex items-end"><Button type="submit" className="min-h-11">Show report</Button></div>
          </form>
        </CardContent>
      </Card>

      {!company ? <Alert>Choose a company to see the report.</Alert> : read && "error" in read ? <Alert variant="destructive" role="alert">{read.error}</Alert> : read ? (
        <section className="space-y-3" data-testid="report">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <p className="text-sm text-muted-foreground" data-testid="report-count">
              {REPORTS[chosen.key]}, {read.period.from} to {read.period.to}: {read.data.total_rows === 0 ? "no records for this period and these filters." : `${read.data.total_rows} row${read.data.total_rows === 1 ? "" : "s"}.`}
            </p>
            {chosen.download ? (
              <div className="flex flex-wrap gap-2" data-testid="report-downloads">
                <a className={cn(buttonVariants({ variant: "outline", size: "sm" }), "min-h-11")} href={`/api/reports/statement?${queryString(query, { format: "excel" })}`}>Download Excel</a>
                <a className={cn(buttonVariants({ variant: "outline", size: "sm" }), "min-h-11")} href={`/api/reports/statement?${queryString(query, { format: "pdf" })}`}>Download PDF</a>
                <a className={cn(buttonVariants({ variant: "outline", size: "sm" }), "min-h-11")} href={`/reports/print?${queryString(query)}`}>Print view</a>
              </div>
            ) : null}
          </div>
          {chosen.download && chosen.limited ? <p className="text-sm text-muted-foreground" data-testid="download-scope">A downloaded or printed copy holds only the records you may download, which can be fewer than the screen shows.</p> : null}
          {read.data.total_rows > 0 ? <ReportTable data={read.data} /> : null}
          {pages > 1 ? (
            <nav aria-label="Pages" className="flex items-center gap-3 text-sm">
              {page > 1 ? <Link className={cn(buttonVariants({ variant: "outline", size: "sm" }), "min-h-11")} href={`/reports?${queryString(query, { page: page - 1 })}`}>Previous</Link> : null}
              <span>Page {page} of {pages}</span>
              {page < pages ? <Link className={cn(buttonVariants({ variant: "outline", size: "sm" }), "min-h-11")} href={`/reports?${queryString(query, { page: page + 1 })}`}>Next</Link> : null}
            </nav>
          ) : null}
        </section>
      ) : null}
    </div>
  );
}

function Field({ id, label, children }: { id: string; label: string; children: React.ReactNode }) {
  return <div className="space-y-1.5"><Label htmlFor={id}>{label}</Label>{children}</div>;
}
