import { beforeEach, describe, expect, it, vi } from "vitest";

const RUN = "11111111-1111-4111-8111-111111111111";
type Grant = { role: string; companyId: string | null; countryCode: string | null };
const state = vi.hoisted(() => ({
  session: null as null | { grants: { role: string; companyId: string | null; countryCode: string | null }[]; loadFailed?: boolean },
  run: null as null | { id: string; company_id: string; status: string },
  runError: false,
  rpc: { data: null as unknown, error: null as null | { code?: string; message: string } },
  rpcCalls: 0,
}));
vi.mock("@/lib/auth/session", () => ({ getCurrentSession: async () => state.session }));
vi.mock("@/lib/supabase/server", () => ({
  createClient: async () => ({
    from: () => { const chain = { select: () => chain, eq: () => chain, maybeSingle: async () => (state.runError ? { data: null, error: { message: "down" } } : { data: state.run, error: null }) }; return chain; },
    rpc: async () => { state.rpcCalls += 1; return state.rpc; },
  }),
}));

import { POST } from "./route";

const call = (id = RUN) => POST(new Request(`http://localhost/api/payroll/${id}/reconciliation`, { method: "POST" }), { params: Promise.resolve({ id }) });
const fin = (companyId: string): Grant => ({ role: "finance", companyId, countryCode: null });
const exportAnswer = {
  file_format: "reconciliation-csv-1", version: 4, exported_at: "2030-03-02T08:00:00+00:00", exported_by: "Fictional Finance", company: "Fictional Alder LLC",
  run: { id: RUN, period_month: 2, period_year: 2030, state: "approved", prepared_by: "Fictional Preparer", prepared_at: null, finance_approver: "Fictional Approver", finance_approved_at: null, executive_authoriser: "Fictional Chief", authorised_at: null, marked_sent_at: null },
  rows: [{ employee_number: "F-1", employee_name: "=Fictional Formula", line_type: "basic_salary", description: null, amount: 5000, currency: "AED", quantity_days: null, entered_by_hand: false, entered_by: null, outcome: "included", reason_codes: ["in_force_whole_period"], notes: [], basis: {}, review_decision: null, review_reason: null, review_decided_by: null, review_decided_at: null }],
};

beforeEach(() => {
  state.session = { grants: [fin("cA")] };
  state.run = { id: RUN, company_id: "cA", status: "approved" };
  state.runError = false; state.rpc = { data: exportAnswer, error: null }; state.rpcCalls = 0;
});

describe("POST /api/payroll/[id]/reconciliation", () => {
  it("gives the roles that see the run on screen a versioned CSV of an approved run, with formula cells neutralised and never cached", async () => {
    for (const role of ["finance", "hr_admin", "ceo", "cto"]) {
      state.session = { grants: [{ role, companyId: "cA", countryCode: null }] };
      const res = await call();
      expect(res.status, role).toBe(200);
      expect(res.headers.get("Content-Disposition")).toBe('attachment; filename="payroll-reconciliation-2030-02-v4.csv"');
      expect(res.headers.get("Cache-Control")).toBe("no-store");
      const body = await res.text();
      expect(body).toContain(",'=Fictional Formula,");
      expect(body).not.toContain(",=Fictional Formula");
    }
  });

  it("another company's run, a run that is not visible, and a person with no payroll role all read as not found, and nothing is recorded", async () => {
    state.session = { grants: [fin("cB")] };
    expect((await call()).status).toBe(404);
    state.session = { grants: [{ role: "employee", companyId: "cA", countryCode: null }, { role: "line_manager", companyId: "cA", countryCode: null }] };
    expect((await call()).status).toBe(404);
    state.session = { grants: [fin("cA")] };
    state.run = null;
    expect((await call()).status).toBe(404);
    expect((await call("not-an-id")).status).toBe(404);
    expect(state.rpcCalls).toBe(0);
  });

  it("a draft, submitted, pending or rejected run offers no file", async () => {
    for (const status of ["draft", "submitted", "pending_approval", "rejected", "cancelled"]) {
      state.run = { id: RUN, company_id: "cA", status };
      const res = await call();
      expect(res.status, status).toBe(409);
      expect(await res.text()).toContain("only once the run is approved");
    }
    expect(state.rpcCalls).toBe(0);
  });

  it("the database's own refusal is honoured, and a failure says the file could not be made (no detail, no empty file)", async () => {
    state.rpc = { data: null, error: { code: "42501", message: "Not allowed" } };
    expect((await call()).status).toBe(404);
    state.rpc = { data: null, error: { code: "23514", message: "A reconciliation file exists only for an approved or sent payroll run." } };
    expect((await call()).status).toBe(409);
    state.rpc = { data: null, error: { message: "relation secret_table does not exist" } };
    let res = await call();
    expect(res.status).toBe(503);
    expect(await res.text()).not.toContain("secret_table");
    state.rpc = { data: { rows: "nonsense" }, error: null };
    res = await call();
    expect(res.status).toBe(503);
    state.runError = true;
    expect((await call()).status).toBe(503);
    state.session = { grants: [], loadFailed: true };
    expect((await call()).status).toBe(503);
    state.session = null;
    expect((await call()).status).toBe(401);
  });
});
