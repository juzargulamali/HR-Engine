import { describe, expect, it } from "vitest";
import { roleBadgeLabel } from "./role-scope";

describe("roleBadgeLabel", () => {
  it("says Global only for the verified founder post", () => {
    expect(roleBadgeLabel({ role: "ceo", companyId: null, countryCode: null, verifiedFounder: true }, "CEO")).toBe("Global CEO");
    expect(roleBadgeLabel({ role: "cto", companyId: null, countryCode: null, verifiedFounder: true }, "CTO")).toBe("Global CTO");
    // unknown or unconfirmed: the plain title, never Global and never an invented warning in the badge
    expect(roleBadgeLabel({ role: "ceo", companyId: null, countryCode: null }, "CEO")).toBe("CEO");
  });
  it("names the company or country of a scoped CEO or CTO, even if flagged", () => {
    expect(roleBadgeLabel({ role: "ceo", companyId: "c", verifiedFounder: true }, "CEO", "Enginious A")).toBe("CEO of Enginious A");
    expect(roleBadgeLabel({ role: "cto", companyId: null, countryCode: "AE" }, "CTO")).toBe("CTO for AE (country only)");
  });
  it("leaves other roles as their ordinary label, so System Administrator is never a founder badge", () => {
    expect(roleBadgeLabel({ role: "sys_admin", companyId: null, verifiedFounder: true }, "System Administrator")).toBe("System Administrator");
  });
});
