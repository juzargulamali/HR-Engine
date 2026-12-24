import { describe, expect, it } from "vitest";
import { activationTemplate, enquiryTemplate, FM2_CATEGORIES, projectTemplate, seedPayload, templateItemKey } from "./templates";

describe("templates", () => {
  it("every item uses a known category and has a unique key and unique slot", () => {
    const all = [...enquiryTemplate(), ...projectTemplate(), ...activationTemplate({ activationItemId: "a", sections: ["content", "apps", "engineering", "site", "installation", "testing", "hardware"], languages: ["en", "ar"] })];
    for (const i of all) expect(FM2_CATEGORIES).toContain(i.category);
    expect(new Set(all.map((i) => i.templateKey + "|" + (i.language ?? "") + "|" + (i.activationItemId ?? ""))).size).toBe(all.length);
    expect(new Set(all.map(templateItemKey)).size).toBe(all.length);
  });
  it("covers each requested kind of file, with one slot per file", () => {
    const cats = new Set([...enquiryTemplate(), ...projectTemplate(), ...activationTemplate({ activationItemId: "a", sections: ["content", "engineering", "site"], languages: ["en"] })].map((i) => i.category));
    for (const c of ["brief", "stand_design", "reference_image", "reference_video", "boq", "brand_asset", "editable_source", "technical_file", "approval", "final_export", "install_evidence", "completion_evidence"]) expect(cats).toContain(c);
  });
  it("client items start awaiting the client and name the email or WhatsApp step without reading either", () => {
    for (const i of enquiryTemplate()) { expect(i.awaitingClient).toBe(true); expect(i.nextAction).toMatch(/email or WhatsApp/); expect(i.backing).toBe("crm_request"); }
  });
  it("bilingual content gets an item per language; a single language only that one; non-language sections none", () => {
    const both = activationTemplate({ activationItemId: "a", sections: ["content"], languages: ["en", "ar"] });
    expect(both.filter((i) => i.category === "final_export").map((i) => i.language).sort()).toEqual(["ar", "en"]);
    expect(activationTemplate({ activationItemId: "a", sections: ["content"], languages: ["ar"] }).every((i) => i.language === "ar")).toBe(true);
    expect(activationTemplate({ activationItemId: "a", sections: ["hardware"], languages: ["en", "ar"] }).every((i) => i.language === null)).toBe(true);
  });
  it("sections the activation lacks produce nothing, and repeated sections never duplicate an item", () => {
    expect(activationTemplate({ activationItemId: "a", sections: [], languages: ["en"] })).toEqual([]);
    const i = activationTemplate({ activationItemId: "a", sections: ["site", "installation"], languages: [] });
    expect(i).toHaveLength(1);
  });
  it("a template change only ever adds keys: seeding twice yields identical keys, and a new section adds without touching old keys", () => {
    const a = seedPayload("project", [{ itemId: "a", sections: ["content"], languages: ["en"] }]).map((i) => i.templateKey);
    const b = seedPayload("project", [{ itemId: "a", sections: ["content", "site"], languages: ["en"] }]).map((i) => i.templateKey);
    expect(seedPayload("project", [{ itemId: "a", sections: ["content"], languages: ["en"] }]).map((i) => i.templateKey)).toEqual(a);
    for (const k of a) expect(b).toContain(k);
    expect(b.length).toBeGreaterThan(a.length);
  });
});
