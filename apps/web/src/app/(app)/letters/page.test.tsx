/**
 * @vitest-environment jsdom
 */
import { renderToStaticMarkup } from "react-dom/server";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { failing, fakeSupabase, rows, type FakeResult } from "@/test/fake-supabase";
import { canDownloadLetter } from "./download-rule";

vi.mock("server-only", () => ({}));
vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));
vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh: vi.fn(), push: vi.fn() }), usePathname: () => "/letters", redirect: vi.fn() }));
vi.mock("./issue-letter-form", () => ({ IssueLetterForm: () => null }));
vi.mock("./new-template-form", () => ({ NewTemplateForm: () => null }));
vi.mock("./delete-letter-button", () => ({ DeleteLetterButton: () => null }));
vi.mock("./delete-template-button", () => ({ DeleteTemplateButton: () => null }));

let grants: { role: string; companyId: string | null; countryCode: string | null }[] = [];
let signed: string[] = [];
const letter = (id: string, status: string) => ({ id, employee_id: "e1", template_id: "t1", status, generated_at: "2026-11-01T00:00:00Z", file_path: `c1/e1/letters/${id}.pdf` });
let employeeId: string | null = "e1";
let companiesResult: FakeResult = rows([{ id: "c1", legal_name: "Fictional Alder LLC" }, { id: "c2", legal_name: "Fictional Beech LLC" }]);
const queries: { table: string; calls: [string, unknown[]][] }[] = [];
const tables = (): Record<string, FakeResult | (() => FakeResult)> => ({
  companies: companiesResult,
  employees: rows([{ id: "e1", first_name: "Erin", last_name: "Employee", company_id: "c1", deleted_at: null }]),
  letter_templates: rows([{ id: "t1", name: "Salary certificate", template_type: "salary_certificate", requires_approval: true }]),
  generated_letters: rows([letter("l-pending", "pending_approval"), letter("l-issued", "issued"), letter("l-void", "void"), letter("l-draft", "draft")]),
});
vi.mock("@/lib/supabase/server", () => ({
  createClient: async () => {
    const base = fakeSupabase(tables());
    // Record the filters each read asks for, so a test can see which company a list was narrowed to.
    const from = (table: string) => {
      const entry = { table, calls: [] as [string, unknown[]][] };
      queries.push(entry);
      const inner = base.from(table) as never;
      const wrap = (target: unknown): unknown => new Proxy(function () {}, {
        get: (_t, prop) => (prop === "then" ? (target as PromiseLike<unknown>).then.bind(target) : (...args: unknown[]) => { entry.calls.push([String(prop), args]); return wrap((target as Record<string, (...a: unknown[]) => unknown>)[prop as string]!(...args)); }),
      });
      return wrap(inner);
    };
    return { ...base, from, storage: { from: () => ({ createSignedUrl: async (path: string) => { signed.push(path); return { data: { signedUrl: `https://files.test/${path}` } }; } }) } };
  },
}));
vi.mock("@/lib/auth/session", () => ({ getCurrentSession: async () => ({ userId: "u1", employeeId, email: null, fullName: "Person", grants }) }));

import LettersPage from "./page";

beforeEach(() => { grants = []; signed = []; employeeId = "e1"; queries.length = 0; companiesResult = rows([{ id: "c1", legal_name: "Fictional Alder LLC" }, { id: "c2", legal_name: "Fictional Beech LLC" }]); });
const filtersOn = (table: string) => queries.filter((q) => q.table === table).flatMap((q) => q.calls.filter(([m]) => m === "eq" || m === "in").map(([m, a]) => `${m}:${JSON.stringify(a)}`));

describe("canDownloadLetter", () => {
  it("an employee only for an issued letter; HR in every status", () => {
    for (const status of ["draft", "pending_approval", "void"]) expect(canDownloadLetter(status, false), status).toBe(false);
    expect(canDownloadLetter("issued", false)).toBe(true);
    for (const status of ["draft", "pending_approval", "issued", "void"]) expect(canDownloadLetter(status, true), status).toBe(true);
  });
});

describe("Letters page: Download (A17)", () => {
  it("an employee sees the status of a pending letter with no Download, and Download only on the issued one; no link is created at page load", async () => {
    grants = [{ role: "employee", companyId: "c1", countryCode: null }];
    const html = renderToStaticMarkup((await LettersPage()) as never);
    expect(html.match(/>Download</g)).toHaveLength(1);
    expect(html).toContain('data-testid="open-document-l-issued"');
    // No file address is in the page for any letter, and no link was made while rendering: it is asked for when Download is pressed.
    expect(html).not.toContain(".pdf");
    expect(html).not.toContain("files.test");
    expect(signed).toEqual([]);
    expect(html).toContain("pending approval");
    expect(html).toContain("Available once it is approved");
  });

  it("HR keeps Download in every status, to review before sign-off", async () => {
    grants = [{ role: "hr_admin", companyId: "c1", countryCode: null }];
    const html = renderToStaticMarkup((await LettersPage()) as never);
    expect(html.match(/>Download</g)).toHaveLength(4);
    expect(signed).toEqual([]);
    expect(html).not.toContain("Available once it is approved");
  });
});

describe("Letters page: every company a person covers, one at a time (PEOPLE-09)", () => {
  const hrBoth = [{ role: "hr_admin", companyId: "c1", countryCode: null }, { role: "hr_admin", companyId: "c2", countryCode: null }];

  it("an HR Admin of two companies gets a chooser and works in the chosen one only: its templates, its people, their letters", async () => {
    grants = hrBoth;
    const first = renderToStaticMarkup((await LettersPage({ searchParams: Promise.resolve({}) })) as never);
    expect(first).toContain("Letters: Fictional Alder LLC");
    expect(first).toContain('href="/letters?company=c2"');
    expect(filtersOn("letter_templates")).toContain('eq:["company_id","c1"]');
    expect(filtersOn("employees")).toContain('eq:["company_id","c1"]');
    expect(filtersOn("generated_letters")).toEqual(['in:["employee_id",["e1"]]']); // only letters of the chosen company's people

    queries.length = 0;
    const second = renderToStaticMarkup((await LettersPage({ searchParams: Promise.resolve({ company: "c2" }) })) as never);
    expect(second).toContain("Letters: Fictional Beech LLC");
    expect(filtersOn("letter_templates")).toContain('eq:["company_id","c2"]'); expect(filtersOn("letter_templates").join()).not.toContain('"c1"');
    expect(filtersOn("employees")).toContain('eq:["company_id","c2"]');
    expect(filtersOn("employees").join()).not.toContain('"c1"');
  });

  it("a company the person holds no role for cannot be chosen through the address", async () => {
    grants = [{ role: "hr_admin", companyId: "c1", countryCode: null }];
    const html = renderToStaticMarkup((await LettersPage({ searchParams: Promise.resolve({ company: "c2" }) })) as never);
    expect(html).toContain("Letters: Fictional Alder LLC");
    expect(html).not.toContain("company-chooser");
    expect(filtersOn("letter_templates")).toContain('eq:["company_id","c1"]');
  });

  it("an HR Admin with no employee record of their own still works in the company they were granted", async () => {
    employeeId = null;
    grants = [{ role: "hr_admin", companyId: "c2", countryCode: null }];
    const html = renderToStaticMarkup((await LettersPage()) as never);
    expect(html).toContain("Letters: Fictional Beech LLC");
    expect(html).toContain("Issue a letter");
  });

  it("nobody's role and no employee record: a plain no-access message; a failed read: could not load, never 'no letters' or 'no access'", async () => {
    employeeId = null;
    grants = [{ role: "finance", companyId: "c1", countryCode: null }];
    const none = renderToStaticMarkup((await LettersPage()) as never);
    expect(none).toContain("You do not have access to letters");
    companiesResult = failing();
    const failed = renderToStaticMarkup((await LettersPage()) as never);
    expect(failed).toContain("Could not load the letters");
    expect(failed).not.toContain("No letters yet");
    expect(failed).not.toContain("do not have access");
  });
});
