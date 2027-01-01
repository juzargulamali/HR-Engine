import Link from "next/link";
import { dateText } from "@/lib/projects/format";
import { momentDateText } from "@/lib/format/business-date";
import { BackLink } from "@/components/workspace/list-memory";
import { loadHrQueue } from "@/lib/hr/queue-data";
import { EmploymentStatusBadge } from "@/components/hr/status";
import { notFound } from "next/navigation";
import { parseFocus } from "@/lib/hr/focus";
import type { ProfileViewer } from "@/lib/hr/profile-data";
import {
  hasRoleAnyScope,
  canDeleteOrRestoreEmployee,
  canEditEmployeeCore,
  canViewPrivateEmployeeFields,
  isDirectManagerOf,
  canManageAssets,
  canManageAttendance,
  canManageContracts,
  canManageEmployeeDocuments,
  canManageIdentityDocuments,
  canManageInsurance,
  canManageLoans,
  canRateGoal,
  canRecordCareerEvent,
  canViewAssetAssignments,
  canViewHrAlerts,
  getBusinessDateString,
  resolveCountryTimeZone,
  canViewAttendance,
  canViewCareerEvents,
  canViewCompensation,
  canViewContracts,
  canViewEmployeeDocuments,
  canViewEmployeeLeave,
  canViewFinalSettlement,
  canViewGoals,
  canViewIdentityDocuments,
  canViewInsurance,
  canViewLoans,
} from "@enginious-hr/domain";
import { getCurrentSession } from "@/lib/auth/session";
import { createClient } from "@/lib/supabase/server";
import { Badge } from "@/components/ui/badge";
import { Alert } from "@/components/ui/alert";
import { LoadError } from "@/components/workspace/states";
import { RestoreOrRemoveEmployeeButton } from "./restore-or-remove-employee-button";
import { ProfileTabs, type ProfileTab } from "./profile-tabs";
import type { PrivateFields } from "./edit-employee-form";
import { OverviewSection } from "./overview-section";
import { EmploymentExitSection, exitViewer } from "./employment-exit-section";
import { InternshipSection } from "./internship-section";
import { EmploymentSection } from "./employment-section";
import { CompensationTab } from "./compensation-tab";
import { LeaveSection } from "./leave-section";
import { DocumentsTab } from "./documents-tab";
import { InsuranceLoansTab } from "./insurance-loans-tab";
import { AssetsSection } from "./assets-section";
import { EmployeeEquipmentLink } from "@/components/inventory/planning/employee-equipment-link";
import { AttendanceSection } from "./attendance-section";
import { PerformanceSection } from "./performance-section";

export const metadata = { title: "Employee" };

export default async function EmployeeDetailPage({
  params,
  searchParams,
}: {
  params: Promise<{ id: string }>;
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const { id } = await params;
  const sp = await searchParams;
  const requestedTab = typeof sp.tab === "string" ? sp.tab : undefined;
  // Which step or form a setup or renewal link asks to open (see lib/hr/focus.ts); passed to the tab that owns the form.
  const focus = parseFocus(sp);
  // `?created=1&notice=` is set once by the create flow: a short sentence about any part of a new employee that could not be saved. Shown as plain text, length-capped.
  const justCreated = sp.created === "1";
  const createdNotice = typeof sp.notice === "string" ? sp.notice.slice(0, 300) : "";
  const session = await getCurrentSession();
  if (!session) return null;

  const supabase = await createClient();
  const { data: employee, error: employeeError } = await supabase
    .from("employees")
    .select(
      "id, first_name, last_name, job_title, employment_status, company_id, country_code, manager_id, department_id, hire_date, termination_date, deleted_at, user_id, recognised_prior_service_years, is_first_ever_employment, employment_type",
    )
    .eq("id", id)
    .maybeSingle();

  // "Not found" is only for a record that is absent or not visible; a failed read says it could not load.
  if (employeeError) return <LoadError what="this employee" retryHref={`/employees/${id}`} />;
  if (!employee) notFound();

  const isSelf = session.employeeId === employee.id;
  // Direct-report approximation only — see the note in
  // packages/domain/src/permissions/employees.ts on why the real
  // manager-chain check (is_manager_of) can't be mirrored client-side.
  // A genuine match needs a linked viewer AND an assigned manager: an unlinked login looking at a managerless employee is null === null and must not count (is_manager_of() in the database is false there too).
  const isManager = isDirectManagerOf(session.employeeId, employee.manager_id);

  // Only ever needed for the page header (company name) — cheap, single
  // row, kept eager. Everything else that used to load unconditionally here
  // (contracts, the linked-login lookup, the managers list) now loads only
  // when its own tab is selected.
  const { data: company, error: companyError } = await supabase
    .from("companies")
    .select("legal_name, default_currency")
    .eq("id", employee.company_id)
    .single();
  if (companyError) return <LoadError what="this employee" retryHref={`/employees/${id}`} />;
  const companyName = company?.legal_name ?? "";

  // Department name for the header line: read only when one is set, and only what the viewer's own access returns (a failed or empty read just leaves it unnamed).
  const { data: department } = employee.department_id
    ? await supabase.from("departments").select("name").eq("id", employee.department_id).maybeSingle()
    : { data: null };

  const canEditCore = canEditEmployeeCore(session.grants, employee.company_id);
  // Private profile fields (personal email, personal phone, full date of birth): the employee and HR Admin within the employee's company and country only.
  const canSeePrivate = canViewPrivateEmployeeFields(session.grants, employee.company_id, employee.country_code, isSelf);
  const canSeeContracts = canViewContracts(session.grants, employee.company_id, { isSelf, isManager });
  const canEditContracts = canManageContracts(session.grants, employee.company_id);
  const canSeeComp = canViewCompensation(session.grants, employee.company_id, isSelf);
  const canSeeCareerEvents = canViewCareerEvents(session.grants, employee.company_id, isSelf);
  const canRecordCareer = canRecordCareerEvent(session.grants, employee.company_id);
  const canSeeIdentity = canViewIdentityDocuments(session.grants, employee.company_id, isSelf);
  const canEditIdentity = canManageIdentityDocuments(session.grants, employee.company_id);
  const canSeeInsurance = canViewInsurance(session.grants, employee.company_id, isSelf);
  const canEditInsurance = canManageInsurance(session.grants, employee.company_id);
  const canSeeLoans = canViewLoans(session.grants, employee.company_id, isSelf);
  const canEditLoans = canManageLoans(session.grants, employee.company_id);
  const canSeeDocuments = canViewEmployeeDocuments(session.grants, employee.company_id, isSelf);
  const canEditDocuments = canManageEmployeeDocuments(session.grants, employee.company_id);
  const canSeeSettlement = canViewFinalSettlement(session.grants, employee.company_id);
  const canDelete = canDeleteOrRestoreEmployee(session.grants, employee.company_id);
  const canSeeAssets = canViewAssetAssignments(session.grants, employee.company_id, { isSelf, isManager });
  const canEditAssets = canManageAssets(session.grants, employee.company_id);
  const canSeeAttendance = canViewAttendance(session.grants, employee.company_id, { isSelf, isManager });
  const canEditAttendance = canManageAttendance(session.grants, employee.company_id);
  const canSeeGoals = canViewGoals(session.grants, employee.company_id, { isSelf, isManager });
  const canRateGoals = canRateGoal(session.grants, employee.company_id, isManager);
  const canSeeLeave = canViewEmployeeLeave(session.grants, employee.company_id, { isSelf, isManager });
  // Who may open People & Access for this person, and who may invite (a System Administrator). The page there decides again; this only decides whether to offer the link.
  const exitView = exitViewer(session.grants, employee.company_id, isSelf);
  const isSysAdminSomewhere = hasRoleAnyScope(session.grants, "sys_admin");
  const viewer: ProfileViewer = {
    canEditCore,
    canSeeContracts,
    canSeeComp,
    canSeeIdentity,
    canSeeDocuments,
    canSeeCareerEvents,
    canInvite: isSysAdminSomewhere,
    canOpenAccess: !isSelf && (isSysAdminSomewhere || canEditCore),
  };

  // Every tab a viewer is allowed to reach, in display order. Determined
  // entirely from the same permission checks the old always-rendered
  // sections already used — nothing here grants access the previous layout
  // didn't already have, it only changes WHEN each section's data loads.
  const tabs: ProfileTab[] = [
    { value: "overview", label: "Overview" },
    ...(canSeeContracts || canSeeCareerEvents ? [{ value: "employment", label: "Employment" }] : []),
    // A CEO / CTO who approves a leaver's settlement statement reaches it here; they see only that card, not the pay record.
    ...(canSeeComp || (canSeeSettlement && !isSelf && employee.employment_status === "terminated" && employee.termination_date) ? [{ value: "compensation", label: "Compensation" }] : []),
    ...(canSeeLeave ? [{ value: "leave", label: "Leave" }] : []),
    ...(canSeeAttendance ? [{ value: "attendance", label: "Attendance" }] : []),
    ...(canSeeDocuments || canSeeIdentity ? [{ value: "documents", label: "Documents" }] : []),
    ...(canSeeInsurance || canSeeLoans ? [{ value: "insurance-loans", label: "Insurance & Loans" }] : []),
    ...(canSeeAssets ? [{ value: "assets", label: "Assets" }] : []),
    ...(canSeeGoals ? [{ value: "performance", label: "Performance" }] : []),
  ];

  // Never render or fetch a tab the viewer can't reach, even if the URL
  // asks for it directly — falls back to the always-visible Overview tab.
  const activeTab = tabs.some((t) => t.value === requestedTab) ? requestedTab! : "overview";
  // Read in a SEPARATE query that is made for nobody else (and only for the Overview, which is also where a denied tab falls back to), so another viewer's server-rendered payload never contains these values.
  // Hiding a label after sending the value would not be protection. A failed read says so instead of showing "—".
  let privateFields: { personal_email: string | null; phone: string | null; date_of_birth: string | null } | null = null;
  let privateFailed = false;
  if (canSeePrivate && activeTab === "overview") {
    // The one checked reader (migration 20270119000100): it answers only for the employee themself and an HR Admin whose grant covers this company AND country, and returns no row for anyone else.
    const { data: priv, error: privError } = await supabase.rpc("employee_private_fields", { p_employee_id: employee.id });
    if (privError) privateFailed = true; else { privateFields = (priv as PrivateFields[] | null)?.[0] ?? null; if (!privateFields) privateFailed = true; }
  }

  // The same queue the Alerts page reads, narrowed to this person, for the viewers who may see it (HR Admin, CEO, CTO). Fixing a record here removes it from both on the next load.
  const queueData = activeTab === "overview" && canViewHrAlerts(session.grants)
    ? await loadHrQueue({ grants: session.grants, today: getBusinessDateString(resolveCountryTimeZone(employee.country_code)), employeeId: employee.id, viewerEmployeeId: session.employeeId })
    : null;

  return (
    <div className="space-y-6">
      {employee.deleted_at ? (
        <Alert variant="destructive">
          This employee was removed on {momentDateText(employee.deleted_at, resolveCountryTimeZone(employee.country_code))}.
          {canDelete ? " You can restore them below." : ""}
        </Alert>
      ) : null}

      {!isSelf ? (sp.from === "alerts" ? <BackLink section="alerts" fallback="/alerts">Alerts</BackLink> : <BackLink section="employees" fallback="/employees">Employees</BackLink>) : null}

      {justCreated ? (
        <Alert variant={createdNotice ? "warning" : "success"} data-testid="employee-created-notice">
          Employee created. Finish setup below.{createdNotice ? ` ${createdNotice}` : ""}
        </Alert>
      ) : null}

      <div className="os-surface os-identity flex flex-wrap items-center justify-between gap-3 rounded-lg border p-4 sm:px-6 sm:py-5">
        <span className="os-identity-mark" aria-hidden>{`${employee.first_name.charAt(0)}${employee.last_name.charAt(0)}`.toUpperCase()}</span>
        <div className="min-w-0 flex-1 basis-56">
          <h1 className="break-words text-2xl font-semibold sm:text-3xl">
            {employee.first_name} {employee.last_name}
          </h1>
          <p className="text-muted-foreground" data-testid="profile-subtitle">
            {employee.job_title ?? "No job title set"} · {companyName}
          </p>
          <p className="text-sm text-muted-foreground" data-testid="profile-context">
            {[department?.name ? `Department: ${department.name}` : null, `Hired ${dateText(employee.hire_date)}`].filter(Boolean).join(" · ")}
          </p>
        </div>
        <div className="flex items-center gap-2">
          <EmploymentStatusBadge status={employee.employment_status} />
          {canDelete ? (
            <RestoreOrRemoveEmployeeButton
              employeeId={employee.id}
              employeeName={`${employee.first_name} ${employee.last_name}`}
              deleted={Boolean(employee.deleted_at)}
            />
          ) : null}
        </div>
      </div>

      <ProfileTabs tabs={tabs} active={activeTab} basePath={`/employees/${employee.id}`} />

      {activeTab === "overview" ? (
        <OverviewSection
          employee={employee}
          privateFields={privateFields}
          privateFailed={privateFailed}
          showPrivate={canSeePrivate}
          companyName={companyName}
          departmentName={department?.name ?? null}
          canEditCore={canEditCore}
          isSelf={isSelf}
          viewer={viewer}
          focusStep={focus.step}
          justCreated={Boolean(justCreated)}
          queue={queueData?.items ?? null}
          queueFailed={queueData?.failed ?? []}
        />
      ) : null}

      {activeTab === "overview" ? (
        <p className="flex flex-wrap gap-x-4 gap-y-2 text-sm" data-testid="report-shortcuts">
          <span className="text-muted-foreground">Reports for {employee.first_name}:</span>
          {([["leave", "Leave"], ["recovery", "Recovery"], ["attendance", "Attendance"], ...(isSelf || canSeeSettlement ? [["payroll", "Payroll"]] : [])] as [string, string][]).map(([key, label]) => (
            <Link key={key} className="min-h-11 text-accent underline underline-offset-2" href={`/reports?report=${key}&employee=${employee.id}&company=${employee.company_id}&preset=year`}>{label}</Link>
          ))}
          <Link className="min-h-11 text-accent underline underline-offset-2" href={`/reports?report=directory&employee=${employee.id}&company=${employee.company_id}&preset=year`}>All reports</Link>
        </p>
      ) : null}
      {activeTab === "overview" ? <InternshipSection employeeId={employee.id} isIntern={employee.employment_type === "intern"} countryCode={employee.country_code} /> : null}

      {/* The end of employment (End employment, a scheduled exit, correction, rehire, leaver steps): HR Admin, CEO and CTO of this company only, never on a person's own profile. */}
      {activeTab === "overview" && exitView.canSee ? (
        <EmploymentExitSection
          employee={employee}
          viewer={exitView}
          viewerUserId={session.userId}
          today={getBusinessDateString(resolveCountryTimeZone(employee.country_code))}
          canSeeSettlement={canSeeSettlement}
          canSeeLeave={canSeeLeave}
          canSeeAssets={canSeeAssets}
          canOpenAccess={viewer.canOpenAccess}
        />
      ) : null}

      {activeTab === "employment" ? (
        <EmploymentSection
          employeeId={employee.id}
          canSeeContracts={canSeeContracts}
          canEditContracts={canEditContracts}
          canSeeCareerEvents={canSeeCareerEvents}
          canRecordCareer={canRecordCareer}
          focus={focus}
          companyName={companyName}
          countryCode={employee.country_code}
        />
      ) : null}

      {activeTab === "compensation" ? (
        <CompensationTab
          employeeId={employee.id}
          canSeeComp={canSeeComp}
          isSelf={isSelf}
          canSeeSettlement={canSeeSettlement}
          employmentStatus={employee.employment_status}
          countryCode={employee.country_code}
          hireDate={employee.hire_date}
          terminationDate={employee.termination_date}
          focus={focus}
          companyName={companyName}
        />
      ) : null}

      {activeTab === "leave" ? (
        <LeaveSection
          employeeId={employee.id}
          canRecordOvernightRecovery={canEditCore || isManager}
          canDecide={canEditCore || isManager}
          confirmBalances={canEditCore ? { employeeName: `${employee.first_name} ${employee.last_name}`, companyName, open: focus.step === "opening-balances" } : undefined}
        />
      ) : null}

      {activeTab === "attendance" ? <AttendanceSection employeeId={employee.id} canManage={canEditAttendance} companyId={employee.company_id} countryCode={employee.country_code} /> : null}

      {activeTab === "documents" ? (
        <DocumentsTab
          employeeId={employee.id}
          canSeeDocuments={canSeeDocuments}
          canEditDocuments={canEditDocuments}
          canSeeIdentity={canSeeIdentity}
          canEditIdentity={canEditIdentity}
          focus={focus}
          companyName={companyName}
          countryCode={employee.country_code}
          employeeName={`${employee.first_name} ${employee.last_name}`}
        />
      ) : null}

      {activeTab === "insurance-loans" ? (
        <InsuranceLoansTab
          employeeId={employee.id}
          canSeeInsurance={canSeeInsurance}
          canEditInsurance={canEditInsurance}
          canSeeLoans={canSeeLoans}
          canEditLoans={canEditLoans}
          defaultCurrency={company?.default_currency ?? "AED"}
          employeeName={`${employee.first_name} ${employee.last_name}`}
          companyName={companyName}
          countryCode={employee.country_code}
        />
      ) : null}

      {activeTab === "assets" ? (
        <AssetsSection employeeId={employee.id} companyId={employee.company_id} canManage={canEditAssets} />
      ) : null}

      {activeTab === "assets" ? <EmployeeEquipmentLink employeeId={employee.id} companyId={employee.company_id} /> : null}

      {activeTab === "performance" ? (
        <PerformanceSection employeeId={employee.id} companyId={employee.company_id} canManage={canRateGoals} managerId={employee.manager_id} />
      ) : null}
    </div>
  );
}
