import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

const root = join(__dirname, "../..");
const page = readFileSync(join(root, "app/(app)/page.tsx"), "utf8");
const css = readFileSync(join(root, "app/os-sig-my-day.css"), "utf8");

describe("My Day layout source guards", () => {
  it("on a phone the card that needs a decision comes before the counts and the week; on a wide screen the order is the page's own", () => {
    const order = (needle: string) => Number(new RegExp(`order-(\\d)[^"]*"[^>]*>(?:<[A-Za-z]+ [^>]*>)*\\s*${needle}`).exec(page)?.[1] ?? NaN);
    expect(order("<DecisionsCard")).toBe(1);
    expect(order("<MyWorkToday")).toBe(2);
    expect(order("<AttendanceClockCard")).toBe(3);
    expect(page).toMatch(/order-4 grid grid-cols-2 gap-3 xl:order-none/);
    expect(page).toContain("xl:grid-cols-[minmax(0,68fr)_minmax(0,32fr)]");
    expect(page).toMatch(/aria-labelledby="hr-today" className="order-last/);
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
