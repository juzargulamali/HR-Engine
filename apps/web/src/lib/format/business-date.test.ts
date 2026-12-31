import { describe, expect, it } from "vitest";
import { resolveCountryTimeZone } from "@enginious-hr/domain";
import { momentDateText } from "./business-date";
import { claimPayrollText, type ClaimPosition } from "@/lib/payroll/claim-position";
import { dateText } from "@/lib/projects/format";

const AT = "2026-12-29T20:30:00Z";

describe("a stored moment is dated in the business's time zone", () => {
  it.each([["AE", "30 Dec 2026"], ["SA", "29 Dec 2026"], ["PL", "29 Dec 2026"]])("%s", (country, day) => {
    expect(momentDateText(AT, resolveCountryTimeZone(country))).toBe(day);
    expect(claimPayrollText({ claim_id: "c", payroll_position: "on_a_sent_run", run_id: null, run_status: "approved", sent_at: AT, period_month: 12, period_year: 2026 } as ClaimPosition, false, resolveCountryTimeZone(country))).toContain(`marked as sent on ${day}.`);
  });
  it("leaves a date-only value alone, whatever the zone", () => {
    expect(dateText("2026-12-29")).toBe("29 Dec 2026");
  });
});
