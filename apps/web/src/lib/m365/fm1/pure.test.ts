import { describe, expect, it } from "vitest";
import { BRANCH_NAMES, completionYear, containerName, isContainerNameFor, jobYear, safeJobName } from "./names";
import { PROJECT_SECTIONS, activationPlan } from "./templates";
import { assessPermissions, permissionFingerprint } from "./boundary";

describe("names", () => {
  it("strips path characters, collapses spaces, caps length, keeps Arabic", () => {
    expect(safeJobName('Stand: "Al/Noor" #5 %  Expo?.. ')).toBe("Stand AlNoor 5 Expo");
    expect(safeJobName("جناح  النور")).toBe("جناح النور");
    expect(safeJobName("x".repeat(200))).toHaveLength(60);
    expect(safeJobName("///")).toBe("Untitled");
  });
  it("container name is REF - safe name; matching by reference only", () => {
    expect(containerName("OPP-0042", "My: Stand")).toBe("OPP-0042 - My Stand");
    expect(isContainerNameFor("OPP-0042", "OPP-0042 - Whatever")).toBe(true);
    expect(isContainerNameFor("OPP-0042", "OPP-0042")).toBe(true);
    expect(isContainerNameFor("OPP-0042", "OPP-00421 - Other")).toBe(false);
    expect(isContainerNameFor("OPP-0042", "xOPP-0042 - Other")).toBe(false);
  });
  it("years: enquiry year is UTC, completion year is the Dubai calendar", () => {
    expect(jobYear("2027-12-31T23:30:00Z")).toBe(2027);
    expect(completionYear("2027-12-31T21:30:00Z")).toBe(2028);                           // 01:30 on 1 January in Dubai
    expect(BRANCH_NAMES.in_progress).toBe("Projects in Progress");
  });
});

describe("templates", () => {
  it("has the eleven numbered project sections", () => {
    expect(PROJECT_SECTIONS).toHaveLength(11);
    expect(PROJECT_SECTIONS[0]).toBe("00 Brief"); expect(PROJECT_SECTIONS[10]).toBe("10 Completion");
  });
  it("creates only the folders the activation really has, with language folders only where applicable", () => {
    const p = activationPlan({ ordinal: 3, title: "LED: Wall", lines: [{ section: "content", description: "Moodboard (English)" }, { section: "content", description: "First draft (English)" }, { section: "content", description: "Final file (English)" }, { section: "hardware", description: "Panel" }], languages: ["en"] });
    expect(p.name).toBe("03 LED Wall");
    const names = p.children.map((c) => c.name);
    expect(names).toEqual(expect.arrayContaining(["Brief", "Inputs", "Moodboard", "Drafts", "Approved masters", "Hardware"]));
    expect(names).not.toContain("Storyboard"); expect(names).not.toContain("Software"); expect(names).not.toContain("Installation");
    expect(p.children.find((c) => c.name === "Drafts")!.children).toEqual(["EN"]);
    expect(p.children.find((c) => c.name === "Hardware")!.children).toEqual([]);
  });
  it("bilingual gets EN and AR; a not-applicable language gets none; apps map to Software, Drafts, Tests", () => {
    const p = activationPlan({ ordinal: 1, title: "App", lines: [{ section: "apps", description: "Build" }], languages: ["en", "ar"] });
    expect(p.children.map((c) => c.name).sort()).toEqual(["Drafts", "Software", "Tests"]);
    expect(p.children.find((c) => c.name === "Drafts")!.children).toEqual(["EN", "AR"]);
    expect(p.children.find((c) => c.name === "Software")!.children).toEqual([]);
    const none = activationPlan({ ordinal: 1, title: "App", lines: [{ section: "apps", description: "Build" }], languages: [] });
    expect(none.children.find((c) => c.name === "Drafts")!.children).toEqual([]);
  });
});

describe("permission boundary", () => {
  const entry = (id: string, roles = ["read"]) => ({ kind: "group" as const, id, roles });
  it("is stable under order and role order, and changes when who can see it changes", () => {
    const a = permissionFingerprint({ x: { readable: true, complete: false, entries: [entry("g1"), entry("g2", ["write", "read"])] } });
    const b = permissionFingerprint({ x: { readable: true, complete: false, entries: [entry("g2", ["read", "write"]), entry("g1")] } });
    expect(a).toBe(b);
    expect(permissionFingerprint({ x: { readable: true, complete: false, entries: [entry("g1")] } })).not.toBe(a);
    expect(a).toMatch(/^[0-9a-f]{64}$/);
  });
  it("blocks unreadable views, sharing links and unknown entries; passes a plain readable list", () => {
    expect(assessPermissions({ readable: false, complete: false, entries: [] })).toMatchObject({ ok: false, code: "unreadable" });
    expect(assessPermissions({ readable: true, complete: false, entries: [{ kind: "link", roles: ["read"] }] })).toMatchObject({ ok: false, code: "boundary" });
    expect(assessPermissions({ readable: true, complete: false, entries: [{ kind: "unknown", roles: [] }] })).toMatchObject({ ok: false, code: "boundary" });
    expect(assessPermissions({ readable: true, complete: false, entries: [entry("g")] })).toEqual({ ok: true });
  });
});
