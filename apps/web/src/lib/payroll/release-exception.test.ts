import { describe, expect, it } from "vitest";
import { exceptionNextWords, parseExceptionList, parseExceptionView } from "./release-exception";

// Row 97: the exception view and list are read strictly; anything unexpected is "could not load", never an empty or permissive state.
const view = (o: Record<string, unknown> = {}) => ({
  exception: null, findings: [{ finding_id: "f1", period: "2041-05", employee_name: "Fictional One", leave_start: "2041-05-04", leave_end: "2041-05-06", kind: "unresolved", note_state: null }],
  approved: { currency_totals: [{ currency: "AED", total: 6000, lines: 1, people: 1 }], line_count: 1 }, can_request: true, can_decide: false, next_actor: "finance", blocked_because: null, no_eligible_executive: false, ...o });

describe("parseExceptionView", () => {
  it("reads a view and says who acts next", () => {
    const v = parseExceptionView(view())!;
    expect(v.findings[0]).toMatchObject({ period: "2041-05", kind: "unresolved" });
    expect(exceptionNextWords(v)).toBe("Next: Finance requests the exception, with a reason.");
  });
  it("is null for a shape it does not know", () => {
    for (const bad of [null, [], {}, view({ can_request: "yes" }), view({ next_actor: "robot" }), view({ findings: [{ finding_id: "f1" }] }), view({ exception: { id: "x", status: "weird", reason: "r", basis_key: "k" } }), view({ approved: { currency_totals: "no" } })]) expect(parseExceptionView(bad)).toBeNull();
  });
  it("a declined exception says how to go on", () => {
    const v = parseExceptionView(view({ exception: { id: "x", status: "declined", reason: "r", basis_key: "k" } }))!;
    expect(exceptionNextWords(v)).toBe("Settle the difference with HR first, or request again with a new reason.");
  });
});
describe("parseExceptionList", () => {
  it("reads a list and refuses a bad row as a whole", () => {
    const ok = { exception_id: "x", run_id: "r", company_name: "Fictional Alder LLC", period: "2041-05", status: "requested", requested_by_name: "Fictional Finance", requested_at: null, can_decide: true };
    expect(parseExceptionList([ok])).toHaveLength(1);
    expect(parseExceptionList([ok, { ...ok, status: "?" }])).toBeNull();
    expect(parseExceptionList({})).toBeNull();
  });
});
