import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));

type Row = Record<string, unknown>;
let tables: Record<string, Row[]> = {};
let rpcs: Record<string, unknown> = {};
let rpcErrors: Record<string, boolean> = {};
let failingTables = new Set<string>();
let calls: string[] = [];
let session: { userId: string; email: string | null; fullName: string | null; grants: { role: string; companyId: string | null; countryCode: string | null }[]; employeeId: string | null } | null = null;

/** A recording fake of the query builder: filters are applied for real, and every table or function touched is remembered so a test can prove what was NOT asked for. */
function from(table: string) {
  calls.push(`from:${table}`);
  const filters: ((r: Row) => boolean)[] = [];
  const q: Record<string, unknown> = {
    select: () => q,
    order: () => q,
    limit: () => q,
    or: () => q,
    not: () => q,
    eq: (k: string, v: unknown) => { filters.push((r) => r[k] === v); return q; },
    is: (k: string, v: unknown) => { filters.push((r) => (r[k] ?? null) === v); return q; },
    in: (k: string, v: unknown[]) => { filters.push((r) => v.includes(r[k])); return q; },
    maybeSingle: async () => ({ data: (tables[table] ?? []).filter((r) => filters.every((f) => f(r)))[0] ?? null, error: null }),
    then: (resolve: (v: { data: Row[] | null; error: { message: string } | null }) => unknown) => resolve(failingTables.has(table) ? { data: null, error: { message: "down" } } : { data: (tables[table] ?? []).filter((r) => filters.every((f) => f(r))), error: null }),
  };
  return q;
}
const rpc = (name: string) => { calls.push(`rpc:${name}`); return Promise.resolve(rpcErrors[name] ? { data: null, error: { message: "down" } } : { data: rpcs[name] ?? [], error: null }); };
vi.mock("@/lib/supabase/server", () => ({ createClient: async () => ({ from, rpc }) }));
vi.mock("@/lib/auth/session", () => ({ getCurrentSession: async () => session }));

import { loadPeopleAccess, type PeopleAccessData } from "./data";

const ME = "00000000-0000-4000-8000-000000000001";
const AMINA = "00000000-0000-4000-8000-000000000002";
const OMAR = "00000000-0000-4000-8000-000000000003";
const CA = "10000000-0000-4000-8000-000000000001";
const CB = "10000000-0000-4000-8000-000000000002";
const role = (r: string, companyId: string | null = null) => ({ role: r, companyId, countryCode: null });
const ok = async (query = {}): Promise<PeopleAccessData> => {
  const r = await loadPeopleAccess(query);
  if (r.kind !== "ok") throw new Error(`expected ok, got ${r.kind}`);
  return r.data;
};

beforeEach(() => {
  failingTables = new Set();
  calls = [];
  session = { userId: ME, email: null, fullName: "Me", grants: [], employeeId: null };
  rpcs = {};
  rpcErrors = {};
  tables = {
    companies: [{ id: CA, legal_name: "Enginious A", is_active: true, deleted_at: null }, { id: CB, legal_name: "Enginious B", is_active: true, deleted_at: null }],
    profiles: [
      { id: ME, email: "me@x.ae", full_name: "Me", account_status: "active", is_active: true },
      { id: AMINA, email: "amina@x.ae", full_name: "Amina", account_status: "active", is_active: true },
      { id: OMAR, email: "omar@x.ae", full_name: "Omar", account_status: "invited", is_active: true },
    ],
    user_roles: [{ id: "r1", user_id: AMINA, role: "hr_admin", company_id: CA, revoked_at: null }],
    employees: [
      { id: "e1", user_id: AMINA, company_id: CA, first_name: "Amina", last_name: "Khan", job_title: "HR lead", department_id: null, manager_id: null, employment_status: "active", deleted_at: null },
      { id: "e2", user_id: null, company_id: CA, first_name: "Karim", last_name: "Noor", job_title: "Driver", department_id: null, manager_id: null, employment_status: "active", deleted_at: null },
    ],
    departments: [],
    crm_company_grants: [], proj_company_grants: [], inv_company_grants: [], pbx_company_grants: [],
    proj_company_settings: [], inv_company_sharing: [], inv_locations: [], inv_operator_locations: [],
  };
});

describe("who may open People & Access", () => {
  it("is closed to a CEO, CTO, Finance person or employee with no module access to manage", async () => {
    session!.grants = [role("ceo"), role("cto"), role("finance"), role("employee")];
    tables.pbx_company_grants = [{ user_id: ME, company_id: CA, capabilities: ["finance", "executive_approver"], revoked_at: null }];
    expect((await loadPeopleAccess({})).kind).toBe("denied");
  });

  it("is closed to someone who holds module rights other than access management", async () => {
    tables.crm_company_grants = [{ user_id: ME, company_id: CA, capabilities: ["assign_owner", "manage_settings"], revoked_at: null }];
    tables.proj_company_grants = [{ user_id: ME, company_id: CA, capabilities: ["assign_pm"], revoked_at: null }];
    expect((await loadPeopleAccess({})).kind).toBe("denied");
  });

  it("says signed-out when there is no session", async () => {
    session = null;
    expect((await loadPeopleAccess({})).kind).toBe("signed-out");
  });
});

describe("System Administrator (option A: accounts and HR roles, no module power by title)", () => {
  beforeEach(() => { session!.grants = [role("sys_admin")]; });

  it("sees every account and its address, HR roles and job titles", async () => {
    const d = await ok();
    expect(d.people.map((p) => p.name).sort()).toEqual(["Amina", "Karim Noor", "Me", "Omar"].sort());
    expect(d.people.find((p) => p.userId === AMINA)?.email).toBe("amina@x.ae");
    expect(d.people.find((p) => p.userId === AMINA)?.roles.map((r) => r.role)).toEqual(["hr_admin"]);
    expect(d.people.find((p) => p.userId === AMINA)?.jobTitle).toBe("HR lead");
    expect(d.isSysAdmin).toBe(true);
  });

  it("gets no Module access tab and no module data unless it also holds the access-management right", async () => {
    const d = await ok({ person: `u:${AMINA}` });
    expect(d.tabs).toEqual(["account", "job", "roles"]);
    expect(d.managed).toEqual([]);
    expect(d.moduleContexts).toEqual([]);
    // it never asked for any module's staff directory or grants beyond its own grants
    expect(calls.filter((c) => c.startsWith("rpc:"))).toEqual([]);
  });

  it("reads why and when a DEACTIVATED account was deactivated through the System Administrator function, and only for that account (A13)", async () => {
    tables.profiles = [...tables.profiles!, { id: "00000000-0000-4000-8000-000000000009", email: "lena@x.ae", full_name: "Lena", account_status: "deactivated", is_active: false }];
    rpcs.account_status_details = { status_reason: "Left the company", status_changed_at: "2026-10-30T09:00:00Z", status_changed_by_name: "Admin" };
    const deactivated = await ok({ person: "u:00000000-0000-4000-8000-000000000009" });
    expect(deactivated.accountDetails).toEqual({ kind: "ok", reason: "Left the company", changedAt: "2026-10-30T09:00:00Z", changedByName: "Admin" });
    expect(calls).toContain("rpc:account_status_details");
    calls = [];
    const active = await ok({ person: `u:${AMINA}` });
    expect(active.accountDetails).toBeNull();
    expect(calls).not.toContain("rpc:account_status_details");
  });

  it("a failed read of the deactivation reason says so; it is not shown as 'no reason recorded'", async () => {
    tables.profiles = [...tables.profiles!, { id: "00000000-0000-4000-8000-000000000009", email: "lena@x.ae", full_name: "Lena", account_status: "deactivated", is_active: false }];
    rpcErrors.account_status_details = true;
    expect((await ok({ person: "u:00000000-0000-4000-8000-000000000009" })).accountDetails).toEqual({ kind: "error" });
  });

  it("hides deactivated accounts unless asked, counts them, and keeps the opened person listed", async () => {
    const LENA = "00000000-0000-4000-8000-000000000009";
    tables.profiles = [...tables.profiles!, { id: LENA, email: "lena@x.ae", full_name: "Lena", account_status: "deactivated", is_active: false }];
    const hidden = await ok();
    expect(hidden.people.map((p) => p.name)).not.toContain("Lena");
    expect(hidden.hiddenDeactivated).toBe(1);
    expect(hidden.totalPeople).toBe(hidden.people.length);
    const shown = await ok({ showDeactivated: true });
    expect(shown.people.map((p) => p.name)).toContain("Lena");
    expect(shown.hiddenDeactivated).toBe(0);
    expect(shown.totalPeople).toBe(shown.people.length);
    // the person whose details are open stays in the list even while deactivated people are hidden
    const opened = await ok({ person: `u:${LENA}` });
    expect(opened.people.map((p) => p.name)).toContain("Lena");
    expect(opened.hiddenDeactivated).toBe(0);
    expect(opened.selected?.name).toBe("Lena");
  });

  it("can read but not edit a job: only an HR Admin of the company can", async () => {
    const d = await ok({ person: `u:${AMINA}` });
    expect(d.employee?.jobTitle).toBe("HR lead");
    expect(d.canEditJob).toBe(false);
    expect(d.jobView?.departments).toEqual([]);
    expect(d.jobView?.managers).toEqual([]);
  });

  it("shows an employee who has no login only under Job & department", async () => {
    const d = await ok({ person: "e:e2" });
    expect(d.selected?.userId).toBeNull();
    expect(d.tabs).toEqual(["job"]);
  });

  it("searches by name, address and job title, and filters by company", async () => {
    expect((await ok({ q: "driver" })).people.map((p) => p.name)).toEqual(["Karim Noor"]);
    expect((await ok({ q: "omar@" })).people.map((p) => p.name)).toEqual(["Omar"]);
    expect((await ok({ company: CB })).people).toEqual([]);
  });
});

describe("HR Admin", () => {
  beforeEach(() => { session!.grants = [role("hr_admin", CA)]; });

  it("sees employees and their job details, but no addresses and no HR roles", async () => {
    const d = await ok({ person: `u:${AMINA}` });
    const amina = d.people.find((p) => p.userId === AMINA)!;
    expect(amina.email).toBeNull();
    expect(amina.roles).toEqual([]);
    expect(d.tabs).toEqual(["job"]);
    expect(calls).not.toContain("from:user_roles");
  });

  it("can edit the jobs of their own company and gets the choices for the form", async () => {
    tables.departments = [{ id: "d1", company_id: CA, name: "Operations", deleted_at: null }];
    const d = await ok({ person: `u:${AMINA}` });
    expect(d.canEditJob).toBe(true);
    expect(d.jobView?.departments).toEqual([{ id: "d1", name: "Operations" }]);
    expect(d.jobView?.managers).toEqual([{ id: "e2", name: "Karim Noor" }]);
  });

  it("tells a company with no departments apart from departments that could not be loaded", async () => {
    const none = await ok({ person: `u:${AMINA}` });
    expect(none.jobView).toMatchObject({ departments: [], departmentsLoaded: true });
    failingTables.add("departments");
    try {
      const failed = await ok({ person: `u:${AMINA}` });
      expect(failed.jobView).toMatchObject({ departments: [], departmentsLoaded: false });
    } finally { failingTables.delete("departments"); }
  });

  it("cannot edit the job of an employee of another company", async () => {
    tables.employees = [{ ...tables.employees![0]!, company_id: CB }];
    const d = await ok({ person: `u:${AMINA}` });
    expect(d.canEditJob).toBe(false);
  });
});

describe("module access managers", () => {
  it("a Sales founder sees names and addresses from the Sales staff directory, only their companies' grants, and no accounts, roles or jobs", async () => {
    tables.crm_company_grants = [
      { user_id: ME, company_id: CA, capabilities: ["founder"], revoked_at: null, granted_at: "2026-10-01", granted_by: null, note: null },
      { user_id: AMINA, company_id: CA, capabilities: ["assign_owner"], revoked_at: null, granted_at: "2026-10-02", granted_by: ME, note: "sales" },
      { user_id: OMAR, company_id: CB, capabilities: ["assign_owner"], revoked_at: null, granted_at: "2026-10-02", granted_by: ME, note: null },
    ];
    rpcs.crm_staff_directory = [{ user_id: AMINA, full_name: "Amina", email: "amina@x.ae" }, { user_id: OMAR, full_name: "Omar", email: "omar@x.ae" }];
    const d = await ok({ person: `u:${AMINA}` });
    expect(d.isSysAdmin).toBe(false);
    expect(d.tabs).toEqual(["modules"]);
    expect(d.managed).toEqual([{ module: "sales", companyId: CA, isFounder: true, viewerCapabilities: ["founder"] }]);
    expect(d.selected?.grants.map((g) => [g.module, g.companyId, g.capabilities, g.grantedByName])).toEqual([["sales", CA, ["assign_owner"], "Me"]]);
    expect(d.people.find((p) => p.userId === AMINA)?.email).toBe("amina@x.ae");
    expect(d.people.find((p) => p.userId === AMINA)?.roles).toEqual([]);
    expect(d.people.find((p) => p.userId === AMINA)?.jobTitle).toBeNull();
    expect(calls).not.toContain("from:user_roles");
    expect(calls).not.toContain("from:employees");
    // another company's grant of someone is not requested at all: the query is limited to the companies this person manages
    expect(d.people.find((p) => p.userId === OMAR)?.grants).toEqual([]);
  });

  it("a non-founder access manager gets names but never addresses (the directory returns none)", async () => {
    tables.crm_company_grants = [{ user_id: ME, company_id: CA, capabilities: ["manage_access"], revoked_at: null, granted_at: "2026-10-01", granted_by: null, note: null }];
    rpcs.crm_staff_directory = [{ user_id: AMINA, full_name: "Amina", email: null }];
    const d = await ok();
    expect(d.people.find((p) => p.userId === AMINA)?.email).toBeNull();
    expect(d.managed[0]).toMatchObject({ module: "sales", isFounder: false });
  });

  it("a budget access manager sees active staff names only, and no addresses", async () => {
    tables.pbx_company_grants = [{ user_id: ME, company_id: CA, capabilities: ["manage_access"], revoked_at: null, granted_at: "2026-10-01", granted_by: null, note: null }];
    const d = await ok({ person: `u:${AMINA}` });
    expect(d.tabs).toEqual(["modules"]);
    expect(d.people.map((p) => p.name).sort()).toEqual(["Amina", "Me", "Omar"]);
    expect(d.people.every((p) => p.email === null)).toBe(true);
    expect(d.moduleContexts.map((m) => [m.module, m.company.name, m.isFounder])).toEqual([["budget", "Enginious A", false]]);
    expect(calls.filter((c) => c.startsWith("rpc:"))).toEqual([]);
  });

  it("sees only the (module, company) pairs they manage", async () => {
    tables.crm_company_grants = [{ user_id: ME, company_id: CA, capabilities: ["founder"], revoked_at: null, granted_at: "2026-10-01", granted_by: null, note: null }];
    tables.inv_company_grants = [{ user_id: ME, company_id: CB, capabilities: ["manage_access"], revoked_at: null, granted_at: "2026-10-01", granted_by: null, note: null }, { user_id: ME, company_id: CA, capabilities: ["warehouse"], revoked_at: null, granted_at: "2026-10-01", granted_by: null, note: null }];
    const d = await ok();
    expect(d.moduleContexts.map((m) => `${m.module}:${m.company.name}`)).toEqual(["sales:Enginious A", "inventory:Enginious B"]);
    expect(d.companies.map((c) => c.name)).toEqual(["Enginious A", "Enginious B"]);
  });

  it("marks a module whose read failed, so the screen says 'could not load' and never 'no access'", async () => {
    tables.crm_company_grants = [{ user_id: ME, company_id: CA, capabilities: ["founder"], revoked_at: null, granted_at: "2026-10-01", granted_by: null, note: null }];
    tables.inv_company_grants = [{ user_id: ME, company_id: CA, capabilities: ["manage_access"], revoked_at: null, granted_at: "2026-10-01", granted_by: null, note: null }];
    failingTables.add("inv_locations");
    const d = await ok();
    expect(d.moduleContexts.map((m) => `${m.module}:${m.readFailed}`)).toEqual(["inventory:true", "sales:false"]);
  });

  it("someone who is both HR Admin and an access manager gets both sets of tabs, for exactly what they are entitled to", async () => {
    session!.grants = [role("hr_admin", CA)];
    tables.pbx_company_grants = [{ user_id: ME, company_id: CA, capabilities: ["manage_access"], revoked_at: null, granted_at: "2026-10-01", granted_by: null, note: null }];
    const d = await ok({ person: `u:${AMINA}` });
    expect(d.tabs).toEqual(["job", "modules"]);
  });
});

describe("company settings that used to sit on the Access screens", () => {
  it("shows the project reference code to Projects access managers, editable only by a founder", async () => {
    tables.proj_company_grants = [{ user_id: ME, company_id: CA, capabilities: ["manage_access"], revoked_at: null, granted_at: "2026-10-01", granted_by: null, note: null }];
    tables.proj_company_settings = [{ company_id: CA, reference_code: "ENG" }];
    const d = await ok();
    expect(d.companySettings.projects).toEqual([{ company: { id: CA, name: "Enginious A" }, referenceCode: "ENG", isFounder: false }]);
    expect(d.companySettings.inventory).toEqual([]);
  });

  it("shows equipment sharing to Inventory access managers", async () => {
    tables.inv_company_grants = [{ user_id: ME, company_id: CA, capabilities: ["founder"], revoked_at: null, granted_at: "2026-10-01", granted_by: null, note: null }];
    const d = await ok();
    expect(d.companySettings.inventory[0]).toMatchObject({ company: { id: CA }, isFounder: true, allows: [], uses: [], others: [{ id: CB, name: "Enginious B" }] });
    expect(d.companySettings.projects).toEqual([]);
  });
});

describe("Country appointments route and verified founder labels (FOUND-06 / PEOPLE-11 / NEW-V5)", () => {
  const founderCheck = (isFounder: boolean) => { rpcs.is_global_founder = isFounder; };

  it("a global CEO or CTO with no wider People access is denied the directory but is offered Country appointments", async () => {
    for (const r of ["ceo", "cto"]) {
      session!.grants = [role(r)];
      founderCheck(true);
      const res = await loadPeopleAccess({});
      expect(res).toEqual({ kind: "denied", isGlobalFounder: true });
    }
    expect(calls).not.toContain("from:profiles");
    expect(calls).not.toContain("from:employees");
  });

  it("an unscoped CEO the database does not confirm as the founder is not offered the route", async () => {
    session!.grants = [role("ceo")];
    founderCheck(false);
    expect(await loadPeopleAccess({})).toEqual({ kind: "denied", isGlobalFounder: false });
  });

  it("a failed founder check offers nothing and never claims founder status", async () => {
    session!.grants = [role("cto")];
    rpcErrors.is_global_founder = true;
    expect(await loadPeopleAccess({})).toEqual({ kind: "denied", isGlobalFounder: false });
  });

  it("System Administrator alone, a country executive and ordinary staff are never asked and never founders", async () => {
    for (const grants of [[role("sys_admin")], [{ role: "ceo", companyId: CA, countryCode: null }], [{ role: "cto", companyId: null, countryCode: "AE" }], [role("employee")]]) {
      session!.grants = grants;
      founderCheck(true); // even if a stub said yes, no unscoped CEO/CTO grant means the question is not asked
      calls = [];
      const res = await loadPeopleAccess({});
      expect(calls).not.toContain("rpc:is_global_founder");
      if (res.kind === "ok") expect(res.data.isGlobalFounder).toBe(false); else expect(res).toEqual({ kind: "denied", isGlobalFounder: false });
    }
  });

  it("a global CEO who is also System Administrator sees the directory and the link", async () => {
    session!.grants = [role("ceo"), role("sys_admin")];
    founderCheck(true);
    const res = await loadPeopleAccess({});
    expect(res.kind).toBe("ok");
    if (res.kind === "ok") expect(res.data.isGlobalFounder).toBe(true);
  });

  it("labels Global only for the bound founder post, scoped posts by scope, and ignores names and job titles", async () => {
    session!.grants = [role("sys_admin")];
    tables.profiles!.find((x) => x.id === OMAR)!.full_name = "Global CEO"; // a name never grants the label
    tables.employees!.push({ id: "e3", user_id: AMINA, company_id: CA, first_name: "A", last_name: "B", job_title: "Global CTO", department_id: null, manager_id: null, employment_status: "active", deleted_at: null });
    tables.user_roles = [
      { id: "g1", user_id: ME, role: "ceo", company_id: null, country_code: null, revoked_at: null },
      { id: "g2", user_id: OMAR, role: "cto", company_id: null, country_code: null, revoked_at: null },
      { id: "g3", user_id: AMINA, role: "ceo", company_id: CA, country_code: null, revoked_at: null },
    ];
    rpcs.is_protected_founder = true;
    const d = await ok();
    const byUser = (u: string) => d.people.find((p) => p.userId === u)!.roles;
    expect(byUser(ME)[0]!.verifiedFounder).toBe(true);
    expect(byUser(OMAR)[0]!.verifiedFounder).toBe(true);
    // a scoped CEO is never asked and never Global, whatever their job title says
    expect(byUser(AMINA)[0]!.verifiedFounder).toBeUndefined();
  });

  it("a failed founder confirmation shows no Global label and marks the post unconfirmed; a clear 'no' marks nothing", async () => {
    session!.grants = [role("sys_admin")];
    tables.user_roles = [{ id: "g1", user_id: ME, role: "ceo", company_id: null, country_code: null, revoked_at: null }];
    rpcErrors.is_protected_founder = true;
    let d = await ok();
    const mine = () => d.people.find((p) => p.userId === ME)!.roles[0]!;
    expect(mine().verifiedFounder).toBeUndefined(); expect(mine().globalUnconfirmed).toBe(true);
    rpcErrors.is_protected_founder = false; rpcs.is_protected_founder = false;
    d = await ok();
    expect(mine().verifiedFounder).toBeUndefined(); expect(mine().globalUnconfirmed).toBeUndefined();
  });

  it("a failed directory read is flagged, so the list never shows false emptiness", async () => {
    session!.grants = [role("sys_admin")];
    for (const t of ["profiles", "employees", "user_roles"]) {
      failingTables = new Set([t]);
      expect((await ok()).peopleReadFailed, t).toBe(true);
    }
    failingTables = new Set();
    expect((await ok()).peopleReadFailed).toBe(false);
  });
});
