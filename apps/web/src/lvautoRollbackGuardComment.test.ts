// The owner pack must never recommend running the destructive rollback as a diagnostic (it really drops rows 77 to 79 while nothing was posted).
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";

const pack = (f: string) => readFileSync(resolve(__dirname, "../../../supabase/manual-sql", f), "utf8");

describe("lvauto_90_rollback.sql GUARD ORDER comment", () => {
  const sql = pack("lvauto_90_rollback.sql");
  const line = sql.split("\n").find((l) => l.startsWith("-- GUARD ORDER:")) ?? "";
  it("says the file is destructive and must not be run as a diagnostic or test, and points at the read-only files", () => {
    expect(line).toMatch(/DESTRUCTIVE/);
    expect(line).toMatch(/Never run it as a diagnostic or a test/);
    expect(line).toMatch(/lvauto_30_report_status_readonly\.sql/);
  });
  it("does not tell anyone to run it before a first posting to learn whether rollback is possible", () => {
    expect(sql).not.toMatch(/run it \(it refuses with nothing changed\) BEFORE/i);
  });
  it("agrees with the README, which also forbids running it to test the guard", () => {
    expect(pack("lvauto_README.md")).toMatch(/Do NOT run it to "test" the guard/);
  });
});
