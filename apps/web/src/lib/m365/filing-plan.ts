// ONE FILING PLAN ACROSS THE GROUP (Package 6). A single, pure, reusable mapping from each supported kind of file to its authoritative destination, and the folder templates for the company sites and the Group
// sites. It describes where things BELONG; it moves nothing and creates nothing by itself. Nothing here is a new provider, a new permission or a new fallback.
//   - Physical placement of a private record file stays exactly what private-store.ts makes (the approved library root, then AREA[family], the company, an opaque record folder). The numbers below only ORDER
//     navigation (a company site's areas, an employee's sections); they never rewrite an existing path and never mean "one library per heading".
//   - Controlled originals are REFERENCED from where they are used, never copied: a quotation holds a pinned reference, a project holds a link to the cleared Sales input, a claim holds its receipt.
//   - Areas that have no file workflow in the app are TEMPLATE ONLY: the folder names and who may see them are written down here and provisioned by the owner; the app creates nothing there.
import { AREA, GROUP_OF, type AccessGroup, type Family } from "./private-store";
import { PROJECT_SECTIONS } from "./fm1/templates";
import { BRANCH_NAMES } from "./fm1/names";

export type PlanStatus = "implemented" | "template_only" | "deferred";
export type Audience = "hr_admin" | "hr_restricted" | "commercial_private" | "company_shared" | "project_cleared" | "sales_working" | "group_resources" | "group_leadership" | "owner_only";

/** The kinds of file the app handles, mapped to the family the existing code uses (or to the route that does not store its own copy). */
export type FileKind = Family | "legacy_reference" | "attach_or_copy_route" | "cleared_input_link";

export type FilingEntry = {
  kind: FileKind;
  /** Where a person finds it (the existing screen or record), so a destination is never "somewhere in SharePoint". */
  foundFrom: string;
  /** The numbered area of the company site this belongs to (navigation order only). */
  area: string;
  /** HR only: the employee section. */
  employeeSection?: string;
  group: AccessGroup | "working" | "none";
  /** The first physical folder under the approved library root: the SAME value private-store.ts writes (null where the file is referenced, not stored again). */
  physicalArea: string | null;
  audience: Audience;
  status: PlanStatus;
  /** The code that decides it (the source of the claim). */
  source: string;
  note?: string;
};

export const EMPLOYEE_SECTIONS = ["01 Onboarding", "02 Employment", "03 Identity & Immigration", "04 Insurance", "05 Letters", "06 Employment Changes", "07 Exit"] as const;
export type EmployeeSection = (typeof EMPLOYEE_SECTIONS)[number];
/** Narrowly restricted record kinds: no file workflow exists for them today; they are listed so an owner provisions them restricted and nothing is ever filed there by default. */
export const RESTRICTED_HR_RECORDS = ["Medical", "Performance", "Disciplinary", "Compensation", "Case records"] as const;

export const AREAS = [
  "01 Sales & Business Development", "02 Jobs", "03 Commercial", "04 Design, Content & Engineering", "05 Operations & Procurement", "06 Inventory & Warehouse",
  "07 People & HR", "08 Finance", "09 Company & Legal", "10 Marketing & Growth", "11 IT & Internal Systems", "12 Staff Resources",
] as const;

const hr = (kind: Family, foundFrom: string, section: EmployeeSection | undefined, source: string, note?: string): FilingEntry =>
  ({ kind, foundFrom, area: "07 People & HR", employeeSection: section, group: "hr", physicalArea: AREA[kind], audience: kind === "hr_identity_document" ? "hr_restricted" : "hr_admin", status: "implemented", source, note });

export const FILING_PLAN: Record<FileKind, FilingEntry> = {
  hr_employee_document: hr("hr_employee_document", "Employees > the employee > Documents", "02 Employment", "lib/hr/document-types.ts + lib/actions/employeeDocuments.ts", "Visa, labor card, certificate and other documents; visa and labor card are filed under 03 by hrSectionFor."),
  hr_identity_document: hr("hr_identity_document", "Employees > the employee > Documents (identity)", "03 Identity & Immigration", "lib/actions/employeeDocuments.ts (attachIdentityFile)", "Readable by the person and their HR Admin only."),
  hr_insurance_document: hr("hr_insurance_document", "Employees > the employee > Insurance", "04 Insurance", "lib/actions/employees.ts (addInsurancePolicy)"),
  hr_receipt: hr("hr_receipt", "Reimbursements > the claim > the line", undefined, "lib/actions/reimbursements.ts", "A receipt stays under the authorised claim; it is never filed in an employee section."),
  hr_letter: hr("hr_letter", "Employees > the employee > Letters", "05 Letters", "lib/actions/letters.ts"),
  commercial_original: { kind: "commercial_original", foundFrom: "Sales > the enquiry > Files (purchase order, signed quotation, contract, priced originals)", area: "03 Commercial", group: "commercial", physicalArea: AREA.commercial_original, audience: "commercial_private", status: "implemented", source: "lib/m365/commercial-private.ts (crmMsPrepare)", note: "Priced originals are private and are never copied to the working folders." },
  quotation_asset: { kind: "quotation_asset", foundFrom: "Sales > the enquiry > Quotations (the issued document's pinned logo and line pictures)", area: "03 Commercial", group: "commercial", physicalArea: AREA.quotation_asset, audience: "commercial_private", status: "implemented", source: "lib/crm/quotations/pin-assets.ts", note: "An immutable pinned copy owned by the issued revision; the source is referenced at issue time, then never read again." },
  company_logo: { kind: "company_logo", foundFrom: "Admin > Companies > Issuer details", area: "10 Marketing & Growth", group: "shared", physicalArea: AREA.company_logo, audience: "company_shared", status: "implemented", source: "lib/m365/commercial-private.ts (msPutLogo)" },
  proj_private_media: { kind: "proj_private_media", foundFrom: "Projects > the project > Documents (restricted and evidence files)", area: "02 Jobs", group: "commercial", physicalArea: AREA.proj_private_media, audience: "commercial_private", status: "implemented", source: "lib/m365/commercial-private.ts (projMsPrepare)", note: "Private project media is not part of the Project workspace's cleared inputs." },
  crm_working_file: { kind: "crm_working_file", foundFrom: "Sales > the enquiry > Working files (Sales workspace)", area: "02 Jobs", group: "working", physicalArea: null, audience: "sales_working", status: "implemented", source: "lib/m365/fm1 (Enquiries/<year>/<reference - client - event>/Sales)", note: "Brief, stand design, reference images and videos, unpriced BOQ, brand assets, technical drawings. Priced originals never go here." },
  proj_working_file: { kind: "proj_working_file", foundFrom: "Projects > the project > Files (Project workspace)", area: "02 Jobs", group: "working", physicalArea: null, audience: "project_cleared", status: "implemented", source: "lib/m365/fm1 (…/<job>/Project: 00 Brief … 10 Completion, Activations)", note: "Project staff see cleared inputs only." },
  cleared_input_link: { kind: "cleared_input_link", foundFrom: "Projects > the project > 02 Cleared inputs", area: "02 Jobs", group: "none", physicalArea: null, audience: "project_cleared", status: "implemented", source: "lib/m365/fm1 + the Sales handover", note: "A LINK to the cleared Sales original (exact revision), never a second copy." },
  legacy_reference: { kind: "legacy_reference", foundFrom: "The record that already points at the old file", area: "per the record's own area", group: "none", physicalArea: null, audience: "owner_only", status: "implemented", source: "lib/m365/legacy-resolve.ts + migration/*", note: "Found through the durable source-key mapping. In fully migrated mode it never reads Supabase Storage. Migration of real files is not run here." },
  attach_or_copy_route: { kind: "attach_or_copy_route", foundFrom: "Attach a file / copy to another record (existing routes)", area: "per the destination record's own area", group: "none", physicalArea: null, audience: "owner_only", status: "implemented", source: "lib/m365/commercial-private.ts (msCopyIn) and the CRM/Projects attach routes", note: "A copy is made only inside the destination's own approved library after the same permission check; there is no cross-company copy." },
};

/** Every Family the app can store has exactly one entry, and its group and first folder are the code's own. */
export function entryFor(kind: FileKind): FilingEntry { return FILING_PLAN[kind]; }

/** The employee section of a document type key (`employee:visa`, `identity:passport` ...). Unknown keys go to 02 Employment, the ordinary place for employment papers. */
export function hrSectionFor(family: Family, typeKey?: string | null): EmployeeSection | null {
  if (family === "hr_receipt") return null;                                    // stays under the claim
  if (family === "hr_identity_document") return "03 Identity & Immigration";
  if (family === "hr_insurance_document") return "04 Insurance";
  if (family === "hr_letter") return "05 Letters";
  const code = (typeKey ?? "").split(":")[1] ?? "";
  if (code === "visa" || code === "labor_card" || code === "passport" || code === "emirates_id" || code === "iqama") return "03 Identity & Immigration";
  return "02 Employment";
}

// ---------------------------------------------------------------------------------------------------------------------------------------------------------------------
// Folder templates (provision-only configuration; the app never creates unused folders)
// ---------------------------------------------------------------------------------------------------------------------------------------------------------------------
/** `access`: a folder reached only by a NARROWER audience than its area (the owner provisions it restricted). Payroll and Banking are separate audiences from each other and from the rest of Finance. */
export type TreeNode = { name: string; note?: string; access?: "restricted" | "payroll" | "banking"; children?: TreeNode[] };
const leaf = (name: string, note?: string, access?: TreeNode["access"]): TreeNode => ({ name, note, ...(access ? { access } : {}) });
const group = (name: string, children: TreeNode[], note?: string, access?: TreeNode["access"]): TreeNode => ({ name, note, ...(access ? { access } : {}), children });

/** One company site. The SAME for every company (UAE, Saudi Arabia, Poland, a future one): only the company's own name and library differ. Numbers order navigation only. */
export function companySiteTemplate(): TreeNode[] {
  return [
    { name: AREAS[0], children: [leaf("Pipeline & Outreach"), leaf("Accounts & Agencies"), group("Clients", [leaf("<client>")]), group("Agencies", [leaf("<agency>")]), group("Exhibitions", [group("<year>", [leaf("<exhibition>")])]), group("Outreach", [leaf("<year>")]), leaf("Local credentials", "company credentials and registrations used in sales; never passwords or secrets"), leaf("Local resources")] },
    { name: AREAS[1], note: "Working workspaces of the job folder lifecycle (the code's own names, FM1). The Protected root is a SEPARATE root, never inside these.", children: [
      { name: BRANCH_NAMES.enquiries, children: [{ name: "<year>", children: [{ name: "<reference - client - event>", children: [leaf("Sales", "brief, stand design, reference images and videos, unpriced BOQ, brand assets, technical drawings")] }] }] },
      { name: BRANCH_NAMES.in_progress, children: [{ name: "<reference - client - event>", children: [leaf("Sales"), { name: "Project", children: [...PROJECT_SECTIONS.map((s) => leaf(s)), leaf("Activations", "one numbered folder per confirmed activation, e.g. 01 Interactive table")] }] }] },
      { name: BRANCH_NAMES.completed, children: [{ name: "<completion year>", children: [leaf("<reference - client - event>")] }] },
    ] },
    { name: AREAS[2], note: "Private: priced originals, signed quotations, contracts. Reached through the enquiry, never browsed.", children: [
      leaf("Originals (private library)"), leaf("Issued quotation assets (pinned)"),
      leaf("Job estimates"), leaf("Quotations"), leaf("Proposals"), leaf("Purchase orders"), leaf("Variations"), leaf("Authorisations"),
      leaf("Restricted agreements", "contracts and signed commercial terms; narrow audience", "restricted"), leaf("Pricing", "rate cards and priced build-ups; narrow audience", "restricted"),
    ] },
    { name: AREAS[3], children: [leaf("Templates & standards"), leaf("Reusable creative assets"), leaf("Reusable 3D assets"), leaf("Standards"), leaf("Software"), leaf("R&D"), leaf("Repository references", "links to the code and design repositories; no source files are filed here")] },
    { name: AREAS[4], children: [leaf("Suppliers & purchasing"), leaf("Suppliers"), group("Purchases", [group("<year>", [leaf("<reference>")])]), leaf("Shipping"), leaf("Customs"), leaf("Offices & facilities"), leaf("Supplier prices", "restricted supplier price lists", "restricted")] },
    { name: AREAS[5], children: [leaf("Equipment records"), leaf("Warehouse checks & safety"), leaf("Equipment manuals"), leaf("Inspections"), group("Repairs & warranty", [leaf("<equipment>")]), group("Transaction evidence", [leaf("<reference>")])] },
    { name: AREAS[6], note: "Private HR library: opaque record folders. People see employee ID and name in authorised views; the folders themselves carry neither.", children: [
      leaf("Vacancies"), group("Employees", [group("<employee ID - name> (authorised views only; storage identifiers are opaque)", EMPLOYEE_SECTIONS.map((s) => leaf(s)))], "one place per employee record: leaving or rehire on the same record moves nothing"),
      { name: "Restricted (narrow audience, none filed by default)", note: "private cases and sensitive records", access: "restricted", children: RESTRICTED_HR_RECORDS.map((r) => leaf(r)) }, leaf("Administration"),
    ] },
    { name: AREAS[7], children: [leaf("Local financial originals"), group("Financial year", [leaf("<year>")]), leaf("Receivables"), leaf("Payables"), leaf("Project finance"), leaf("Expenses & advances"), group("Payroll", [group("<year>", [leaf("<month>")])], "monthly payroll; its own audience, separate from banking and from the rest of Finance", "payroll"), leaf("Banking", "bank records; its own audience, separate from payroll", "banking"), leaf("Tax"), leaf("Audit"), leaf("Reports")] },
    { name: AREAS[8], children: [leaf("Local legal originals"), leaf("Corporate records"), leaf("Licences"), leaf("Property"), leaf("Insurance"), leaf("Cases"), leaf("Compliance & renewals")] },
    { name: AREAS[9], children: [leaf("Brand & logos"), group("Cleared media", [leaf("<job>")], "only material cleared for marketing"), group("Campaigns", [leaf("<year>")]), leaf("Approved exports"), leaf("Publication records"), leaf("Reports")] },
    { name: AREAS[10], children: [leaf("Internal systems documentation"), leaf("Systems"), leaf("Devices"), leaf("Licences"), leaf("Continuity & recovery documentation", "procedures only: no secrets and no backup contents are ever filed here")] },
    { name: AREAS[11], children: [leaf("Policies & guides"), leaf("Local handbooks"), leaf("Policies"), leaf("Benefits"), leaf("Office & safety guidance"), leaf("Forms & templates"), leaf("Links to Group masters", "links only: the master stays in Group Resources")] },
  ];
}

/** The Enginious Group sites: two audiences. Local legal and financial originals stay with their company, never here. */
export function groupSiteTemplate(): { resources: TreeNode[]; leadership: TreeNode[] } {
  return {
    resources: ["Brand", "Logos", "Company profile", "Cleared case studies", "Standards", "Training", "Templates", "Policies"].map((n) => leaf(n)),
    leadership: ["Governance", "Ownership", "Strategy", "Expansion", "Partnerships", "Consolidated reports"].map((n) => leaf(n)),
  };
}
export const GROUP_AUDIENCES = { resources: "group_resources", leadership: "group_leadership" } as const;

/** A readable tree for the handoff (also what an owner reads to provision). */
export function renderTree(nodes: TreeNode[], indent = ""): string {
  return nodes.map((n) => `${indent}${n.name}${n.note ? `   # ${n.note}` : ""}\n${n.children ? renderTree(n.children, indent + "  ") : ""}`).join("");
}

export const FAMILIES = Object.keys(GROUP_OF) as Family[];

/** How each numbered area is served TODAY: by an existing workflow (named), or template only (the owner provisions the folders; the app files nothing there). A claim of "implemented" must name its code. */
export const AREA_COVERAGE: Record<(typeof AREAS)[number], { status: PlanStatus; workflow: string; kinds: FileKind[] }> = {
  "01 Sales & Business Development": { status: "template_only", workflow: "Sales enquiries hold the working files; clients, agencies, exhibitions and outreach folders are provisioned by the owner", kinds: [] },
  "02 Jobs": { status: "implemented", workflow: "FM1/FM2 job folder lifecycle, Sales working files and Project files", kinds: ["crm_working_file", "proj_working_file", "proj_private_media", "cleared_input_link"] },
  "03 Commercial": { status: "implemented", workflow: "Sales > the enquiry > Files and Quotations (private commercial library, pinned assets)", kinds: ["commercial_original", "quotation_asset"] },
  "04 Design, Content & Engineering": { status: "template_only", workflow: "no file workflow; reusable assets and standards are filed by their owners", kinds: [] },
  "05 Operations & Procurement": { status: "template_only", workflow: "no file workflow; purchase and shipping records are filed by their owners", kinds: [] },
  "06 Inventory & Warehouse": { status: "template_only", workflow: "no file workflow in the app; Inventory records carry no files today", kinds: [] },
  "07 People & HR": { status: "implemented", workflow: "Employees > Documents, Insurance, Letters and Reimbursement receipts (private HR library)", kinds: ["hr_employee_document", "hr_identity_document", "hr_insurance_document", "hr_letter", "hr_receipt"] },
  "08 Finance": { status: "template_only", workflow: "no file workflow; payroll and banking folders are separate restricted audiences provisioned by the owner", kinds: [] },
  "09 Company & Legal": { status: "template_only", workflow: "no file workflow; the company logo is filed under 10", kinds: [] },
  "10 Marketing & Growth": { status: "implemented", workflow: "Admin > Companies > Issuer details (company logo)", kinds: ["company_logo"] },
  "11 IT & Internal Systems": { status: "template_only", workflow: "no file workflow; no secrets or backup contents are ever filed", kinds: [] },
  "12 Staff Resources": { status: "template_only", workflow: "no file workflow; links to Group masters only", kinds: [] },
};
