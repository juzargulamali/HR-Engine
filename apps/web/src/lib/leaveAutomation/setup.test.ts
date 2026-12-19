import { describe, expect, it } from "vitest";
import { checkLeaveAutomationSetup } from "./setup";

describe("the setup check reports presence only", () => {
  it("says what is missing in plain words and nothing else", () => {
    expect(checkLeaveAutomationSetup({})).toMatchObject({ cronSecret: false, serviceKey: false });
    expect(checkLeaveAutomationSetup({}).needsSetup).toHaveLength(2);
    expect(checkLeaveAutomationSetup({ CRON_SECRET: "  ", SUPABASE_SERVICE_ROLE_KEY: "" }).needsSetup).toHaveLength(2); // blank is missing
    expect(checkLeaveAutomationSetup({ CRON_SECRET: "x", SUPABASE_SERVICE_ROLE_KEY: "y" })).toEqual({ cronSecret: true, serviceKey: true, needsSetup: [] });
  });
  it("never contains a value, a length or a fragment of either secret", () => {
    const out = JSON.stringify(checkLeaveAutomationSetup({ CRON_SECRET: "s3cr3t-cron-value", SUPABASE_SERVICE_ROLE_KEY: "eyJservice.role.key" }));
    expect(out).not.toMatch(/s3cr3t|eyJ|service\.role/);
    const missing = JSON.stringify(checkLeaveAutomationSetup({ CRON_SECRET: "s3cr3t-cron-value" }));
    expect(missing).not.toContain("s3cr3t");
  });
});
