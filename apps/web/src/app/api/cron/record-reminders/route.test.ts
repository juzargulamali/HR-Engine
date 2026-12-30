import { afterEach, describe, expect, it, vi } from "vitest";
import vercel from "../../../../../vercel.json";

vi.mock("server-only", () => ({}));
const rpc = vi.fn();
vi.mock("@/lib/supabase/admin", () => ({ createAdminClient: () => ({ rpc }) }));

import { GET } from "./route";

const call = (secret = "s") => GET(new Request("http://x/api/cron/record-reminders", { headers: { authorization: `Bearer ${secret}` } }));

describe("record reminders route", () => {
  afterEach(() => { vi.unstubAllEnvs(); rpc.mockReset(); });

  it("is not on any schedule", () => {
    expect(vercel.crons.map((c) => c.path)).not.toContain("/api/cron/record-reminders");
  });
  it("does nothing while disabled, which is the default, and refuses a wrong secret", async () => {
    vi.stubEnv("CRON_SECRET", "s");
    vi.stubEnv("HR_REMINDERS_ENABLED", undefined);
    for (const value of [undefined, "", "1", "TRUE"]) {
      if (value !== undefined) vi.stubEnv("HR_REMINDERS_ENABLED", value);
      expect(await (await call()).json()).toEqual({ disabled: true });
    }
    vi.stubEnv("HR_REMINDERS_ENABLED", "true");
    expect((await call("wrong")).status).toBe(401);
    expect(rpc).not.toHaveBeenCalled();
  });
  it("runs once per call when enabled and reports a failure as a failure", async () => {
    vi.stubEnv("CRON_SECRET", "s");
    vi.stubEnv("HR_REMINDERS_ENABLED", "true");
    rpc.mockResolvedValueOnce({ data: { employee_reminders: 1, failed: 0 }, error: null }).mockResolvedValueOnce({ data: { failed: 0 }, error: null });
    expect((await call()).status).toBe(200);
    expect(rpc.mock.calls).toEqual([["hr_run_reminders", {}], ["expense_run_reminders", {}]]);
    // a database without the expense update yet has nothing to send; any other expense failure is a failure
    rpc.mockResolvedValueOnce({ data: { failed: 0 }, error: null }).mockResolvedValueOnce({ data: null, error: { code: "PGRST202" } });
    expect((await call()).status).toBe(200);
    rpc.mockResolvedValueOnce({ data: { failed: 0 }, error: null }).mockResolvedValueOnce({ data: null, error: { code: "XX000" } });
    expect((await call()).status).toBe(500);
    rpc.mockResolvedValueOnce({ data: { failed: 1 }, error: null }).mockResolvedValueOnce({ data: { failed: 0 }, error: null });
    expect((await call()).status).toBe(500);
    rpc.mockResolvedValueOnce({ data: null, error: { code: "XX000", message: "private detail" } });
    const res = await call();
    expect(res.status).toBe(500);
    expect(JSON.stringify(await res.json())).not.toContain("private detail");
  });
});
