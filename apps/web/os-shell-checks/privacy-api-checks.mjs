// LOCAL STACK ONLY, fictional data. Proves the employee private-field rule through the data service (PostgREST behind the local gateway)
// with each person's REAL signed-in token, without the app. Output: one JSON line per check plus a summary. Values are never printed:
// only booleans ("marker present"), status codes, error codes and key names. Exit 1 on any failed check.
import { execSync } from "node:child_process";
const GATEWAY = process.env.GATEWAY ?? "http://127.0.0.1:54321";
const KEY = process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY ?? "";
const DB = process.env.LOCAL_DB_NAME ?? "hr_local_stack";
const sql = (q) => execSync(`psql -h 127.0.0.1 -U postgres -d ${DB} -Atc "${q}"`, { env: { ...process.env, PGPASSWORD: process.env.PGPASSWORD ?? "postgres" } }).toString().trim();
const tokens = new Map();
async function tok(p) {
  if (tokens.has(p)) return tokens.get(p);
  const r = await fetch(`${GATEWAY}/auth/v1/token?grant_type=password`, { method: "POST", headers: { "content-type": "application/json", apikey: KEY }, body: JSON.stringify({ email: `${p}@e2e.local`, password: "local-stack-password" }) });
  const j = await r.json(); if (!j.access_token) throw new Error(`sign-in failed for ${p}`);
  tokens.set(p, j.access_token); return j.access_token;
}
async function call(p, method, path, body) {
  const h = { "content-type": "application/json", apikey: KEY }; if (p) h.authorization = `Bearer ${await tok(p)}`;
  const r = await fetch(`${GATEWAY}/rest/v1${path}`, { method, headers: h, body: body === undefined ? undefined : JSON.stringify(body) });
  const t = await r.text(); let b = t; try { b = t ? JSON.parse(t) : null; } catch {}
  return { status: r.status, body: b, text: t };
}
const out = []; let fail = 0;
const rec = (o) => { if (!o.ok) fail++; out.push(o); console.log(JSON.stringify(o)); };

const EVE = sql("select id from employees where first_name='Eve' and last_name like 'Employee%' limit 1") || sql("select e.id from employees e join profiles p on p.user_id=e.user_id where p.email='emp@e2e.local' limit 1");
const secrets = {
  personal_email: sql(`select personal_email from employees where id='${EVE}'`),
  phone: sql(`select phone from employees where id='${EVE}'`),
  date_of_birth: sql(`select date_of_birth from employees where id='${EVE}'`),
};
const hasMarker = (text, v) => !!v && text.includes(v);
const FIELDS = ["personal_email", "phone", "date_of_birth"];
const ALLOWED = ["emp", "hr1"];
const DENIED = ["fin.only", "mgr", "admin", "sysadmin.unlinked", "ceo", "pol.exec", "pol.exec.nogrant", "ceo.global", "cto.sa", "ceo.revoked", "emp.unrelated", "sa.worker", "other.co", "lonely"];

for (const f of FIELDS) {
  rec({ check: "marker fixture present", field: f, ok: !!secrets[f] });
  // Direct column reads: refused for everyone, including the people who may see the value through the checked reader.
  for (const p of [...ALLOWED, ...DENIED, null]) {
    const r = await call(p, "GET", `/employees?select=${f}&id=eq.${EVE}`);
    rec({ check: "direct column read refused", persona: p ?? "anonymous", field: f, status: r.status, code: r.body?.code ?? null, markerInBody: hasMarker(r.text, secrets[f]), ok: r.status === (p ? 403 : 401) && r.body?.code === "42501" && !hasMarker(r.text, secrets[f]) });
  }
  for (const p of [...ALLOWED, ...DENIED]) {
    const r = await call(p, "GET", `/employees?select=*&id=eq.${EVE}`);
    rec({ check: "wildcard read refused", persona: p, field: f, status: r.status, code: r.body?.code ?? null, markerInBody: hasMarker(r.text, secrets[f]), ok: r.status === 403 && r.body?.code === "42501" && !hasMarker(r.text, secrets[f]) });
  }
  // Checked reader.
  for (const p of ALLOWED) {
    const r = await call(p, "POST", "/rpc/employee_private_fields", { p_employee_id: EVE });
    const row = Array.isArray(r.body) ? r.body[0] : null;
    const shape = row ? Object.keys(row).sort().join(",") : null;
    rec({ check: "checked reader returns the value", persona: p, field: f, status: r.status, shape, rows: Array.isArray(r.body) ? r.body.length : null, markerInBody: hasMarker(JSON.stringify(row ?? {}), secrets[f]), ok: r.status === 200 && r.body.length === 1 && shape === "date_of_birth,personal_email,phone" && String(row[f]) === String(secrets[f]) });
  }
  for (const p of DENIED) {
    // control: this very session is signed in and answered by the database (so an empty answer is a denial, not a broken login)
    const ctl = await call(p, "POST", "/rpc/session_account_active", {});
    rec({ check: "session control (signed in and active)", persona: p, field: f, status: ctl.status, body: ctl.body, ok: ctl.status === 200 && ctl.body === true });
    const r = await call(p, "POST", "/rpc/employee_private_fields", { p_employee_id: EVE });
    rec({ check: "checked reader returns nothing", persona: p, field: f, status: r.status, rows: Array.isArray(r.body) ? r.body.length : null, markerInBody: hasMarker(r.text, secrets[f]), ok: r.status === 200 && Array.isArray(r.body) && r.body.length === 0 && !hasMarker(r.text, secrets[f]) });
  }
}
// Positive control: the permitted columns still read for the same people (a broken query or login cannot count as a denial).
for (const p of ["emp", "hr1", "mgr", "ceo", "fin.only"]) {
  const r = await call(p, "GET", `/employees?select=first_name,last_name,country_code&id=eq.${EVE}`);
  const row = Array.isArray(r.body) ? r.body[0] : null;
  rec({ check: "positive control (permitted metadata columns returned, populated)", persona: p, status: r.status, rows: Array.isArray(r.body) ? r.body.length : null, shape: row ? Object.keys(row).sort().join(",") : null,
        ok: r.status === 200 && r.body.length === 1 && Object.keys(row).sort().join(",") === "country_code,first_name,last_name" && row.first_name === "Eve" && !!row.last_name && row.country_code === "AE" });
}
// Internal functions are not callable.
for (const fn of ["_birthdays_today_for", "_birthdays_upcoming_for"]) {
  const r = await call("emp", "POST", `/rpc/${fn}`, { p_user: "00000000-0000-4000-8000-0000000000a5", p_at: new Date().toISOString() });
  rec({ check: "internal function not callable", fn, status: r.status, code: r.body?.code ?? null, ok: r.status === 403 && r.body?.code === "42501" });
}
// Birthday operations: only the documented keys, no caller-chosen arguments.
const TODAY_KEYS = ["country_code", "display_name", "given_name", "kind"];
for (const p of ["emp", "mgr", "hr1", "admin", "ceo", "pol.exec.nogrant", "cto.sa", "ceo.global", "ceo.revoked", "sysadmin.unlinked", "lonely"]) {
  const r = await call(p, "POST", "/rpc/birthdays_today", {});
  const keys = [...new Set((Array.isArray(r.body) ? r.body : []).flatMap((x) => Object.keys(x)))].sort();
  const leak = FIELDS.some((f) => hasMarker(r.text, secrets[f]));
  rec({ check: "birthdays_today response shape", persona: p, status: r.status, rows: Array.isArray(r.body) ? r.body.length : null, keys, privateMarkerInBody: leak, ok: r.status === 200 && Array.isArray(r.body) && keys.every((k) => TODAY_KEYS.includes(k)) && (r.body.length === 0 || keys.join(",") === TODAY_KEYS.join(",")) && r.body.every((x) => (x.kind === "self" ? true : x.given_name === null)) && !leak });
}
{ const r = await call("emp", "POST", "/rpc/birthdays_today", { p_user: "00000000-0000-4000-8000-0000000000a3" });
  rec({ check: "birthdays_today rejects caller-chosen viewer (no such signature)", status: r.status, code: r.body?.code ?? null, ok: r.status === 404 && r.body?.code === "PGRST202" }); }
{ const r = await call(null, "POST", "/rpc/birthdays_today", {}); rec({ check: "birthdays_today refused when signed out", status: r.status, code: r.body?.code ?? null, ok: r.status === 401 && r.body?.code === "42501" }); }
const UP_KEYS = ["country_code", "days_until", "display_name", "employee_id"];
for (const p of ["emp", "hr1", "ceo", "cto.sa", "pol.exec.nogrant", "mgr"]) {
  const r = await call(p, "POST", "/rpc/birthdays_upcoming", {});
  const keys = [...new Set((Array.isArray(r.body) ? r.body : []).flatMap((x) => Object.keys(x)))].sort();
  const days = (Array.isArray(r.body) ? r.body : []).map((x) => x.days_until);
  rec({ check: "birthdays_upcoming response shape", persona: p, status: r.status, rows: Array.isArray(r.body) ? r.body.length : null, keys, ok: r.status === 200 && keys.every((k) => UP_KEYS.includes(k)) && days.every((d) => d >= 1 && d <= 3) && !FIELDS.some((f) => hasMarker(r.text, secrets[f])) });
}
const summary = { pass: out.filter((o) => o.ok).length, fail, total: out.length, db: DB, gateway: GATEWAY };
console.log(JSON.stringify({ summary }));
process.exit(fail ? 1 : 0);
