import { getVercelOidcToken } from "@vercel/oidc";

// Server-only. The app proves who it is to Microsoft with a short-lived Vercel OIDC token (federated credential on the owner's single-tenant app registration), never with a
// client secret. The token is requested for ONE audience, checked before it is sent, exchanged for a Graph access token with the configured tenant and client, and the Graph
// token is kept in memory until shortly before it expires so a run of file operations makes one exchange, not one per item. Nothing here is logged, stored, returned to a
// browser or put into an error message.
export const FEDERATION_AUDIENCE = "api://AzureADTokenExchange";
const GRAPH_SCOPE = "https://graph.microsoft.com/.default";
const ASSERTION_TYPE = "urn:ietf:params:oauth:client-assertion-type:jwt-bearer";
const EARLY_MS = 120_000;                                                                  // refresh two minutes before expiry
const MIN_LIFETIME_S = 120;

export type TokenProviderOptions = {
  tenantId: string; clientId: string;
  /** Returns the Vercel OIDC token for the given audience. Replaced by a stub in tests. */
  getAssertion?: (audience: string) => Promise<string>;
  fetchImpl?: typeof fetch; now?: () => number;
};

const defaultAssertion = (audience: string) => getVercelOidcToken({ audience });

function audienceOf(jwt: string): string[] | null {
  const part = jwt.split(".")[1];
  if (!part) return null;
  try {
    const aud = (JSON.parse(Buffer.from(part, "base64url").toString("utf8")) as { aud?: string | string[] }).aud;
    return aud === undefined ? null : Array.isArray(aud) ? aud : [aud];
  } catch { return null; }
}

export function createGraphTokenProvider(o: TokenProviderOptions): () => Promise<string> {
  const f = o.fetchImpl ?? fetch; const now = o.now ?? Date.now;
  const assertionFor = o.getAssertion ?? defaultAssertion;
  let cached: { token: string; expiresAt: number } | null = null;
  let inflight: Promise<string> | null = null;
  const exchange = async (): Promise<string> => {
    let assertion: string;
    try { assertion = await assertionFor(FEDERATION_AUDIENCE); } catch { throw new Error("the platform identity token is not available"); }
    const aud = audienceOf(assertion);
    if (!aud || !aud.includes(FEDERATION_AUDIENCE)) throw new Error("the platform identity token has the wrong audience");      // refused before anything is sent
    const res = await f(`https://login.microsoftonline.com/${encodeURIComponent(o.tenantId)}/oauth2/v2.0/token`, {
      method: "POST", headers: { "Content-Type": "application/x-www-form-urlencoded" }, signal: AbortSignal.timeout(15_000),
      body: new URLSearchParams({ client_id: o.clientId, scope: GRAPH_SCOPE, grant_type: "client_credentials", client_assertion_type: ASSERTION_TYPE, client_assertion: assertion }),
    });
    if (!res.ok) throw new Error("could not sign the app in");
    const j = (await res.json().catch(() => ({}))) as { access_token?: string; expires_in?: number };
    if (!j.access_token) throw new Error("could not sign the app in");
    const life = Math.max(MIN_LIFETIME_S, Number(j.expires_in) || 3600);
    cached = { token: j.access_token, expiresAt: now() + life * 1000 };
    return j.access_token;
  };
  return async () => {
    if (cached && cached.expiresAt - EARLY_MS > now()) return cached.token;
    inflight ??= exchange().finally(() => { inflight = null; });                           // concurrent callers share one exchange
    return inflight;
  };
}
