import { describe, expect, it, vi } from "vitest";
import { createGraphTokenProvider, FEDERATION_AUDIENCE } from "./token";

// SIMULATED: no Microsoft or Vercel service is contacted. Real federation is confirmed only in the owner's controlled tenant test.
const jwt = (aud: string) => `h.${Buffer.from(JSON.stringify({ aud })).toString("base64url")}.s`;
const ok = (extra: Record<string, unknown> = {}) => new Response(JSON.stringify({ access_token: "GRAPH-ACCESS", expires_in: 3600, ...extra }), { status: 200 });

describe("Graph token from the Vercel identity token", () => {
  it("asks for exactly the configured audience, sends the identity token as the client assertion and NO client secret", async () => {
    const asked: string[] = []; let body = "";
    const fetchImpl = vi.fn(async (_u: string, init: RequestInit) => { body = String(init.body); return ok(); }) as unknown as typeof fetch;
    const get = createGraphTokenProvider({ tenantId: "t1", clientId: "c1", getAssertion: async (a) => { asked.push(a); return jwt(a); }, fetchImpl });
    expect(await get()).toBe("GRAPH-ACCESS");
    expect(asked).toEqual([FEDERATION_AUDIENCE]); expect(FEDERATION_AUDIENCE).toBe("api://AzureADTokenExchange");
    const p = new URLSearchParams(body);
    expect(p.get("client_assertion_type")).toBe("urn:ietf:params:oauth:client-assertion-type:jwt-bearer");
    expect(p.get("client_assertion")).toBe(jwt(FEDERATION_AUDIENCE)); expect(p.get("client_id")).toBe("c1"); expect(p.has("client_secret")).toBe(false);
    expect(vi.mocked(fetchImpl).mock.calls[0]![0]).toBe("https://login.microsoftonline.com/t1/oauth2/v2.0/token");
  });
  it("refuses an identity token for the wrong audience before anything is sent", async () => {
    const fetchImpl = vi.fn(async () => ok()) as unknown as typeof fetch;
    const get = createGraphTokenProvider({ tenantId: "t", clientId: "c", getAssertion: async () => jwt("https://example.com"), fetchImpl });
    await expect(get()).rejects.toThrow(/wrong audience/);
    expect(fetchImpl).not.toHaveBeenCalled();
  });
  it("fails closed, without leaking the token, when the platform gives no identity token or Microsoft refuses", async () => {
    const none = createGraphTokenProvider({ tenantId: "t", clientId: "c", getAssertion: async () => { throw new Error("VERCEL_OIDC_TOKEN SECRET"); }, fetchImpl: vi.fn() as unknown as typeof fetch });
    const e1 = await none().catch((e) => e as Error); expect((e1 as Error).message).not.toMatch(/SECRET/);
    const refused = createGraphTokenProvider({ tenantId: "t", clientId: "c", getAssertion: async (a) => jwt(a), fetchImpl: (async () => new Response("SECRET-ASSERTION", { status: 401 })) as unknown as typeof fetch });
    const e2 = await refused().catch((e) => e as Error); expect((e2 as Error).message).toBe("could not sign the app in");
  });
  it("reuses the Graph token until shortly before it expires, shares one exchange between concurrent callers, then exchanges again", async () => {
    let t = 0; const fetchImpl = vi.fn(async () => { await Promise.resolve(); return ok({ expires_in: 600 }); }) as unknown as typeof fetch;
    const get = createGraphTokenProvider({ tenantId: "t", clientId: "c", getAssertion: async (a) => jwt(a), fetchImpl, now: () => t });
    await Promise.all([get(), get(), get()]); expect(fetchImpl).toHaveBeenCalledTimes(1);
    t = 300_000; await get(); expect(fetchImpl).toHaveBeenCalledTimes(1);
    t = 600_000 - 60_000; await get(); expect(fetchImpl).toHaveBeenCalledTimes(2);
  });
});
