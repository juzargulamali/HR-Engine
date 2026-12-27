import Link from "next/link";
import { EmploymentStatusBadge } from "@/components/hr/status";
import { listHeading } from "./list-heading";
import { ClickableRow } from "@/components/workspace/clickable-row";
import { RememberList } from "@/components/workspace/list-memory";
import { ListToolbar } from "@/components/workspace/list-toolbar";
import { hasRoleAnyScope, isCLevel, isFinance, isSysAdmin } from "@enginious-hr/domain";
import type { EmploymentStatus } from "@/types/database.types";
import { getCurrentSession } from "@/lib/auth/session";
import { createClient } from "@/lib/supabase/server";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { Badge } from "@/components/ui/badge";
import { buttonVariants } from "@/components/ui/button";
import { InfoHint } from "@/components/ui/info-hint";
import { loadDirectoryExceptions } from "@/lib/hr/directory-data";
import { idsWithStatus, readAutomationStatus, readBalanceStatuses, rowOverall, type RpcClient } from "@/lib/hr/leaveBalanceData";
import { automationLine, balanceShortcutLabel, BALANCE_FILTER_VALUES, filterToStatus, type BalanceFilter } from "@/lib/hr/leaveBalances";
import { BalanceStatusBadge } from "./[id]/balance-status-badge";
import { cn } from "@/lib/utils";
import { EmptyState } from "@/components/ui/empty-state";
import { LoadError } from "@/components/workspace/states";

export const metadata = { title: "Employees" };

const PAGE_SIZE = 20;
const STATUS_VALUES: EmploymentStatus[] = ["active", "on_leave", "suspended", "terminated"];

interface EmployeesSearchParams {
  deleted?: string;
  q?: string;
  company?: string;
  status?: string;
  /** Leave balance confirmation filter (HR Admins only): pending | confirmed | review. */
  balances?: string;
  page?: string;
}

export default async function EmployeesPage({ searchParams }: { searchParams: Promise<EmployeesSearchParams> }) {
  const params = await searchParams;
  const session = await getCurrentSession();
  if (!session) return null;

  // hasRoleAnyScope, not a bare isHrAdmin(grants) — hr_admin is always
  // company-scoped (a real grant's companyId is never null), so an unscoped
  // isHrAdmin() check can never match a real HR Admin at all; this page
  // spans however many companies the admin holds hr_admin on, so "in some
  // company" (not a specific one) is the right question here, same as
  // nav-groups.ts's own showInsightsLinks check.
  const isHrAdminSomewhere = hasRoleAnyScope(session.grants, "hr_admin");
  const canManageAnyCompany = isHrAdminSomewhere || isSysAdmin(session.grants);
  // Finance/CEO/CTO see every employee in every company they hold that role
  // on too (employees_select has no manager-chain restriction for them),
  // but unlike HR Admin/Sys Admin they can't manage the roster — a distinct
  // caption from both "you administer this" and "your reports only".
  const isCompanyWideViewer = !canManageAnyCompany && (isFinance(session.grants) || isCLevel(session.grants));
  const showDeleted = canManageAnyCompany && params.deleted === "1";

  const supabase = await createClient();
  const { data: companies, error: companiesError } = await supabase.from("companies").select("id, legal_name");
  if (companiesError) return <LoadError what="the employees" retryHref="/employees" />;
  const companyName = new Map((companies ?? []).map((c) => [c.id, c.legal_name]));

  // Every filter is validated/clamped server-side before it ever reaches a
  // query — an invalid company id, status, or page number falls back to
  // "no filter"/page 1 rather than erroring or reaching Supabase unchecked.
  const company = params.company && companyName.has(params.company) ? params.company : "";
  const status = params.status && (STATUS_VALUES as string[]).includes(params.status) ? (params.status as EmploymentStatus) : "";
  const q = (params.q ?? "").trim().slice(0, 100);
  const page = Math.max(1, Number.parseInt(params.page ?? "1", 10) || 1);
  const offset = (page - 1) * PAGE_SIZE;

  // Leave balance confirmation: one read of the status of every eligible employee of the companies this HR Admin administers (the database decides who is
  // included), used for the per-row indicator, the filter and the setup flags. A failed read says so; it is never shown as "no one".
  const balanceFilter: BalanceFilter | "" = isHrAdminSomewhere && params.balances && (BALANCE_FILTER_VALUES as readonly string[]).includes(params.balances) ? (params.balances as BalanceFilter) : "";
  const rpc = supabase as unknown as RpcClient;
  const [statusRead, automationRead] = isHrAdminSomewhere ? await Promise.all([readBalanceStatuses(rpc, company || null), readAutomationStatus(rpc)]) : [null, null];
  if (balanceFilter && statusRead && !statusRead.byEmployee) return <LoadError what="the leave balance status" retryHref="/employees" note="The filter cannot be applied until it loads. This is a problem loading the information, not an empty list." />;
  const statusByEmployee = statusRead?.byEmployee ?? null;

  const applyFilters = <Q extends { is: (c: string, v: null) => Q; eq: (c: string, v: string) => Q; or: (f: string) => Q }>(base: Q): Q => {
    let query = base;
    if (!showDeleted) query = query.is("deleted_at", null);
    if (company) query = query.eq("company_id", company);
    if (status) query = query.eq("employment_status", status);
    // Search by name or employee number. Each typed word must match the first name, the last name or the number (so "riya rigger" and "E010" both work); the
    // words are stripped of the characters PostgREST's filter mini-language treats specially (`,()`) first, so text can never be read as filter syntax.
    // Personal e-mail is deliberately not searched: the list does not show it.
    for (const word of q.split(/\s+/).map((w) => w.replace(/[,()*%\\]/g, "")).filter(Boolean).slice(0, 5)) {
      query = query.or(`first_name.ilike.%${word}%,last_name.ilike.%${word}%,employee_number.ilike.%${word}%`);
    }
    return query;
  };

  let pageIds: string[] | null = null;
  let filteredTotal: number | null = null;
  if (balanceFilter && statusByEmployee) {
    // The status read is the authority for who is in the filter; the other filters (company, status, search, deleted) are applied to the ids in the database,
    // so the list stays correct without putting hundreds of ids into one address.
    const wanted = new Set(idsWithStatus(statusByEmployee, filterToStatus(balanceFilter)));
    const matching: string[] = [];
    for (let from = 0; ; from += 1000) {
      const { data: chunk, error: chunkError } = await applyFilters(supabase.from("employees").select("id").order("id")).range(from, from + 999);
      if (chunkError) return <LoadError what="the employees" retryHref="/employees" />;
      for (const r of chunk ?? []) if (wanted.has(r.id)) matching.push(r.id);
      if (!chunk || chunk.length < 1000) break;
    }
    filteredTotal = matching.length;
    pageIds = matching.slice(offset, offset + PAGE_SIZE);
  }

  let query = applyFilters(
    supabase
      .from("employees")
      .select("id, first_name, last_name, employee_number, job_title, employment_status, company_id, country_code, manager_id, user_id, deleted_at", { count: "exact" })
      .order("first_name")
      .order("id"), // stable tie-breaker so paging never skips/repeats a row when names collide
  );
  if (pageIds) query = query.in("id", pageIds.length > 0 ? pageIds : ["00000000-0000-0000-0000-000000000000"]);
  if (!pageIds) query = query.range(offset, offset + PAGE_SIZE - 1);

  const { data: employees, count, error: employeesError } = await query;
  // A failed read is not "No employees match these filters".
  if (employeesError) return <LoadError what="the employees" retryHref="/employees" />;
  const total = filteredTotal ?? count;
  const totalPages = total ? Math.max(1, Math.ceil(total / PAGE_SIZE)) : 1;
  // Actionable flags for the people on this page that the viewer manages (none for anyone else); a failed read only hides a flag.
  const exceptions = await loadDirectoryExceptions(
    supabase,
    (employees ?? []).filter((e) => !e.deleted_at),
    session.grants,
    statusByEmployee ? new Map([...statusByEmployee].map(([id, r]) => [id, { annual: r.annual_status, recovery: r.recovery_status }])) : null,
  );

  function pageHref(overrides: Partial<EmployeesSearchParams>) {
    const merged: EmployeesSearchParams = { deleted: params.deleted, q, company, status, balances: balanceFilter, page: String(page), ...overrides };
    const next = new URLSearchParams();
    for (const [key, value] of Object.entries(merged)) {
      if (value) next.set(key, value);
    }
    const qs = next.toString();
    return qs ? `/employees?${qs}` : "/employees";
  }

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h1 className="text-2xl font-semibold">Employees</h1>
          <p className="text-muted-foreground">
            {canManageAnyCompany
              ? "Everyone you administer."
              : isCompanyWideViewer
                ? "Everyone in your company."
                : "You and the people who report to you."}
          </p>
        </div>
        <div className="flex flex-wrap gap-2">
          {canManageAnyCompany ? (
            <Link href={pageHref({ deleted: showDeleted ? undefined : "1", page: "1" })} className={cn(buttonVariants({ variant: "outline", size: "sm" }))}>
              {showDeleted ? "Hide deleted" : "Show deleted"}
            </Link>
          ) : null}
          {canManageAnyCompany ? (
            <a href="/api/reports/headcount" className={cn(buttonVariants({ variant: "outline", size: "sm" }))}>
              Download CSV
            </a>
          ) : null}
          {isHrAdminSomewhere ? (
            <Link href="/employees/new" className={cn(buttonVariants({ size: "sm" }))} data-testid="add-employee">
              Add employee
            </Link>
          ) : null}
        </div>
      </div>

      <ListToolbar
        search={{ value: q, placeholder: "Search by name or employee number", label: "Search employees" }}
        resetKeys={["page"]}
        clearHref={pageHref({ q: undefined, company: undefined, status: undefined, balances: undefined, page: "1" })}
        filters={[
          ...(companies && companies.length > 1 ? [{ name: "company", label: "Company", value: company, options: [{ value: "", label: "All" }, ...companies.map((c) => ({ value: c.id, label: c.legal_name }))] }] : []),
          { name: "status", label: "Status", value: status, options: [{ value: "", label: "All" }, ...STATUS_VALUES.map((s) => ({ value: s, label: s.replace(/_/g, " ") }))] },
          ...(isHrAdminSomewhere ? [{ name: "balances", label: "Leave balances", value: balanceFilter, options: [{ value: "", label: "All" }, { value: "pending", label: "Pending" }, { value: "confirmed", label: "Confirmed" }, { value: "review", label: "Needs review" }] }] : []),
        ]}
      />
      <RememberList section="employees" />
      {isHrAdminSomewhere ? (
        <div className="space-y-1 text-sm text-muted-foreground" data-testid="balances-automation">
          {statusRead?.error ? <p className="text-warning" data-testid="balances-status-error">{statusRead.error} The Leave balances column is hidden until it loads; this is not zero.</p> : null}
          {automationRead?.jobs ? automationRead.jobs.map((j) => <p key={j.job}>{automationLine(j)}</p>) : <p className="text-warning" data-testid="automation-error">{automationRead?.error ?? "Could not load the automation status."}</p>}
        </div>
      ) : null}

      <Card>
        <CardHeader>
          <CardTitle>
            {listHeading(showDeleted, status)}
            {total != null ? ` (${total} total)` : ""}
          </CardTitle>
        </CardHeader>
        <CardContent className="space-y-4">
          <Table stack>
            <TableHeader>
              <TableRow>
                <TableHead>Name</TableHead>
                <TableHead>Job title</TableHead>
                <TableHead>Company</TableHead>
                <TableHead>Status</TableHead>
                {statusByEmployee ? (
                  <TableHead>
                    <span className="inline-flex items-center gap-1">
                      Leave balances
                      <InfoHint label="Leave balances">Pending: HR has not confirmed the remaining days yet. Confirmed: confirmed for both Annual and Recovery Leave. Needs review: something needs HR attention. Open the person to confirm; there is no bulk confirmation.</InfoHint>
                    </span>
                  </TableHead>
                ) : null}
                <TableHead>
                  <span className="inline-flex items-center gap-1">
                    Needs attention
                    <InfoHint label="Needs attention">Setup that is still to do, documents that have expired or are about to, and changes that are scheduled. Each one opens the form that completes it. You see these only for people you manage.</InfoHint>
                  </span>
                </TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {(employees ?? []).map((e) => (
                <ClickableRow key={e.id} href={`/employees/${e.id}`}>
                  <TableCell className="min-w-0 break-words font-medium">
                    <Link href={`/employees/${e.id}`} className="hover:underline">
                      {e.first_name} {e.last_name}
                    </Link>
                    <span className="ml-2 font-mono text-xs font-normal text-muted-foreground" data-testid="employee-number">{e.employee_number}</span>
                    {e.deleted_at ? (
                      <Badge variant="destructive" className="ml-2 text-xs">
                        deleted
                      </Badge>
                    ) : null}
                  </TableCell>
                  <TableCell className="min-w-0 break-words">{e.job_title ?? "—"}</TableCell>
                  <TableCell className="min-w-0 break-words">{companyName.get(e.company_id) ?? "—"}</TableCell>
                  <TableCell>
                    <EmploymentStatusBadge status={e.employment_status} />
                  </TableCell>
                  {statusByEmployee ? (
                    <TableCell data-testid="employee-balance-status">
                      {statusByEmployee.get(e.id) ? (
                        <Link
                          href={`/employees/${e.id}?tab=leave&step=opening-balances#opening-balances`}
                          className="inline-flex min-h-11 min-w-11 items-center hover:underline"
                          aria-label={balanceShortcutLabel(`${e.first_name} ${e.last_name}`, statusByEmployee.get(e.id)!.annual_status, statusByEmployee.get(e.id)!.recovery_status)}
                          data-testid="balance-shortcut"
                        >
                          <BalanceStatusBadge status={rowOverall(statusByEmployee.get(e.id)!)} />
                        </Link>
                      ) : <span className="text-sm text-muted-foreground">—</span>}
                    </TableCell>
                  ) : null}
                  <TableCell>
                    <div className="flex flex-wrap gap-1.5" data-testid="employee-exceptions">
                      {(exceptions.get(e.id) ?? []).map((x) => (
                        <Link
                          key={x.key}
                          href={x.href}
                          className={cn(
                            "inline-flex items-center rounded-full border px-2.5 py-1 text-xs font-medium hover:underline in-[.os-signature]:pointer-coarse:min-h-[40px]",
                            x.tone === "attention" ? "border-warning/50 bg-warning/10 text-warning" : "border-border bg-secondary/60 text-muted-foreground",
                          )}
                        >
                          {x.label}
                        </Link>
                      ))}
                      {(exceptions.get(e.id) ?? []).length === 0 ? <span className="text-sm text-muted-foreground">—</span> : null}
                    </div>
                  </TableCell>
                </ClickableRow>
              ))}
              {(employees ?? []).length === 0 ? (
                <TableRow>
                  <TableCell colSpan={6}>
                    <EmptyState
                      dense
                      title="No employees match these filters."
                      description={q || company || status || balanceFilter ? "Try clearing a filter." : "No employees to show."}
                    />
                  </TableCell>
                </TableRow>
              ) : null}
            </TableBody>
          </Table>

          <div className="flex items-center justify-between text-sm text-muted-foreground pe-14">
            <span>
              Page {page} of {totalPages}
            </span>
            <div className="flex gap-2">
              <Link
                href={pageHref({ page: String(Math.max(1, page - 1)) })}
                aria-disabled={page <= 1}
                className={cn(buttonVariants({ variant: "outline", size: "sm" }), page <= 1 && "pointer-events-none opacity-50")}
              >
                Previous
              </Link>
              <Link
                href={pageHref({ page: String(Math.min(totalPages, page + 1)) })}
                aria-disabled={page >= totalPages}
                className={cn(buttonVariants({ variant: "outline", size: "sm" }), page >= totalPages && "pointer-events-none opacity-50")}
              >
                Next
              </Link>
            </div>
          </div>
        </CardContent>
      </Card>
    </div>
  );
}
