import { describe, expect, it } from "vitest";
import { chooseWorkCompany, rememberedCompany } from "./work-company";

const A = { id: "a" }, B = { id: "b" }, C = { id: "c" };

describe("chooseWorkCompany", () => {
  it("an allowed address wins over the kept choice and the employer", () => {
    expect(chooseWorkCompany([A, B, C], { asked: "c", remembered: "b", home: "a" })).toMatchObject({ company: C, from: "asked", refused: false });
  });
  it("one allowed company is used straight away", () => {
    expect(chooseWorkCompany([B])).toMatchObject({ company: B, from: "only", refused: false });
  });
  it("then the kept choice, then the employer, when still allowed", () => {
    expect(chooseWorkCompany([A, B, C], { remembered: "b", home: "c" })).toMatchObject({ company: B, from: "remembered" });
    expect(chooseWorkCompany([A, C], { remembered: "b", home: "c" })).toMatchObject({ company: C, from: "home" });
  });
  it("with no safe choice it asks: never the first by name or by order, and not an employer it cannot use", () => {
    expect(chooseWorkCompany([A, B])).toMatchObject({ company: null, from: "choose" });
    expect(chooseWorkCompany([A, B], { home: "c", remembered: "c" })).toMatchObject({ company: null, from: "choose" });
  });
  it("an address the person cannot use is never silently replaced", () => {
    expect(chooseWorkCompany([A, B], { asked: "x", remembered: "b", home: "a" })).toMatchObject({ company: null, from: "choose", refused: true });
    expect(chooseWorkCompany([B], { asked: "x" })).toMatchObject({ company: B, refused: true });
  });
});

describe("rememberedCompany", () => {
  it("is read only by the same person in the same sign-in", () => {
    expect(rememberedCompany("u1:s1:cB", "u1:s1")).toBe("cB");
    expect(rememberedCompany("u1:s1:cB", "u1:s2")).toBeNull();
    expect(rememberedCompany("u1:s1:cB", "u2:s1")).toBeNull();
    expect(rememberedCompany("u1:s1:cB", null)).toBeNull();
    expect(rememberedCompany(undefined, "u1:s1")).toBeNull();
  });
});
