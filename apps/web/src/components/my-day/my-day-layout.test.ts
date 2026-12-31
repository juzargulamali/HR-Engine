import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

const root = join(__dirname, "../..");
const page = readFileSync(join(root, "app/(app)/page.tsx"), "utf8");
const css = readFileSync(join(root, "app/os-sig-my-day.css"), "utf8");

describe("My Day layout source guards", () => {
  it("the DOM is the priority sequence: no CSS order, no contents wrappers, no positive tabindex, no duplicated cards", () => {
    expect(page).not.toMatch(/\border-(\d|last|first|none)\b|xl:order-|\bcontents\b|tabIndex=\{[1-9]/);
    const at = (needle: string) => page.indexOf(needle);
    const seq = ["<DayHero", "<AttentionLine", "<DecisionsCard", "<SiteAssignmentsCard", "<NextDispatch", "<AttendanceClockCard", "<MyWorkToday", "<DeliveryWeekCard", 'aria-label="Today at a glance"', "<OperationsSummary", "<SalesPipeline", "<ProjectHealth", "<PeopleToday"].map(at);
    expect(seq.every((n) => n > 0)).toBe(true);
    expect([...seq].sort((a, b) => a - b)).toEqual(seq);
    for (const c of ["<DayHero", "<DecisionsCard", "<MyWorkToday", "<AttendanceClockCard", "<SiteAssignmentsCard", "<PeopleToday", "<NextDispatch", "<OperationsSummary", "<DeliveryWeekCard", "<SalesPipeline", "<ProjectHealth"]) expect(page.split(c).length - 1).toBe(1);
    // the People & HR section stays last in the DOM
    expect(page.indexOf('aria-labelledby="hr-today"')).toBeGreaterThan(at("<PeopleToday"));
  });
  it("the wide screen keeps two columns, placed by the grid alone", () => {
    expect(page).toContain("os-day-grid");
    expect(css).toContain("grid-template-columns: minmax(0, 1.35fr) minmax(0, 1fr)");
  });
  it("every stylesheet rule is scoped under .os-signature and no text is set below 12px", () => {
    const rules = css.replace(/\/\*[\s\S]*?\*\//g, "").split("}").map((r) => r.trim()).filter(Boolean);
    for (const r of rules) {
      const sel = (r.replace(/^@media[^{]*\{/, "").split("{")[0] ?? "").trim();
      if (sel) expect(sel).toContain(".os-signature");
    }
    for (const m of css.matchAll(/font-size:\s*([\d.]+)px/g)) expect(Number(m[1])).toBeGreaterThanOrEqual(12);
  });
});
