import { spawnSync } from "node:child_process";
import path from "node:path";
import { describe, expect, it } from "vitest";

const SCRIPT = path.resolve(import.meta.dirname, "../../../../../scripts/check-leave-automation-setup.mjs");
const run = (env: Record<string, string>) => spawnSync(process.execPath, [SCRIPT], { env: { PATH: process.env.PATH ?? "", ...env } as unknown as NodeJS.ProcessEnv, encoding: "utf8" });

describe("scripts/check-leave-automation-setup.mjs (read-only)", () => {
  it("reports missing configuration with a non-zero exit and prints no secret", () => {
    const r = run({ CRON_SECRET: "cron-value-123" });
    expect(r.status).toBe(1);
    expect(r.stdout).toContain("MISSING  SUPABASE_SERVICE_ROLE_KEY");
    expect(r.stdout).toContain("present  CRON_SECRET");
    expect(r.stdout + r.stderr).not.toContain("cron-value-123");
  });
  it("passes when everything is present, still never printing a value, and does not claim the scheduler is healthy", () => {
    const r = run({ CRON_SECRET: "cron-value-123", SUPABASE_SERVICE_ROLE_KEY: "service-value-456", NEXT_PUBLIC_SUPABASE_URL: "https://x.supabase.test" });
    expect(r.status).toBe(0);
    expect(r.stdout + r.stderr).not.toMatch(/cron-value|service-value|supabase\.test/);
    expect(r.stdout).toContain("does not show that the scheduler has run");
    expect(r.stdout).toContain('/api/cron/leave-accrual registered in apps/web/vercel.json at "30 2 1 * *"');
  });
});
