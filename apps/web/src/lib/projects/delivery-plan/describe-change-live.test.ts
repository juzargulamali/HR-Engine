import { describe, expect, it } from "vitest";
import { describeChange } from "./model";

const name = (_f: string, v: string) => ({ A: "Ann", B: "Bo", C: "Cy" } as Record<string, string>)[v] ?? v;
const change = { changes: { assignee_id: { from: "A", to: "C" } } } as never;

describe("describeChange on a pending owner or date proposal", () => {
  it("Work moved the owner A to B, proposal is C: says the stored value is the plan's and the task shows B", () => {
    expect(describeChange(change, name, { assignee_id: "B" })).toEqual(["Assigned to: proposed Cy. The plan's stored value is Ann; the task now shows Bo"]);
  });
  it("the task still matches the stored value: unchanged wording", () => {
    expect(describeChange(change, name, { assignee_id: "A" })).toEqual(["Assigned to: Ann to Cy"]);
  });
  it("no live value known (no task, hardware): unchanged wording", () => {
    expect(describeChange(change, name)).toEqual(["Assigned to: Ann to Cy"]);
    expect(describeChange(change, name, {})).toEqual(["Assigned to: Ann to Cy"]);
  });
  it("only owner and date fields are affected; a date proposal against a moved task is explained too", () => {
    const d = { changes: { needed_by: { from: "2027-03-10", to: "2027-04-01" }, notes: { from: "x", to: "y" } } } as never;
    const t = describeChange(d, (_f, v) => v, { needed_by: "2027-03-24" });
    expect(t[0]).toContain("the task now shows 2027-03-24");
    expect(t[1]).toMatch(/x to y$/);
  });
});
