import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

const root = join(__dirname, "../..");
const page = readFileSync(join(root, "app/(app)/page.tsx"), "utf8");
const css = readFileSync(join(root, "app/os-sig-my-day.css"), "utf8");

describe("My Day layout source guards", () => {
  it("the DOM is the priority sequence: no CSS order, no contents wrappers, no positive tabindex, no duplicated cards", () => {
    expect(page).not.toMatch(/\border-(\d|last|first|none)\b|xl:order-|\bcontents\b|tabIndex=\{[1-9]/);
    const at = (needle: string) => page.indexOf(needle, page.indexOf("One reading order"));
    const seq = ["<DecisionsCard", "<MyWorkToday", "<AttendanceClockCard", "<SiteAssignmentsCard", "<PeopleToday", "<NextDispatch", 'aria-label="Today at a glance"', "<OperationsSummary", "<DeliveryWeekCard", "<SalesPipeline", "<ProjectHealth"].map(at);
    expect(seq.every((n) => n > 0)).toBe(true);
    expect([...seq].sort((a, b) => a - b)).toEqual(seq);
    for (const c of ["<DecisionsCard", "<MyWorkToday", "<AttendanceClockCard", "<SiteAssignmentsCard", "<PeopleToday", "<NextDispatch", "<OperationsSummary", "<DeliveryWeekCard", "<SalesPipeline", "<ProjectHealth"]) expect(page.split(c).length - 1).toBe(1);
    // the People & HR section stays last in the DOM
    expect(page.indexOf('aria-labelledby="hr-today"')).toBeGreaterThan(at("<ProjectHealth"));
  });
  it("the wide screen keeps the 68/32 columns and the counts strip across both, placed by grid area only", () => {
    expect(page).toContain("xl:grid-cols-[minmax(0,68fr)_minmax(0,32fr)]");
    expect(page).toContain("xl:col-start-2");
    expect(page).toContain("xl:col-start-1");
    expect(page).toContain("xl:col-span-full xl:row-start-1");
    expect(page).toMatch(/hasStrip \? "xl:row-start-2" : "xl:row-start-1"/);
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
