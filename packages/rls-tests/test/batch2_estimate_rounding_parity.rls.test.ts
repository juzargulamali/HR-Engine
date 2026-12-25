import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { milestoneAmounts } from "@enginious-hr/domain";
import { RlsTestDatabase } from "../src/harness";

// Batch 2 (SALES-08, rounding parity): the domain function milestoneAmounts and the SQL that issues a quotation (crm_estimates_quotations.sql, v_amount := round((t_net + t_vat) * value / 100, v_minor))
// must give the same amount for every percentage milestone, including the last one. Fictional numbers only; a real Postgres evaluates the SQL expression.
describe("Batch 2: estimate milestone rounding, domain and SQL agree", () => {
  const db = new RlsTestDatabase();
  beforeAll(async () => { await db.setup(); });
  afterAll(async () => { await db.teardown(); });
  const sqlAmount = async (gross: string, pct: string, minor: number) =>
    to(((await db.seed(`select to_char(round(${gross}::numeric * ${pct}::numeric / 100, ${minor}), 'FM999999999999990.${"0".repeat(minor)}') as v`)).rows[0] as { v: string }).v);
  const to = (s: string) => s;

  it("agrees on 600 generated totals and percentages at 2 and 3 minor units: every instalment but the last is the SQL rounding, the last is the remainder, none is negative, the sum is the total", async () => {
    let seed = 20270126; const rnd = (n: number) => { seed = (seed * 1103515245 + 12345) & 0x7fffffff; return seed % n; };
    for (const minor of [2, 3]) {
      for (let i = 0; i < 300; i++) {
        const gross = `${rnd(900000) + 1}.${String(rnd(10 ** minor)).padStart(minor, "0")}`;
        const a = rnd(98) + 1, b = rnd(99 - a) + 1;
        const pcts = [`${a}`, `${b}`, `${100 - a - b}`].filter((p) => Number(p) > 0);
        const got = milestoneAmounts(pcts.map((v, k) => ({ label: `M${k}`, kind: "percent" as const, value: v })), gross, minor);
        for (let k = 0; k < pcts.length - 1; k++) expect(got[k], `${gross} x ${pcts[k]}% at ${minor}`).toBe(await sqlAmount(gross, pcts[k]!, minor));
        const scale = 10 ** minor;
        const units = got.map((v) => Math.round(Number(v) * scale));
        expect(units.every((u) => u >= 0)).toBe(true);
        expect(units.reduce((s, u) => s + u, 0), `${gross} at ${minor}`).toBe(Math.round(Number(gross) * scale));
      }
    }
  }, 120_000);
  it("the owner's examples, in the domain: AED 100.01 at 33.33 / 33.33 / 33.34 is 33.33 + 33.33 + 33.35; AED 0.03 at 50 / 50 is 0.02 + 0.01; fixed and mixed schedules are unchanged", async () => {
    expect(milestoneAmounts([{ label: "A", kind: "percent", value: "33.33" }, { label: "B", kind: "percent", value: "33.33" }, { label: "C", kind: "percent", value: "33.34" }], "100.01", 2)).toEqual(["33.33", "33.33", "33.35"]);
    expect(milestoneAmounts([{ label: "A", kind: "percent", value: "50" }, { label: "B", kind: "percent", value: "50" }], "0.03", 2)).toEqual(["0.02", "0.01"]);
    expect(milestoneAmounts([{ label: "A", kind: "percent", value: "25" }, { label: "B", kind: "percent", value: "25" }, { label: "C", kind: "percent", value: "25" }, { label: "D", kind: "percent", value: "25" }], "0.02", 2)).toEqual(["0.01", "0.01", "0.00", "0.00"]);
    expect(milestoneAmounts([{ label: "A", kind: "amount", value: "40" }, { label: "B", kind: "amount", value: "60.01" }], "100.01", 2)).toEqual(["40.00", "60.01"]);
    expect(milestoneAmounts([{ label: "A", kind: "percent", value: "50" }, { label: "B", kind: "amount", value: "10" }], "100.00", 2)).toEqual(["50.00", "10.00"]);
    expect(await sqlAmount("0.03", "50", 2)).toBe("0.02");       // the first instalment is still the SQL half-up rounding
  });
});
