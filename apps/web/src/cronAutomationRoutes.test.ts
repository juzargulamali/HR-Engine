import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import { NextRequest } from "next/server";

vi.mock("server-only", () => ({}));
vi.mock("@supabase/ssr", () => ({ createServerClient: () => ({ auth: { getUser: async () => ({ data: { user: null } }) } }) }));
vi.mock("@/lib/supabase/admin", () => ({ createAdminClient: vi.fn(() => ({ from: () => { throw new Error("the route must refuse before reading anything"); }, rpc: () => { throw new Error("the route must refuse before any rpc"); } })) }));

import { proxy } from "./proxy";
import { GET as accrual } from "./app/api/cron/leave-accrual/route";
import { GET as expiry } from "./app/api/cron/comp-day-expiry/route";

/**
 * The two automation routes are reachable by the scheduler (no session) ONLY through the proxy's public list, and each still refuses without the cron secret.
 * Mocks: the Supabase session client (no network) and the admin client (a trap that fails if the route touches the database before refusing).
 */
const REPO = path.resolve(import.meta.dirname, "../../..");
const ROUTES = ["/api/cron/leave-accrual", "/api/cron/comp-day-expiry"] as const;

describe("automation cron routes: proxy and secret (mocked session and admin client)", () => {
  beforeEach(() => {
    vi.stubEnv("NEXT_PUBLIC_SUPABASE_URL", "https://x.supabase.test");
    vi.stubEnv("NEXT_PUBLIC_SUPABASE_ANON_KEY", "anon-test");
    vi.stubEnv("CRON_SECRET", "test-cron-secret");
  });
  afterEach(() => vi.unstubAllEnvs());

  it.each(ROUTES)("the proxy lets a session-less call to %s through (no redirect to /login)", async (route) => {
    const res = await proxy(new NextRequest(`https://app.example${route}?mode=preview`));
    expect(res.status).not.toBe(307);
    expect(res.headers.get("location")).toBeNull();
  });

  it("a session-less call to an unlisted /api path is still redirected (the list was not widened)", async () => {
    const res = await proxy(new NextRequest("https://app.example/api/cron/some-other-job"));
    expect(res.headers.get("location")).toContain("/login");
  });

  it.each([
    ["leave-accrual", accrual],
    ["comp-day-expiry", expiry],
  ] as const)("%s answers 401 with no secret, a wrong secret or a preview request without the secret, before touching any data", async (name, handler) => {
    for (const headers of [{}, { authorization: "Bearer wrong" }] as Array<Record<string, string>>) {
      for (const qs of ["", "?mode=preview", "?mode=preflight"]) {
        const res = await handler(new Request(`https://app.example/api/cron/${name}${qs}`, { headers }));
        expect(res.status).toBe(401);
      }
    }
  });

  it("both routes are registered in apps/web/vercel.json at the activation guide's UTC schedules, employment-changes is unchanged, and registering a schedule does not switch anything on (the database switches stay OFF)", () => {
    const { crons } = JSON.parse(readFileSync(path.join(REPO, "apps/web/vercel.json"), "utf8")) as { crons: { path: string; schedule: string }[] };
    expect(crons).toEqual([
      { path: "/api/cron/employment-changes", schedule: "45 0 * * *" },
      { path: "/api/cron/leave-accrual", schedule: "30 2 1 * *" },
      { path: "/api/cron/comp-day-expiry", schedule: "20 1 * * *" },
    ]);
    for (const r of ROUTES) expect(existsSync(path.join(REPO, `apps/web/src/app${r}/route.ts`))).toBe(true);
    // Fail closed: every registered route refuses a call without the cron secret (the 401 tests above) and asks the owner's database switch before reading anything.
    for (const r of ROUTES) {
      const src = readFileSync(path.join(REPO, `apps/web/src/app${r}/route.ts`), "utf8");
      expect(src.indexOf("isAuthorizedCronRequest(request)")).toBeGreaterThan(-1);
      expect(src.indexOf("isAuthorizedCronRequest(request)")).toBeLessThan(src.indexOf("parseCronMode(request.url)"));
      expect(src.indexOf("parseCronMode(request.url)")).toBeLessThan(src.indexOf("readJobSwitch("));
      expect(src.indexOf("readJobSwitch(")).toBeLessThan(src.indexOf("await loadAndPlan(") === -1 ? src.indexOf("await loadExpiryPlan(") : src.indexOf("await loadAndPlan("));
    }
  });
});
