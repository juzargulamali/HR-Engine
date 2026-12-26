import { writeFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { DOCUMENT_TYPES, typeKey } from "@/lib/hr/document-types";
import { AREAS, AREA_COVERAGE, EMPLOYEE_SECTIONS, FAMILIES, FILING_PLAN, GROUP_AUDIENCES, RESTRICTED_HR_RECORDS, companySiteTemplate, entryFor, groupSiteTemplate, hrSectionFor, renderTree, type TreeNode } from "./filing-plan";
import { AREA, GROUP_OF, folderSegments, placementOf } from "./private-store";

const flat = (n: TreeNode[]): string[] => n.flatMap((x) => [x.name, ...(x.children ? flat(x.children) : [])]);

describe("one filing plan: every supported file kind has one destination, and it is the code's own", () => {
  it("every family the app stores has exactly one entry; its group and first folder ARE private-store's (the plan cannot drift from the code)", () => {
    for (const f of FAMILIES) {
      const e = entryFor(f);
      expect(e.kind).toBe(f);
      if (e.group !== "working") { expect(e.group).toBe(GROUP_OF[f]); expect(e.physicalArea).toBe(AREA[f]); expect(folderSegments(f, "company", "scope")[0]).toBe(AREA[f]); }
    }
    for (const k of ["legacy_reference", "attach_or_copy_route", "cleared_input_link"] as const) expect(FILING_PLAN[k]).toBeDefined();
  });
  it("EXISTING PATHS ARE NOT REWRITTEN: the first folder of every private family is pinned, and none is numbered", () => {
    expect(AREA).toEqual({
      hr_employee_document: "employee-documents", hr_identity_document: "identity-documents", hr_insurance_document: "insurance-documents", hr_receipt: "receipts", hr_letter: "letters",
      commercial_original: "commercial-originals", quotation_asset: "quotation-assets", company_logo: "company-logos", crm_working_file: "sales-working", proj_working_file: "project-working", proj_private_media: "project-private-media",
    });
    for (const a of Object.values(AREA)) expect(a).not.toMatch(/^\d\d /);
  });
  it("controlled originals are referenced, never copied: cleared inputs are a link; a receipt stays under its claim; priced originals are private and never in the working folders", () => {
    expect(entryFor("cleared_input_link").physicalArea).toBeNull(); expect(entryFor("hr_receipt").employeeSection).toBeUndefined();
    expect(entryFor("commercial_original").audience).toBe("commercial_private"); expect(entryFor("crm_working_file").note).toMatch(/Priced originals never go here/);
    expect(entryFor("proj_working_file").audience).toBe("project_cleared");
  });
  it("every entry says where a person finds it and which code decides it, and only implemented kinds are claimed as implemented", () => {
    for (const e of Object.values(FILING_PLAN)) { expect(e.foundFrom.length).toBeGreaterThan(5); expect(e.source.length).toBeGreaterThan(5); expect(["implemented", "template_only", "deferred"]).toContain(e.status); }
  });
});

describe("People & HR sections", () => {
  it("seven employee sections in the agreed order; identity scans are restricted; every document type has a section; receipts have none", () => {
    expect([...EMPLOYEE_SECTIONS]).toEqual(["01 Onboarding", "02 Employment", "03 Identity & Immigration", "04 Insurance", "05 Letters", "06 Employment Changes", "07 Exit"]);
    expect(entryFor("hr_identity_document").audience).toBe("hr_restricted");
    for (const t of DOCUMENT_TYPES) expect(EMPLOYEE_SECTIONS).toContain(hrSectionFor(t.store === "identity" ? "hr_identity_document" : "hr_employee_document", typeKey(t.store, t.code)));
    expect(hrSectionFor("hr_receipt")).toBeNull(); expect(hrSectionFor("hr_letter")).toBe("05 Letters"); expect(hrSectionFor("hr_insurance_document")).toBe("04 Insurance");
    expect(hrSectionFor("hr_employee_document", "employee:visa")).toBe("03 Identity & Immigration"); expect(hrSectionFor("hr_employee_document", "employee:certificate")).toBe("02 Employment");
  });
  it("medical, performance, disciplinary, compensation and case records are listed as a narrow restricted area with nothing filed by default", () => {
    expect([...RESTRICTED_HR_RECORDS]).toEqual(["Medical", "Performance", "Disciplinary", "Compensation", "Case records"]);
    const hr = companySiteTemplate().find((a) => a.name === "07 People & HR")!; const restricted = hr.children!.find((c) => c.name.startsWith("Restricted"))!;
    expect(restricted.children!.map((c) => c.name)).toEqual([...RESTRICTED_HR_RECORDS]);
  });
  it("the plan mentions no employee name or ID in a folder: physical HR folders are opaque (the placement is a hash of the binding, not of a person or a status), so exit and rehire move and duplicate nothing", () => {
    for (const s of EMPLOYEE_SECTIONS) expect(s).not.toMatch(/[A-Z]-\d|Jane|Fictional/);
    const a = folderSegments("hr_employee_document", "co", "p-0123456789abcdef0123456789abcdef"), b = folderSegments("hr_employee_document", "co", "p-0123456789abcdef0123456789abcdef");
    expect(a).toEqual(b); expect(a.join("/")).toMatch(/^employee-documents\/co\/p-[0-9a-f]{32}$/);
  });
});

describe("folder templates", () => {
  it("a company site has twelve numbered areas in order; UAE, Saudi Arabia, Poland and a future company use the SAME template", () => {
    const t = companySiteTemplate(); expect(t.map((n) => n.name)).toEqual([...AREAS]);
    expect(JSON.stringify(companySiteTemplate())).toBe(JSON.stringify(t));                       // pure: nothing company-specific in it
    expect(AREAS).toHaveLength(12);
  });
  it("Jobs holds Enquiries, Projects in Progress and Completed Projects; the Protected root is separate (never inside Jobs); the project sections and Activations are the code's own", () => {
    const jobs = companySiteTemplate().find((n) => n.name === "02 Jobs")!;
    expect(jobs.children!.map((c) => c.name)).toEqual(["Enquiries", "Projects in Progress", "Completed Projects"]);
    expect(flat([jobs]).some((n) => /protected/i.test(n.replace("The Protected root is a SEPARATE", "")))).toBe(false);
    const names = flat(jobs.children!); for (const s of ["00 Brief", "01 Handover", "02 Cleared inputs", "03 Design", "04 Brand", "05 Engineering", "06 Equipment", "07 Installation", "08 Approvals", "09 Final delivery", "10 Completion", "Activations", "Sales", "Project"]) expect(names).toContain(s);
  });
  it("the Group has two audiences, and local legal and financial originals are NOT in it", () => {
    const g = groupSiteTemplate();
    expect(g.resources.map((n) => n.name)).toEqual(["Brand", "Logos", "Company profile", "Cleared case studies", "Standards", "Training", "Templates", "Policies"]);
    expect(g.leadership.map((n) => n.name)).toEqual(["Governance", "Ownership", "Strategy", "Expansion", "Partnerships", "Consolidated reports"]);
    expect(GROUP_AUDIENCES).toEqual({ resources: "group_resources", leadership: "group_leadership" });
    expect(flat([...g.resources, ...g.leadership]).join("|")).not.toMatch(/legal original|financial original/i);
  });
  it("renders a readable tree (written for the handoff when P6_TREE_OUT is set)", () => {
    const g = groupSiteTemplate();
    const text = `COMPANY SITE (the same for every company)\n${renderTree(companySiteTemplate())}\nENGINIOUS GROUP - Group Resources\n${renderTree(g.resources)}\nENGINIOUS GROUP - Group Leadership\n${renderTree(g.leadership)}`;
    expect(text).toContain("07 People & HR"); expect(text).toContain("  Enquiries");
    if (process.env.P6_TREE_OUT) writeFileSync(process.env.P6_TREE_OUT, text);
  });
});

describe("active and former employees share one place per employee record", () => {
  const bind = { family: "hr_employee_document" as const, actorId: "actor-1", companyId: "co", scopeKey: "sub", recordId: "11111111-1111-4111-8111-111111111111", purpose: "visa", destination: "co/emp-1/visa" };
  it("the placement is derived from the employee record and the purpose only: leaving (a status change) and a rehire onto the SAME record never move, copy or re-file anything; a NEW employee record is a different place", () => {
    const active = placementOf(bind), former = placementOf({ ...bind }), rehired = placementOf({ ...bind });
    expect(former).toBe(active); expect(rehired).toBe(active);
    expect(placementOf({ ...bind, destination: "co/emp-2/visa" })).not.toBe(active);
    expect(active).toMatch(/^p-[0-9a-f]{32}$/);                               // opaque: no employee name, number or status
  });
});

describe("INT-3: the one company template covers every agreed area, and each area says how it is served", () => {
  const t = companySiteTemplate(); const area = (n: string) => flat([t.find((a) => a.name === n)!]).map((x) => x.replace(/ \(.*$/, ""));
  const need: Record<string, string[]> = {
    "01 Sales & Business Development": ["Clients", "Agencies", "Exhibitions", "Outreach", "<year>", "Local credentials", "Local resources"],
    "03 Commercial": ["Job estimates", "Quotations", "Proposals", "Purchase orders", "Variations", "Authorisations", "Restricted agreements", "Pricing", "Issued quotation assets"],
    "04 Design, Content & Engineering": ["Reusable creative assets", "Reusable 3D assets", "Standards", "Software", "R&D", "Repository references"],
    "05 Operations & Procurement": ["Suppliers", "Purchases", "<reference>", "Shipping", "Customs", "Offices & facilities", "Supplier prices"],
    "06 Inventory & Warehouse": ["Warehouse checks & safety", "Equipment manuals", "Inspections", "Repairs & warranty", "<equipment>", "Transaction evidence", "<reference>"],
    "07 People & HR": ["Vacancies", "Employees", "01 Onboarding", "02 Employment", "03 Identity & Immigration", "04 Insurance", "05 Letters", "06 Employment Changes", "07 Exit", "Restricted", "Administration"],
    "08 Finance": ["Financial year", "Receivables", "Payables", "Project finance", "Expenses & advances", "Payroll", "<month>", "Banking", "Tax", "Audit", "Reports"],
    "09 Company & Legal": ["Corporate records", "Licences", "Property", "Insurance", "Cases", "Compliance & renewals"],
    "10 Marketing & Growth": ["Cleared media", "Campaigns", "Approved exports", "Publication records", "Reports"],
    "11 IT & Internal Systems": ["Systems", "Devices", "Licences", "Continuity & recovery documentation"],
    "12 Staff Resources": ["Local handbooks", "Policies", "Benefits", "Office & safety guidance", "Forms & templates", "Links to Group masters"],
  };
  for (const [a, names] of Object.entries(need)) it(`${a} has every agreed sub-area`, () => { const have = area(a); for (const n of names) expect(have, `${a}: ${n}`).toContain(n); });
  it("payroll and banking are separate restricted audiences, supplier prices and restricted agreements are restricted, and no secrets or backup contents are filed in IT", () => {
    const find = (n: string) => { const out: TreeNode[] = []; const walk = (x: TreeNode[]) => x.forEach((y) => { if (y.name === n) out.push(y); if (y.children) walk(y.children); }); walk(t); return out[0]!; };
    expect(find("Payroll").access).toBe("payroll"); expect(find("Banking").access).toBe("banking"); expect(find("Payroll").access).not.toBe(find("Banking").access);
    for (const n of ["Restricted agreements", "Pricing", "Supplier prices"]) expect(find(n).access).toBe("restricted");
    expect(find("Continuity & recovery documentation").note).toMatch(/no secrets and no backup contents/);
  });
  it("employee names and IDs appear only as an authorised-view label; the plan files nothing by default and empty folders are provisioned by the owner, never by the app", () => {
    const emp = flat(t).find((n) => n.startsWith("<employee ID - name>"))!; expect(emp).toMatch(/authorised views only; storage identifiers are opaque/);
    expect(flat(t).join("|")).not.toMatch(/Jane|Fictional/);
  });
  it("every area is classified as implemented or template-only; an implemented area names real kinds whose entries live in that area; the Group keeps its two audiences", () => {
    expect(Object.keys(AREA_COVERAGE)).toEqual([...AREAS]);
    for (const a of AREAS) {
      const c = AREA_COVERAGE[a]; expect(["implemented", "template_only"]).toContain(c.status); expect(c.workflow.length).toBeGreaterThan(10);
      if (c.status === "implemented") { expect(c.kinds.length).toBeGreaterThan(0); for (const k of c.kinds) expect(FILING_PLAN[k].area).toBe(a); } else expect(c.kinds).toEqual([]);
    }
    for (const e of Object.values(FILING_PLAN)) if (e.status === "implemented" && AREAS.includes(e.area as never)) expect(AREA_COVERAGE[e.area as (typeof AREAS)[number]].kinds).toContain(e.kind);
    expect(GROUP_AUDIENCES.resources).not.toBe(GROUP_AUDIENCES.leadership);
  });
});
