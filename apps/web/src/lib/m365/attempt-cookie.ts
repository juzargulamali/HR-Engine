import "server-only";
import { cookies } from "next/headers";
import { sha256Hex } from "./hash";

// The proof that THIS signed-in person started THIS upload (uploadAttempt.ts: an HMAC token) travels in an httpOnly, same-site cookie, not in the page and not through the form, so the existing forms
// need no new field and script on the page can never read or replay it. Finalising still checks the token against the person, the record, the library, the folder, the name and the size.
const nameOf = (key: string) => `m365a_${sha256Hex(new TextEncoder().encode(key)).slice(0, 24)}`;
/** The cookie holds the signed token and, after a `~`, the digest the person's browser declared (a HINT only: the token is signed over it, and finalising compares it with the bytes read back). */
export async function rememberAttempt(key: string, token: string | null, sha256?: string): Promise<void> {
  if (!token) return;
  (await cookies()).set(nameOf(key), sha256 && /^[0-9a-f]{64}$/.test(sha256) ? `${token}~${sha256}` : token, { httpOnly: true, sameSite: "strict", secure: process.env.NODE_ENV === "production", path: "/", maxAge: 48 * 60 * 60 });
}
export async function recallAttempt(key: string): Promise<{ token: string | null; sha?: string }> {
  const v = (await cookies()).get(nameOf(key))?.value ?? null; if (!v) return { token: null };
  const i = v.indexOf("~"); if (i < 0) return { token: v };
  const sha = v.slice(i + 1); return { token: v.slice(0, i), ...(/^[0-9a-f]{64}$/.test(sha) ? { sha } : {}) };
}
export async function forgetAttempt(key: string): Promise<void> { try { (await cookies()).delete(nameOf(key)); } catch { /* a response that already started cannot set cookies: the token expires on its own */ } }
