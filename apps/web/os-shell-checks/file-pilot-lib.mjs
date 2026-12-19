// Helpers for the Sales to Projects file pilot proof. LOCAL STACK ONLY: a throwaway database on a local port, fictional people, the local sign-in stand-in, and the in-memory cloud
// stand-in ("test adapter"). Nothing here talks to Microsoft, a hosted database or a real person.
import { execSync } from "node:child_process";
import fs from "node:fs";
export { chromium, newPage, login, BASE, PASSWORD } from "./lib.mjs";
import { BASE, PASSWORD } from "./lib.mjs";

const PORT = process.env.PGPORT ?? "54391", DBN = process.env.LOCAL_DB_NAME ?? "hr_file_pilot";
if (!/^(127\.0\.0\.1|localhost)$/.test(process.env.PGHOST ?? "127.0.0.1")) throw new Error("local only");
export const sql = (q) => execSync(`psql -h 127.0.0.1 -p ${PORT} -U postgres -d ${DBN} -Atq -v ON_ERROR_STOP=1`, { input: q, env: { ...process.env, PGPASSWORD: "x" } }).toString().trim();
const env = Object.fromEntries(fs.readFileSync(process.env.LOCAL_ENV, "utf8").split("\n").filter(Boolean).map((l) => [l.slice(0, l.indexOf("=")), l.slice(l.indexOf("=") + 1)]));
export const SECRET = env.CRON_SECRET, ANON = env.NEXT_PUBLIC_SUPABASE_ANON_KEY, SERVICE = env.SUPABASE_SERVICE_ROLE_KEY, API = env.NEXT_PUBLIC_SUPABASE_URL;
export const uid = (n) => sql(`select id from auth.users where email = '${n}@pilot.local'`);

const tokens = new Map();
async function token(n) {
  if (tokens.has(n)) return tokens.get(n);
  const r = await fetch(`${API}/auth/v1/token?grant_type=password`, { method: "POST", headers: { apikey: ANON, "Content-Type": "application/json" }, body: JSON.stringify({ email: `${n}@pilot.local`, password: PASSWORD }) });
  const j = await r.json(); if (!j.access_token) throw new Error(`sign-in failed for ${n}`);
  tokens.set(n, j.access_token); return j.access_token;
}
/** Call a database function as a person, through the real data API (their own permissions apply). Returns { ok, data, error }. */
export async function rpc(n, fn, args = {}) {
  const r = await fetch(`${API}/rest/v1/rpc/${fn}`, { method: "POST", headers: { apikey: ANON, Authorization: `Bearer ${await token(n)}`, "Content-Type": "application/json" }, body: JSON.stringify(args) });
  const t = await r.text(); let j = null; try { j = t ? JSON.parse(t) : null; } catch { j = t; }
  return r.ok ? { ok: true, data: j, error: null } : { ok: false, data: null, error: (j && j.message) || t };
}
/** Read rows as a person (row-level security applies). */
export async function rows(n, path) {
  const r = await fetch(`${API}/rest/v1/${path}`, { headers: { apikey: ANON, Authorization: `Bearer ${await token(n)}` } });
  return r.ok ? { ok: true, rows: await r.json() } : { ok: false, rows: [], error: await r.text() };
}
/** What a person does in Explorer or the browser, against the in-memory cloud stand-in. */
export async function cloud(body) {
  const r = await fetch(`${BASE}/api/test/m365-cloud`, { method: "POST", headers: { "Content-Type": "application/json", "x-local-test": SECRET }, body: JSON.stringify(body) });
  return { status: r.status, body: await r.json().catch(() => null) };
}
export const pdf = (t) => `%PDF-1.4\n% ${t}\n1 0 obj<<>>endobj\ntrailer<<>>\n%%EOF\n`;
/** Upload bytes to the local Storage stand-in as the trusted server would. */
export async function putObject(bucket, path, text, type = "application/pdf") {
  const r = await fetch(`${API}/storage/v1/object/${bucket}/${path}`, { method: "POST", headers: { apikey: SERVICE, Authorization: `Bearer ${SERVICE}`, "Content-Type": type }, body: text });
  if (!r.ok) throw new Error(`storage upload failed ${r.status}`);
}
