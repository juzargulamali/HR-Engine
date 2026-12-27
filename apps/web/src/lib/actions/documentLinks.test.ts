import { beforeEach, describe, expect, it, vi } from "vitest";

// openDocumentLink: a link is made only on request, for one document, with a short life, after the same checks the Documents tab applies.
const state = vi.hoisted(() => ({
  session: null as null | { userId: string; employeeId: string | null; grants: { role: string; companyId: string | null; countryCode: string | null }[]; loadFailed?: boolean },
  doc: null as null | { employee_id: string; file_path: string | null },
  docError: false,
  company: "c-1",
  signed: [] as { bucket: string; path: string; seconds: number }[],
  tables: [] as string[],
}));

vi.mock("server-only", () => ({}));
// The Microsoft half (m365/hr-private.ts) has its own tests (hrMicrosoftOnly.test.ts); here every key is "not in Microsoft", so the older private bucket is read exactly as before.
vi.mock("@/lib/m365/hr-private", () => ({ msLookup: async () => "none", msOpen: async () => ({ url: null, error: "unused" }) }));
vi.mock("@/lib/auth/session", () => ({ getCurrentSession: async () => state.session }));
vi.mock("@/lib/supabase/server", () => ({
  createClient: async () => ({
    from: (table: string) => {
      state.tables.push(table);
      const result = table === "employees" ? { data: { company_id: state.company }, error: null } : { data: state.docError ? null : state.doc, error: state.docError ? { message: "down" } : null };
      const chain = { select: () => chain, eq: () => chain, maybeSingle: async () => result };
      return chain;
    },
    storage: { from: (bucket: string) => ({ createSignedUrl: async (path: string, seconds: number) => { state.signed.push({ bucket, path, seconds }); return { data: { signedUrl: `https://files.example.test/${path}?t=1` }, error: null }; } }) },
  }),
}));

import { openDocumentLink } from "./documentLinks";

const DOC = "11111111-1111-4111-8111-111111111111";
const hr = { userId: "u-hr", employeeId: "e-hr", grants: [{ role: "hr_admin", companyId: "c-1", countryCode: null }] };

beforeEach(() => {
  state.session = hr; state.doc = { employee_id: "e-9", file_path: "c-1/e-9/medical.pdf" }; state.docError = false; state.company = "c-1"; state.signed = []; state.tables = [];
});

describe("openDocumentLink", () => {
  it("gives the HR Admin of the employee's company a link that lasts one minute, from the right private bucket", async () => {
    expect(await openDocumentLink("employee", DOC)).toEqual({ url: "https://files.example.test/c-1/e-9/medical.pdf?t=1", error: null });
    expect(state.signed).toEqual([{ bucket: "employee-documents", path: "c-1/e-9/medical.pdf", seconds: 60 }]);
    await openDocumentLink("identity", DOC);
    expect(state.signed[1]).toMatchObject({ bucket: "identity-documents", seconds: 60 });
    expect(state.tables).toContain("identity_documents");
  });

  it("gives the person their own document", async () => {
    state.session = { userId: "u-9", employeeId: "e-9", grants: [] };
    expect((await openDocumentLink("identity", DOC)).url).toBeTruthy();
  });

  it("makes no link for someone the Documents tab would not show it to, even if the row were readable: a manager, Finance, another company's HR", async () => {
    for (const grants of [[], [{ role: "finance", companyId: "c-1", countryCode: null }], [{ role: "line_manager", companyId: "c-1", countryCode: null }], [{ role: "hr_admin", companyId: "c-2", countryCode: null }]]) {
      state.session = { userId: "u-x", employeeId: "e-x", grants };
      expect(await openDocumentLink("employee", DOC)).toEqual({ url: null, error: "This document is not available to you, or it no longer exists." });
    }
    expect(state.signed).toEqual([]);
  });

  it("makes no link when the row is not visible, has no file, the id is not an id, the person is signed out or their access could not be read", async () => {
    state.doc = null;
    expect((await openDocumentLink("employee", DOC)).error).toBe("This document is not available to you, or it no longer exists.");
    state.doc = { employee_id: "e-9", file_path: null };
    expect((await openDocumentLink("employee", DOC)).error).toBe("No file is attached to this document.");
    expect((await openDocumentLink("employee", "../../etc")).url).toBeNull();
    expect((await openDocumentLink("payslips", DOC)).url).toBeNull();
    state.session = null;
    expect((await openDocumentLink("employee", DOC)).error).toMatch(/signed out/);
    state.session = { ...hr, loadFailed: true };
    expect((await openDocumentLink("employee", DOC)).error).toMatch(/could not be checked/);
    expect(state.signed).toEqual([]);
  });

  it("a failed read says it could not load, not that there is no access", async () => {
    state.docError = true;
    expect(await openDocumentLink("employee", DOC)).toEqual({ url: null, error: "The document could not be loaded. Try again." });
  });
});

describe("openDocumentLink for a letter", () => {
  const letterDoc = (status: string) => ({ employee_id: "e-9", status, file_path: "c-1/e-9/letters/l1.pdf" }) as never;
  it("HR Admin of the employee's company in every status; the employee only once it is issued; nobody else", async () => {
    for (const status of ["draft", "pending_approval", "issued", "void"]) { state.doc = letterDoc(status); expect((await openDocumentLink("letter", DOC)).url, status).toBeTruthy(); }
    expect(state.signed.every((s) => s.bucket === "letters" && s.seconds === 60)).toBe(true);
    state.signed = [];
    state.session = { userId: "u-9", employeeId: "e-9", grants: [] };
    state.doc = letterDoc("pending_approval");
    expect(await openDocumentLink("letter", DOC)).toEqual({ url: null, error: "This letter is available once it is approved." });
    state.doc = letterDoc("issued");
    expect((await openDocumentLink("letter", DOC)).url).toBeTruthy();
    state.session = { userId: "u-x", employeeId: "e-x", grants: [{ role: "hr_admin", companyId: "c-2", countryCode: null }] };
    expect((await openDocumentLink("letter", DOC)).error).toBe("This document is not available to you, or it no longer exists.");
    expect(state.signed).toHaveLength(1);
  });
});
