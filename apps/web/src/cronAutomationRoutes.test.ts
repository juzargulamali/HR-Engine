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

  it("neither route is registered in apps/web/vercel.json in this build (the scheduler stays off; activation is an owner step)", () => {
    const { crons } = JSON.parse(readFileSync(path.join(REPO, "apps/web/vercel.json"), "utf8")) as { crons: { path: string }[] };
    for (const r of ROUTES) expect(crons.map((c) => c.path)).not.toContain(r);
    for (const r of ROUTES) expect(existsSync(path.join(REPO, `apps/web/src/app${r}/route.ts`))).toBe(true);
  });
});
