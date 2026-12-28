import { canUsePeopleAccess, canViewHrAlerts, canViewStock, hasCrmCapability, hasInvCapability, hasProjCapability, holdsAssignPm, hasRoleAnyScope, isAnyCrmFounder, isSysAdmin } from "@enginious-hr/domain";
import type { CrmGrant, InvGrant, ModuleGrantRef, ProjGrant, RoleGrant } from "@enginious-hr/domain";

/**
 * String keys only — never a component reference. This data crosses from
 * a Server Component (AppShell) into Client Components (SidebarNav,
 * CommandPalette) as props, and React Server Components can only
 * serialize plain data (or already-rendered elements) across that
 * boundary, never a bare function/component reference. See nav-icons.ts,
 * which resolves these keys back to actual lucide-react components inside
 * the client components themselves — never here.
 */
export type NavIconKey =
  | "dashboard"
  | "profile"
  | "clock"
  | "employees"
  | "attendance"
  | "leave"
  | "reimbursements"
  | "performance"
  | "approvals"
  | "alerts"
  | "letters"
  | "payroll"
  | "assets"
  | "policies"
  | "holidays"
  | "companies"
  | "ai"
  | "audit"
  | "users"
  | "sales"
  | "projects"
  | "operations"
  | "inventory"
  | "vendors"
  | "kpis"
  | "people"
  | "soon";

export interface NavLinkData {
  href: string;
  label: string;
  iconKey: NavIconKey;
  /** A module that is planned but not built yet: shown muted with the words "Coming soon", never a working link. */
  comingSoon?: boolean;
  /**
   * A real destination that is deliberately kept out of the sidebar so the menu stays short (shared contacts, a proposals search,
   * the full new-enquiry form…). It is still found by search (the command palette), still lights up its module and still works as
   * a bookmark; the pages that own the workflow link to it where it is needed.
   */
  secondary?: boolean;
}

export interface NavGroupData {
  label: string;
  links: NavLinkData[];
}

export type NavModuleId = "my-day" | "approvals" | "sales" | "me" | "people" | "operations" | "projects" | "finance" | "inventory" | "company";

export interface NavModuleData {
  id: NavModuleId;
  label: string;
  iconKey: NavIconKey;
  /** Where the module's own row goes. */
  href: string;
  comingSoon?: boolean;
  /** Sub-navigation, shown while the module is open. Same permission checks as before, just grouped under the module. */
  sections: NavGroupData[];
  /** How many items wait for this person's decision in the module (Finance: budgets and final expenses). Absent when there are none or the count could not be read: never 0, never a guess. */
  waiting?: number;
}

export interface NavOptions {
  hasPendingApprovals?: boolean;
  /** The person's own Sales (CRM) grants, from crm_company_grants — never HR roles. Empty/undefined means no Sales access. */
  crmGrants?: readonly CrmGrant[];
  /**
   * Projects & Tasks access: the person's own grants from proj_company_grants (never HR roles or Sales grants), whether they are
   * linked to a project as a Sales relationship, and whether a handover is waiting on them. No access means no module.
   */
  projects?: { grants: readonly ProjGrant[]; salesLinked?: boolean; pendingHandovers?: boolean; managesProjects?: boolean };
  /**
   * Inventory access: the person's own grants from inv_company_grants (never HR roles, Sales or Projects grants), whether they run a
   * project (a Project Manager or department head prepares equipment requests without a stock grant), and whether they are an
   * employee with a linked record (every employee can see the equipment assigned to them: that link is in "Me"). No access of any kind means no Inventory module.
   */
  inventory?: { grants: readonly InvGrant[]; managesProjects?: boolean; isEmployee?: boolean };
  /**
   * Project Budget & Expenses access: the person's own grants from pbx_company_grants (never HR roles, Projects, Sales or Inventory grants). Only people
   * holding Finance or view access in some company get the Finance entry; a Project Manager reaches the budget from the project itself.
   */
  budget?: { any: boolean; finance?: boolean; manageAccess?: boolean; waiting?: number };
  /**
   * The person has at least one direct report (employees.manager_id), read through their own session. A manager without the Reporting
   * Manager role still gets "People & HR" (the Employees directory shows exactly their reports; the database decides that, not the menu).
   */
  hasDirectReports?: boolean;
}

/**
 * Pure function, no React/JSX — every permission gate here mirrors the exact checks AppShell used before the move to the
 * ENGINIOUS OS module navigation (isSysAdmin, hasRoleAnyScope, canViewHrAlerts). Kept separate from AppShell so it can be
 * unit tested directly without rendering anything. Navigation only shapes what is offered: RLS and the page's own checks
 * remain the real enforcement.
 */
export function buildNavModules(grants: readonly RoleGrant[], options: NavOptions = {}): NavModuleData[] {
  const crmGrants = options.crmGrants ?? [];
  const hasCrmAccess = crmGrants.length > 0;
  const showAdminLink = isSysAdmin(grants);
  const showInsightsLinks = hasRoleAnyScope(grants, "hr_admin") || hasRoleAnyScope(grants, "sys_admin");
  const showAlertsLink = canViewHrAlerts(grants);
  const showAssetsLink = hasRoleAnyScope(grants, "hr_admin") || hasRoleAnyScope(grants, "finance");

  // Approvals routes through resolve_approver()/resolve_approver_for_company()
  // to one of: the employee's line manager, or role:hr_admin/finance/ceo
  // (cto is a full peer of ceo — see isCLevel's own comment). sys_admin and a
  // plain employee hold none of these, so the link would only ever show an
  // empty "nothing waiting on you" page for them — hidden rather than shown
  // and immediately empty. ...plus anyone who currently HAS something waiting
  // on their own decision: a project lead is an ordinary employee with no
  // approval-capable role, yet the lead's step of a Recovery Leave request
  // lands in their own Approvals.
  const showApprovalsLink =
    options.hasPendingApprovals === true ||
    (["line_manager", "hr_admin", "finance", "ceo", "cto"] as const).some((role) => hasRoleAnyScope(grants, role));
  // Payroll is an HR/Finance/C-level workflow — sys_admin has no business
  // reason to run payroll, and neither does a plain employee or a line
  // manager acting only as an approver.
  const showPayrollLink = (["hr_admin", "finance", "ceo", "cto"] as const).some((role) => hasRoleAnyScope(grants, role));

  const modules: NavModuleData[] = [{ id: "my-day", label: "My Day", iconKey: "dashboard", href: "/", sections: [] }];

  if (showApprovalsLink) {
    modules.push({ id: "approvals", label: "Approvals", iconKey: "approvals", href: "/approvals", sections: [] });
  }

  // Sales & CRM has its own company-scoped access (crm_company_grants), independent of HR roles: shown only to people
  // granted it. Settings and Access appear only to those who can use them (the same rule the Sales pages apply).
  if (hasCrmAccess) {
    const manageSettings = crmGrants.some((g) => hasCrmCapability([g], g.companyId, "manage_settings"));
    const manage: NavLinkData[] = [
      ...(manageSettings || isAnyCrmFounder(crmGrants) ? [{ href: "/sales/settings", label: "Settings", iconKey: "sales" as const }] : []),
    ];
    modules.push({
      id: "sales",
      label: "Sales & CRM",
      iconKey: "sales",
      href: "/sales/follow-ups",
      sections: [
        {
          label: "Sales & CRM",
          links: [
            { href: "/sales/follow-ups", label: "Follow-ups", iconKey: "sales" },
            { href: "/sales/opportunities", label: "Enquiries", iconKey: "sales" },
            { href: "/sales/accounts", label: "Clients & Agencies", iconKey: "sales" },
            { href: "/sales/outreach", label: "Outreach", iconKey: "sales" },
            { href: "/sales/events", label: "Events & Exhibitions", iconKey: "sales" },
            { href: "/sales/reports", label: "Reports", iconKey: "sales" },
            // Reachable from Enquiries and by search; not in the menu.
            { href: "/sales/opportunities?add=1", label: "New enquiry", iconKey: "sales", secondary: true },
            { href: "/sales/clients", label: "Clients & contacts", iconKey: "sales", secondary: true },
            { href: "/sales/proposals", label: "Proposals & quotes", iconKey: "sales", secondary: true },
            { href: "/sales/pipeline", label: "Pipeline board", iconKey: "sales", secondary: true },
          ],
        },
        // Specialist settings live under their own heading, shown only to the people who can use them.
        ...(manage.length > 0 ? [{ label: "Manage", links: manage }] : []),
      ],
    });
  }

  // "Me": the person's own pages, for everyone, needing no grant (so a failed grant lookup can never remove it). Every link here shows
  // the viewer's own record only. Two company screens share an address with a personal page, so the label follows what the page shows:
  // for an HR Admin /attendance is the company register and /letters the letters desk; those two are listed under People & HR instead.
  const isHr = hasRoleAnyScope(grants, "hr_admin");
  const meLinks: NavLinkData[] = [
    { href: "/profile", label: "My Profile", iconKey: "profile" },
    { href: "/attendance-clock", label: "My Attendance Clock", iconKey: "clock" },
    ...(isHr ? [] : [{ href: "/attendance", label: "My Attendance", iconKey: "attendance" as const }]),
    { href: "/leave", label: "My Leave", iconKey: "leave" },
    { href: "/employment", label: "Resignation & cases", iconKey: "profile" },
    { href: "/reimbursements", label: "My Reimbursements", iconKey: "reimbursements" },
    ...(isHr ? [] : [{ href: "/letters", label: "My Letters", iconKey: "letters" as const }]),
    ...(options.inventory?.isEmployee === true ? [{ href: "/inventory/mine", label: "My Equipment", iconKey: "inventory" as const }] : []),
    { href: "/performance", label: "My Performance", iconKey: "performance" },
  ];
  // Reports & Statements is ONE entry: under People & HR for the people who have that module, under Me for everyone else. The page and the database decide what it shows.
  const reportsLink: NavLinkData = { href: "/reports", label: "Reports & Statements", iconKey: "audit" };
  const hasPeopleModule = (["line_manager", "hr_admin", "finance", "ceo", "cto"] as const).some((role) => hasRoleAnyScope(grants, role)) || options.hasDirectReports === true;
  if (!hasPeopleModule) meLinks.push(reportsLink);
  modules.push({ id: "me", label: "Me", iconKey: "profile", href: "/profile", sections: [{ label: "Me", links: meLinks }] });

  // "People & HR": company-level screens only, for people who hold something there: a manager (the role or any direct report), HR, Finance,
  // CEO/CTO, a System Administrator, or someone who can manage access. Showing or hiding a row grants nothing; the pages and the database decide.
  const peopleRole = (["line_manager", "hr_admin", "finance", "ceo", "cto", "sys_admin"] as const).some((role) => hasRoleAnyScope(grants, role));
  const showEmployees = peopleRole || options.hasDirectReports === true;
  const peopleSections: NavGroupData[] = [];
  const peopleLinks: NavLinkData[] = [
    ...(showEmployees ? [{ href: "/employees", label: "Employees", iconKey: "employees" as const }] : []),
    ...(isHr ? [{ href: "/attendance", label: "Attendance register", iconKey: "attendance" as const }] : []),
  ];
  if (peopleLinks.length > 0) peopleSections.push({ label: "People", links: peopleLinks });
  const workflowLinks: NavLinkData[] = [
    ...(showAlertsLink ? [{ href: "/alerts", label: "Alerts", iconKey: "alerts" as const }] : []),
    ...(isHr ? [{ href: "/letters", label: "Letters", iconKey: "letters" as const }] : []),
    ...(showPayrollLink ? [{ href: "/payroll", label: "Payroll", iconKey: "payroll" as const }] : []),
    ...(hasPeopleModule ? [reportsLink] : []),
  ];
  if (workflowLinks.length > 0) peopleSections.push({ label: "Workflow", links: workflowLinks });
  const organisationLinks: NavLinkData[] = [
    ...(showAssetsLink ? [{ href: "/assets", label: "Assets", iconKey: "assets" as const }] : []),
    ...(showAdminLink ? [{ href: "/admin/companies", label: "Companies", iconKey: "companies" as const }] : []),
    ...(showAdminLink ? [{ href: "/admin/background-processing", label: "Background processing", iconKey: "audit" as const }] : []),
  ];
  if (organisationLinks.length > 0) peopleSections.push({ label: "Organisation", links: organisationLinks });
  if (showInsightsLinks) {
    peopleSections.push({
      label: "Insights",
      links: [
        { href: "/ai-suggestions", label: "AI Suggestions", iconKey: "ai" },
        { href: "/audit-log", label: "Audit Log", iconKey: "audit" },
      ],
    });
  }
  // People & Access replaces the scattered account, role and per-module Access screens. It is offered to anyone who can manage something in it
  // (System Administrator, HR Admin, or an access manager of Sales, Projects, Inventory or project budgets); the page and the database check again.
  const accessRefs: ModuleGrantRef[] = [
    ...crmGrants.map((g) => ({ module: "sales" as const, companyId: g.companyId, capabilities: g.capabilities as readonly string[] })),
    ...(options.projects?.grants ?? []).map((g) => ({ module: "projects" as const, companyId: g.companyId, capabilities: g.capabilities as readonly string[] })),
    ...(options.inventory?.grants ?? []).map((g) => ({ module: "inventory" as const, companyId: g.companyId, capabilities: g.capabilities as readonly string[] })),
    ...(options.budget?.manageAccess ? [{ module: "budget" as const, companyId: "any", capabilities: ["manage_access"] as readonly string[] }] : []),
  ];
  if (canUsePeopleAccess(grants, accessRefs)) {
    peopleSections.push({ label: "Access", links: [{ href: "/people-access", label: "People & Access", iconKey: "users" }] });
  }
  // A founder without wider People access still needs a way to the country appointments. This is a display hint for an unscoped CEO/CTO
  // grant only; the page and the database (is_global_founder) decide who may actually appoint.
  if (grants.some((g) => (g.role === "ceo" || g.role === "cto") && !g.companyId && !g.countryCode)) {
    const link = { href: "/people-access/appointments", label: "Country appointments", iconKey: "users" as const };
    const accessSection = peopleSections.find((s) => s.label === "Access");
    if (accessSection) accessSection.links.push(link);
    else peopleSections.push({ label: "Access", links: [link] });
  }
  const peopleFirst = peopleSections[0]?.links[0];
  if (peopleFirst) modules.push({ id: "people", label: "People & HR", iconKey: "people", href: peopleFirst.href, sections: peopleSections });

  // Projects & Tasks has its own company-scoped access (proj_company_grants), independent of HR roles and Sales grants: shown only
  // to people granted it, or linked to a project as Sales (who see their own projects and nothing else). Handovers, new internal
  // projects and Access appear only to those who can use them (the same rule the pages and the database apply).
  const proj = options.projects;
  const projGrants = proj?.grants ?? [];

  // Operations is NOT a module of its own access: it is the Projects capability 'operations' (Operations Manager), held per company through the Projects
  // grant; a founder holds every capability (ops_company_ids in 20270102000100_ops_phase2b.sql). Holding assign_pm alone does not open it: the implication
  // runs the other way. It sits directly before Projects & Tasks because it is the view across that company's projects and upcoming work.
  if (projGrants.some((g) => g.capabilities.includes("operations") || g.capabilities.includes("founder"))) {
    modules.push({
      id: "operations",
      label: "Operations",
      iconKey: "operations",
      href: "/operations",
      sections: [
        {
          label: "Operations",
          links: [
            { href: "/operations", label: "Overview", iconKey: "operations" },
            { href: "/operations/upcoming", label: "Upcoming Work", iconKey: "operations" },
            { href: "/operations/office-board", label: "Office board", iconKey: "operations" },
          ],
        },
      ],
    });
  }

  if (projGrants.length > 0 || proj?.salesLinked) {
    const anyCap = (cap: Parameters<typeof hasProjCapability>[2]) => projGrants.some((g) => hasProjCapability([g], g.companyId, cap));
    const leads = anyCap("founder") || anyCap("assign_pm") || proj?.managesProjects === true;
    // People who only take part in projects land on their own work; founders, PM assigners and Project Managers land on the directory.
    // Either way the other one is one click away.
    const entry = projGrants.length > 0 && !leads ? "/projects/work" : "/projects";
    const mainLinks: NavLinkData[] =
      projGrants.length > 0
        ? [
            { href: "/projects/work", label: "My Work", iconKey: "projects" },
            { href: "/projects", label: "Projects", iconKey: "projects" },
            { href: "/projects/calendar", label: "Calendar", iconKey: "projects" },
          ]
        : [{ href: "/projects", label: "Projects", iconKey: "projects" }];
    // An internal project needs assign_pm itself (or founder): an Operations Manager assigns Project Managers but does not create projects.
    if (projGrants.some((g) => holdsAssignPm([g], g.companyId))) mainLinks.push({ href: "/projects/new", label: "New internal project", iconKey: "projects", secondary: true });
    const manage: NavLinkData[] = [];
    if (projGrants.length > 0) {
      if (anyCap("assign_pm") || proj?.pendingHandovers) manage.push({ href: "/projects/handovers", label: "Handovers", iconKey: "projects" });
    }
    modules.push({
      id: "projects",
      label: "Projects & Tasks",
      iconKey: "projects",
      href: entry,
      sections: [{ label: "Projects & Tasks", links: mainLinks }, ...(manage.length > 0 ? [{ label: "Manage", links: manage }] : [])],
    });
  }

  // Inventory has its own company-scoped access (inv_company_grants), independent of HR roles, Sales and Projects grants. People with a grant get
  // three working sections: Today (the work waiting for their warehouse), Stock (search, scan, receive, give equipment, who holds what) and History (the
  // ledger, for people who may view stock). Project Managers and department heads see Stock (the catalogue) and their Requests; every employee sees the
  // equipment assigned to them. Scanning, "held by employees" and the movement forms live inside Stock; Setup appears only to those who can use it.
  const inv = options.inventory;
  const invGrants = inv?.grants ?? [];
  const invGrantee = invGrants.length > 0;
  const invAnyCap = (cap: Parameters<typeof hasInvCapability>[2]) => invGrants.some((g) => hasInvCapability([g], g.companyId, cap));
  const invStock = invGrants.some((g) => canViewStock([g], g.companyId));
  const invPlanner = invGrantee || inv?.managesProjects === true;
  if (invPlanner) {
    const mainLinks: NavLinkData[] = [
      ...(invGrantee ? [{ href: "/inventory", label: "Today", iconKey: "inventory" as const }] : []),
      { href: "/inventory/stock", label: "Stock", iconKey: "inventory" },
      ...(invStock || invAnyCap("founder") ? [{ href: "/inventory/history", label: "History", iconKey: "inventory" as const }] : []),
      { href: "/inventory/requests", label: "Requests", iconKey: "inventory", secondary: invGrantee },
      // An employee's own equipment is under "Me"; someone with no employee record keeps it here, found by search.
      ...(inv?.isEmployee === true ? [] : [{ href: "/inventory/mine", label: "My equipment", iconKey: "inventory" as const, secondary: true }]),
      // Real destinations that are not menu rows (found by search): scanning and who holds what now live inside Stock.
      { href: "/inventory/stock?action=scan", label: "Scan a label", iconKey: "inventory", secondary: true },
      ...(invAnyCap("view_employee_custody") || invAnyCap("founder") || invAnyCap("warehouse")
        ? [{ href: "/inventory/stock?view=people", label: "Equipment held by people", iconKey: "inventory" as const, secondary: true }]
        : []),
    ];
    const manage: NavLinkData[] = [];
    if (invAnyCap("manage_catalogue") || invAnyCap("founder")) manage.push({ href: "/inventory/manage", label: "Setup", iconKey: "inventory" });
    modules.push({
      id: "inventory",
      label: "Inventory",
      iconKey: "inventory",
      href: invGrantee ? "/inventory" : "/inventory/requests",
      sections: [{ label: "Inventory", links: mainLinks }, ...(manage.length > 0 ? [{ label: "Manage", links: manage }] : [])],
    });
  }

  // Finance: the Project Budgets inbox, for people with their own Budget & Expenses grant (Finance decides, a view grantee only reads).
  if (options.budget?.any) {
    modules.push({
      id: "finance",
      label: "Finance",
      iconKey: "reimbursements",
      href: "/finance/project-budgets",
      sections: [{ label: "Finance", links: [{ href: "/finance/project-budgets", label: "Project budgets", iconKey: "reimbursements" }] }],
      ...(options.budget.waiting && options.budget.waiting > 0 ? { waiting: options.budget.waiting } : {}),
    });
  }

  // Company information: reference pages every employee may read (the pages keep their own controls for HR). Nothing here is a placeholder:
  // a module that is not built yet is not in the menu.
  modules.push({
    id: "company",
    label: "Company information",
    iconKey: "policies",
    href: "/holidays",
    sections: [
      {
        label: "Company information",
        links: [
          { href: "/holidays", label: "Holidays", iconKey: "holidays" },
          { href: "/policies", label: "Policies", iconKey: "policies" },
        ],
      },
    ],
  });

  return modules;
}

/** Every real (non-"coming soon") link a person can reach through the module navigation, grouped by module, for search. */
export function navGroupsFromModules(modules: readonly NavModuleData[]): NavGroupData[] {
  return modules
    .filter((m) => !m.comingSoon)
    .map((m) => ({
      label: m.label,
      links: m.sections.length > 0 ? m.sections.flatMap((s) => s.links.filter((l) => !l.comingSoon)) : [{ href: m.href, label: m.label, iconKey: m.iconKey }],
    }));
}

/** True when `pathname` belongs to this link (exact for "/", prefix otherwise). */
export function isLinkActive(pathname: string, href: string): boolean {
  if (!href) return false;
  if (href === "/") return pathname === "/";
  return pathname === href || pathname.startsWith(`${href}/`);
}

/**
 * Which module owns `pathname`. The most specific link wins, so "/attendance-clock" is not swallowed by "/attendance", and
 * a Sales page never lights up People & HR.
 */
export function activeModuleId(pathname: string, modules: readonly NavModuleData[]): NavModuleId | null {
  let best: { id: NavModuleId; len: number } | null = null;
  for (const m of modules) {
    if (m.comingSoon) continue;
    const hrefs = [m.href, ...m.sections.flatMap((s) => s.links.filter((l) => !l.comingSoon).map((l) => l.href))];
    for (const h of hrefs) {
      if (isLinkActive(pathname, h) && (best === null || h.length > best.len)) best = { id: m.id, len: h.length };
    }
  }
  return best?.id ?? null;
}

/** "Module / Page" for the header. The page part is omitted on a module's own landing page and on pages that are not in the navigation. */
export function breadcrumbFor(pathname: string, modules: readonly NavModuleData[]): { module: string | null; page: string | null } {
  const id = activeModuleId(pathname, modules);
  const m = modules.find((x) => x.id === id);
  if (!m) return { module: null, page: null };
  let best: NavLinkData | null = null;
  for (const s of m.sections) {
    for (const l of s.links) {
      if (!l.comingSoon && isLinkActive(pathname, l.href) && (best === null || l.href.length > best.href.length)) best = l;
    }
  }
  const page = best && best.href !== m.href ? best.label : null;
  return { module: m.label, page };
}
