import { afterEach, describe, expect, it, vi } from "vitest";
import { POST } from "./route";

// The local test control route (upload, download, counters, copyMode, settle and the older file operations) must be unreachable unless the local test adapter is on, the app is NOT hosted, and the caller sends the cron secret.
const call = (op: string, headers: Record<string, string> = {}) => POST(new Request("http://x/api/test/m365-cloud", { method: "POST", headers: { "content-type": "application/json", ...headers }, body: JSON.stringify({ op }) }));
afterEach(() => vi.unstubAllEnvs());

describe("m365-cloud test route guard", () => {
  const ops = ["upload", "download", "counters", "copyMode", "settle", "put", "requests", "failUpload", "failNext"];
  it("answers 404 for every operation when the adapter is off", async () => {
    vi.stubEnv("M365_LOCAL_TEST_ADAPTER", ""); vi.stubEnv("CRON_SECRET", "s"); vi.stubEnv("VERCEL", "");
    for (const op of ops) expect((await call(op, { "x-local-test": "s" })).status, op).toBe(404);
  });
  it("answers 404 on a hosted deployment even with the adapter flag and the secret", async () => {
    vi.stubEnv("M365_LOCAL_TEST_ADAPTER", "1"); vi.stubEnv("CRON_SECRET", "s"); vi.stubEnv("VERCEL", "1");
    for (const op of ops) expect((await call(op, { "x-local-test": "s" })).status, op).toBe(404);
  });
  it("answers 404 without the right secret, or when no secret is configured", async () => {
    vi.stubEnv("M365_LOCAL_TEST_ADAPTER", "1"); vi.stubEnv("CRON_SECRET", "s"); vi.stubEnv("VERCEL", "");
    for (const op of ops) { expect((await call(op)).status, op).toBe(404); expect((await call(op, { "x-local-test": "wrong" })).status, op).toBe(404); }
    vi.stubEnv("CRON_SECRET", "");
    for (const op of ops) expect((await call(op, { "x-local-test": "" })).status, op).toBe(404);
  });
  it("answers the new operations when all three conditions hold (counters read-out, download of an unknown address = 404 from the stand-in)", async () => {
    vi.stubEnv("M365_LOCAL_TEST_ADAPTER", "1"); vi.stubEnv("CRON_SECRET", "s"); vi.stubEnv("VERCEL", "");
    const c = await call("counters", { "x-local-test": "s" }); expect(c.status).toBe(200); const j = await c.json(); expect(j.bytesRelayedThroughServer).toBe(0);
    const d = await POST(new Request("http://x", { method: "POST", headers: { "x-local-test": "s", "content-type": "application/json" }, body: JSON.stringify({ op: "download", address: "https://fake-download.sharepoint.com/dl/none" }) })); expect((await d.json()).status).toBe(404);
  });
});
