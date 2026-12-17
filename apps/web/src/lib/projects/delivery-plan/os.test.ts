import { describe, expect, it } from "vitest";
import { EMPTY_EXTRAS, inputNext, languageStates, type OsExtras } from "./os";

const lines = [{ id: "l1" }, { id: "l2" }] as never;
describe("language states (never blank-means-fine)", () => {
  it("work, na and unset are three different things", () => {
    const ex: OsExtras = { ...EMPTY_EXTRAS, line_ext: [{ line_id: "l1", language: "en", verified_at: null, verified_by_name: null, verified_note: null }], item_langs: [{ item_id: "i1", language: "ar", applicable: false }] };
    expect(languageStates({ id: "i1", lines }, ex)).toEqual({ en: "work", ar: "na" });
    expect(languageStates({ id: "i2", lines }, ex)).toEqual({ en: "work", ar: "unset" });
    expect(languageStates({ id: "i1", lines: [] as never }, EMPTY_EXTRAS)).toEqual({ en: "unset", ar: "unset" });
  });
  it("a language with work is work even if it was once marked not applicable", () => {
    const ex: OsExtras = { ...EMPTY_EXTRAS, line_ext: [{ line_id: "l2", language: "ar", verified_at: null, verified_by_name: null, verified_note: null }], item_langs: [{ item_id: "i1", language: "ar", applicable: false }] };
    expect(languageStates({ id: "i1", lines }, ex).ar).toBe("work");
  });
});
describe("who acts next on an input", () => {
  const base = { responsible_kind: "agency" as const, responsible_org: "Studio Nine", follow_up_owner_name: "Dana", outstanding_question: null, deadline: "2027-05-20" };
  it("names the organisation while waiting, flags lateness, and names the follow-up owner when received", () => {
    expect(inputNext({ ...base, status: "requested" }, "2027-05-01")).toMatchObject({ who: "Studio Nine", late: false });
    expect(inputNext({ ...base, status: "requested" }, "2027-06-01").late).toBe(true);
    expect(inputNext({ ...base, status: "received" }, "2027-06-01")).toMatchObject({ who: "Dana", late: false });
    expect(inputNext({ ...base, status: "clarification", outstanding_question: "Which font?" }, "2027-05-01").action).toContain("Which font?");
    expect(inputNext({ ...base, status: "accepted" }, "2027-06-01")).toMatchObject({ who: "", late: false });
  });
});
