import { describe, expect, it } from "vitest";
import { handoverWelcome } from "./handover-welcome";

const base = { fromHandover: true, canManage: true, readOnly: false, activations: 0, pendingTechnologies: 0 };

describe("the note after accepting a handover", () => {
  it("a manager on an empty plan is told the one step that applies", () => {
    expect(handoverWelcome(base)).toBe("first_activation");
    expect(handoverWelcome({ ...base, pendingTechnologies: 2 })).toBe("bring_in");
  });
  it("nothing once an activation exists (the instruction is done)", () => {
    expect(handoverWelcome({ ...base, activations: 1 })).toBeNull();
    expect(handoverWelcome({ ...base, activations: 1, pendingTechnologies: 2 })).toBeNull();
  });
  it("nothing on a closed project or for a person who cannot build the plan", () => {
    expect(handoverWelcome({ ...base, readOnly: true })).toBeNull();
    expect(handoverWelcome({ ...base, canManage: false })).toBeNull();
    expect(handoverWelcome({ ...base, canManage: false, pendingTechnologies: 2 })).toBeNull();
  });
  it("nothing when the page was not opened from the handover", () => {
    expect(handoverWelcome({ ...base, fromHandover: false })).toBeNull();
  });
});
