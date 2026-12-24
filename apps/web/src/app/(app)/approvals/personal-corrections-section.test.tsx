/**
 * @vitest-environment jsdom
 */
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import { failing, fakeSupabase, rows } from "@/test/fake-supabase";

vi.mock("server-only", () => ({}));
vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));
vi.mock("@/lib/supabase/server", () => ({ createClient: async () => fakeSupabase() }));
vi.mock("@/lib/auth/session", () => ({ getCurrentSession: async () => null }));

import { PersonalCorrectionsSection, loadPersonalCorrectionsToActOn } from "./personal-corrections-section";
import type { PersonalCorrection } from "@/lib/hr/personal-corrections";

// HR Batch 1: the small Approvals section for a correction an HR or Finance colleague asked for on their own record. Fictional data.
const base: PersonalCorrection = {
  id: "c1", company_id: "co1", company_name: "Fictional Alpha LLC", employee_id: "e-hr", requester_name: "Fictional Requester", category: "pay_input",
  subject: "Transport allowance, April", current_value: "AED 300", proposed_value: "AED 450", difference: "+AED 150", effective_date: "2026-04-01", reason: "Agreed in the March review.",
  status: "waiting", created_at: "2026-04-02T08:00:00Z", route_state: "with_reviewer", handler_name: "Fictional Manager", responsible: "Fictional Manager",
  next_step: "Waiting for Fictional Manager to decide.", decision_note: null, applied_reference: null, my_part: "decide",
};
type Client = Parameters<typeof loadPersonalCorrectionsToActOn>[0];
const client = (tables = {}, rpcs = {}) => fakeSupabase(tables, rpcs) as unknown as Client;
const html = async (tables = {}, rpcs = {}) => renderToStaticMarkup(<PersonalCorrectionsSection load={await loadPersonalCorrectionsToActOn(client(tables, rpcs))} />);

describe("Approvals: corrections to a colleague's own record", () => {
  it("the deciding manager sees the case: recorded now, asked for, difference, date, reason, who is responsible and the next step, with Approve and Decline", async () => {
    const out = await html({}, { list_personal_corrections: { data: [base], error: null } });
    for (const text of ["Fictional Requester", "Transport allowance, April", "AED 300", "AED 450", "+AED 150", "1 Apr 2026", "Agreed in the March review.", "Responsible: Fictional Manager", "Waiting for Fictional Manager to decide.", "You decide this request.", "Approve", "Decline"]) expect(out).toContain(text);
    expect(out).not.toContain("Name reviewer");
    expect(out).not.toContain("Mark as corrected");
  });

  it("an HR Admin who can arrange a reviewer gets the picker without the requester in it, is told they do not decide, and gets no decision buttons", async () => {
    const arrange = { ...base, my_part: "arrange" as const, route_state: "needs_reviewer" as const, handler_name: null, responsible: "HR Admin (Fictional Other HR)", next_step: "Kept, and needs a reviewer: no reporting manager is set for the requester." };
    const out = await html({ employees: rows([{ id: "e-hr", first_name: "Fictional", last_name: "Requester", company_id: "co1" }, { id: "e-m", first_name: "Fictional", last_name: "Lead", company_id: "co1" }, { id: "e-x", first_name: "Other", last_name: "Company", company_id: "co2" }]) }, { list_personal_corrections: { data: [arrange], error: null } });
    expect(out).toContain("Waiting: needs a reviewer");
    expect(out).toContain("You can name one; you do not decide it.");
    expect(out).toContain("Fictional Lead");
    expect(out).not.toContain(">Fictional Requester</option>");
    expect(out).not.toContain("Other Company");
    expect(out).toContain("Name reviewer");
    expect(out).not.toContain("Approve");
  });

  it("a difference that was not given says so, and a list of reviewers that fails to load says so rather than showing an empty picker", async () => {
    const arrange = { ...base, difference: null, my_part: "arrange" as const };
    const out = await html({ employees: failing() }, { list_personal_corrections: { data: [arrange], error: null } });
    expect(out).toContain("Not stated");
    expect(out).toContain("Could not load the people who can be named as reviewer");
    expect(out).not.toContain("Name reviewer");
  });

  it("an approved request shows the link step to someone who may make the correction, with a link to the employee's record", async () => {
    const apply = { ...base, status: "approved" as const, route_state: null, my_part: "apply" as const, responsible: "HR Admin or Finance (not the requester)", next_step: "Approved by Fictional Manager. An authorised person other than the requester now makes the correction with the usual tool and links it here." };
    // CHANGED (HR Batch 1 round 2; Q24, Q27). Before: a free-text "Where the correction was made" box and "Mark as corrected" were always
    // offered. Now the step offers only the completed changes the database found; with none it says the request stays open and why.
    const link = { change_kind: "pay_change", change_id: "66666666-6666-4666-8666-666666666666", label: "Pay change: basic 5000.00 to 5150.00 AED, from 01 Apr 2026; prepared by Fictional Second HR, approved by Fictional Finance", happened_at: "2026-04-03T09:00:00Z" };
    const out = await html({}, { list_personal_corrections: { data: [apply], error: null }, list_personal_correction_links: { data: [link], error: null } });
    expect(out).toContain("Approved, not yet corrected");
    expect(out).toContain('href="/employees/e-hr"');
    expect(out).toContain("The approval alone changes nothing.");
    expect(out).toContain("Mark as corrected");
    expect(out).toContain('value="pay_change:66666666-6666-4666-8666-666666666666"');
    expect(out).toContain("prepared by Fictional Second HR, approved by Fictional Finance");
    expect(out).not.toContain("Where the correction was made");

    const none = await html({}, { list_personal_corrections: { data: [apply], error: null }, list_personal_correction_links: { data: [], error: null } });
    expect(none).toContain("No completed correction can be linked yet, so this request stays open.");
    expect(none).toContain("it counts once a second authorised person approved it and it is in force");
    expect(none).toContain("A note is not enough");
    expect(none).not.toContain("Mark as corrected");

    const failed = await html({}, { list_personal_corrections: { data: [apply], error: null }, list_personal_correction_links: { data: null, error: { code: "XX000", message: "down" } } });
    expect(failed).toContain("Could not load the recorded changes that can be linked. This is a problem loading the list, not an empty list.");
    expect(failed).not.toContain("No completed correction can be linked yet");
    expect(failed).not.toContain("Mark as corrected");
  });

  it("the requester's own requests and requests the person may only view are not drawn here; with nothing to act on the section is absent", async () => {
    expect(await html({}, { list_personal_corrections: { data: [{ ...base, my_part: "requester" }, { ...base, id: "c2", my_part: "view" }], error: null } })).toBe("");
    expect(await html({}, { list_personal_corrections: { data: [], error: null } })).toBe("");
  });

  it("a failed read says it could not load; it is never shown as nothing waiting. Not installed in this environment: the section is absent", async () => {
    expect(await html({}, { list_personal_corrections: failing() })).toContain("Could not load the correction requests");
    expect(await html({}, { list_personal_corrections: { data: { unexpected: true }, error: null } })).toContain("Could not load the correction requests");
    expect(await html({}, { list_personal_corrections: { data: null, error: { message: "not found", code: "PGRST202" } } })).toBe("");
  });
});
