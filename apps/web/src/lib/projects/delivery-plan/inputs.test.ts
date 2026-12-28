import { describe, expect, it } from "vitest";
import { canReceive, canRemove, decisionNeedsNote, decisionsFor, friendlyDpError, inputMissing, neededOnText, parseNeededOn, sortInputs, STALE_INPUT_MESSAGE, taskHref } from "./inputs";
import type { OsInput } from "./os";

const i = (o: Partial<OsInput>): OsInput => ({ id: "x", item_id: null, line_id: null, title: "T", destination: null, format: null, responsible_kind: "client", responsible_org: null, follow_up_owner_id: "u", follow_up_owner_name: "Fictional Lee", deadline: "2027-03-10", status: "requested", received_version: 0, received_at: null, outstanding_question: null, decided_at: null, decision_note: null, assigned_task_id: null, version: 1, received_file_id: null, received_file_hidden: false, events: [], ...o });

describe("input ordering and missing", () => {
  it("late first, then open by deadline, then closed", () => {
    const list = [i({ title: "closed", status: "accepted", deadline: "2027-01-01" }), i({ title: "open later", deadline: "2027-04-01" }), i({ title: "late", deadline: "2027-02-01" }), i({ title: "open soon", deadline: "2027-03-01" }), i({ title: "no deadline", deadline: null })];
    expect(sortInputs(list, "2027-03-05").map((x) => x.title)).toEqual(["late", "open soon", "open later", "no deadline", "closed"]);
  });
  it("says what is missing", () => {
    expect(inputMissing(i({ status: "requested" }))).toEqual(["Nothing received yet"]);
    expect(inputMissing(i({ status: "received", received_version: 2 }))).toEqual(["A decision on version 2"]);
    expect(inputMissing(i({ status: "clarification", outstanding_question: "Which logo?", follow_up_owner_id: null, deadline: null }))).toEqual(["An answer to: Which logo?", "A named follow-up owner", "A deadline"]);
    expect(inputMissing(i({ status: "accepted" }))).toEqual([]);
  });
  it("decisions, receipt, removal and links", () => {
    expect(decisionsFor("received")).toContain("accepted");
    expect(decisionsFor("requested")).toEqual(["not_needed"]);
    expect(decisionNeedsNote("rejected") && decisionNeedsNote("clarification") && !decisionNeedsNote("accepted")).toBe(true);
    expect(canReceive({ status: "accepted" })).toBe(false);
    expect(canRemove({ received_version: 1 })).toBe(false);
    expect(taskHref("p1", "t1")).toBe("/projects/p1/work?task=t1");
    const ID = "11111111-1111-4111-8111-111111111111";
    expect(parseNeededOn(`line:${ID}`)).toEqual({ itemId: null, lineId: ID });
    expect(parseNeededOn("")).toEqual({ itemId: null, lineId: null });
    expect(parseNeededOn("bad")).toBeNull();
    expect(neededOnText({ item_id: "gone", line_id: null }, { items: [] })).toBe("Activation removed");
    expect(friendlyDpError({ code: "40001", message: "x" }, (m) => m)).toBe(STALE_INPUT_MESSAGE);
    expect(friendlyDpError({ code: "55000", message: "This input was changed by someone else. Reload and try again" }, (m) => m)).toBe(STALE_INPUT_MESSAGE);
    expect(friendlyDpError({ code: "55000", message: "Some other state refusal" }, (m) => m)).toBe("Some other state refusal");
  });
});
