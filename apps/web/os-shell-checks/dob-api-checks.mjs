// LOCAL STACK ONLY, fictional data. Proves the HR-only date-of-birth rule (owner decision of 17 December; migrations 20270119000250 and 20270119000260) through the data service
// (PostgREST behind the local gateway) with each person's REAL signed-in token, without the app. Output: one JSON line per check plus a summary. Values are never printed: only booleans,
// status codes, error codes and key names. Exit 1 on any failed check. NOT run by the author: the stack is rebuilt by the integrator.
//
// A trigger-raised 42501 reaches the client as HTTP 403 with PostgREST code "42501" and the trigger's message (PostgREST maps SQLSTATE 42501 to 403 for a signed-in role, 401 for anon).
// Each refusal below therefore requires exactly status 403 + code 42501 + the exact message. A login failure, a 404 or an empty row can never count as a denial: every check first proves
// a populated fixture and a working session.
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
async function call(p, method, path, body, extra = {}) {
  const h = { "content-type": "application/json", apikey: KEY, ...extra }; if (p) h.authorization = `Bearer ${await tok(p)}`;
  const r = await fetch(`${GATEWAY}/rest/v1${path}`, { method, headers: h, body: body === undefined ? undefined : JSON.stringify(body) });
  const t = await r.text(); let b = t; try { b = t ? JSON.parse(t) : null; } catch {}
  return { status: r.status, body: b, text: t };
}
const out = []; let fail = 0;
const rec = (o) => { if (!o.ok) fail++; out.push(o); console.log(JSON.stringify(o)); };
const MIN = { Prefer: "return=minimal" };
const SELF_MSG = "Only active HR can change a date of birth";
const REMOVAL_MSG = "A stored date of birth is removed only through the explicit removal action";

const EVE = "00000000-0000-4000-8000-0000000000e5";
const reader = async (p) => { const r = await call(p, "POST", "/rpc/employee_private_fields", { p_employee_id: EVE }); const row = Array.isArray(r.body) && r.body.length === 1 ? r.body[0] : null; return { status: r.status, row }; };
const same = (a, b) => String(a ?? "") === String(b ?? "");
const fn = (p, expected, next) => call(p, "POST", "/rpc/employee_set_date_of_birth", { p_employee_id: EVE, p_expected: expected, p_new: next });

// ----- fixtures: populated, and the originals read through the checked reader (as Eve herself); compared by equality only, never printed ------------------------------------------
const eveRow = sql(`select count(*) from employees where id='${EVE}' and first_name='Eve'`);
rec({ check: "fixture: employee Eve exists", ok: eveRow === "1" });
const orig = await reader("emp");
rec({ check: "fixture: Eve reads her own private fields (populated phone and date of birth)", status: orig.status, ok: orig.status === 200 && !!orig.row && !!orig.row.phone && !!orig.row.date_of_birth });
if (!orig.row || !orig.row.phone || !orig.row.date_of_birth) { console.log(JSON.stringify({ summary: { fail: fail + 1, note: "fixtures missing; nothing else was run" } })); process.exit(1); }
const ORIG = { phone: orig.row.phone, date_of_birth: orig.row.date_of_birth, personal_email: orig.row.personal_email };
const NEWDATE = same(ORIG.date_of_birth, "1999-09-09") ? "1998-08-08" : "1999-09-09";
const OTHERDATE = same(ORIG.date_of_birth, "1970-01-01") ? "1971-01-01" : "1970-01-01";
const TESTPHONE = same(ORIG.phone, "+000 000 1212") ? "+000 000 1313" : "+000 000 1212";
const unchanged = async (check, p = "emp") => { const r = await reader(p); rec({ check, persona: p, status: r.status, ok: r.status === 200 && !!r.row && same(r.row.phone, ORIG.phone) && same(r.row.date_of_birth, ORIG.date_of_birth) && same(r.row.personal_email, ORIG.personal_email) }); };
const refused = (r, msg) => r.status === 403 && r.body?.code === "42501" && String(r.body?.message ?? "").includes(msg);

async function restoreAll() {
  // best effort, only when something differs (the checks below restore their own changes; this is the safety net)
  const r = await reader("hr1");
  if (r.row && !same(r.row.date_of_birth, ORIG.date_of_birth)) await fn("hr1", r.row.date_of_birth ?? null, ORIG.date_of_birth);
  const e = await reader("emp");
  if (e.row && !same(e.row.phone, ORIG.phone)) await call("emp", "PATCH", `/employees?id=eq.${EVE}`, { phone: ORIG.phone }, MIN);
}

try {
  // ----- (a) SELF: sees, edits own phone, cannot change the date --------------------------------------------------------------------------------------------------------------------
  { const c = await call("emp", "POST", "/rpc/session_account_active", {}); rec({ check: "session control (signed in and active)", persona: "emp", status: c.status, ok: c.status === 200 && c.body === true }); }
  { const r = await call("emp", "PATCH", `/employees?id=eq.${EVE}`, { date_of_birth: NEWDATE }, MIN);
    rec({ check: "SELF direct PATCH of date_of_birth is refused (403, 42501, exact message)", persona: "emp", status: r.status, code: r.body?.code ?? null, ok: refused(r, SELF_MSG) }); }
  await unchanged("after the self date PATCH: phone, e-mail and date unchanged (committed read-back)");
  { const r = await call("emp", "PATCH", `/employees?id=eq.${EVE}`, { phone: TESTPHONE, date_of_birth: NEWDATE }, MIN);
    rec({ check: "SELF combined PATCH (phone + date) is refused whole (403, 42501, exact message)", persona: "emp", status: r.status, code: r.body?.code ?? null, ok: refused(r, SELF_MSG) }); }
  await unchanged("after the combined PATCH: NO partial contact change (phone, e-mail and date unchanged)");
  { const r = await call("emp", "PATCH", `/employees?id=eq.${EVE}`, { date_of_birth: null }, MIN);
    rec({ check: "SELF direct removal PATCH (date_of_birth null) is refused (403, 42501, exact message)", persona: "emp", status: r.status, code: r.body?.code ?? null, ok: refused(r, SELF_MSG) }); }
  await unchanged("after the self removal PATCH: unchanged");
  { const r = await call("emp", "PATCH", `/employees?id=eq.${EVE}`, { phone: TESTPHONE }, MIN);
    rec({ check: "control: SELF PATCH of only the phone is ALLOWED (204)", persona: "emp", status: r.status, ok: r.status === 204 });
    const seen = await reader("emp");
    rec({ check: "control: the new phone is read back and the date is untouched", persona: "emp", status: seen.status, ok: seen.status === 200 && !!seen.row && same(seen.row.phone, TESTPHONE) && same(seen.row.date_of_birth, ORIG.date_of_birth) });
    const back = await call("emp", "PATCH", `/employees?id=eq.${EVE}`, { phone: ORIG.phone }, MIN);
    rec({ check: "control: the phone is restored (204)", persona: "emp", status: back.status, ok: back.status === 204 });
    await unchanged("after the restore: everything equals the original"); }
  { const r = await fn("emp", ORIG.date_of_birth, NEWDATE);
    rec({ check: "SELF employee_set_date_of_birth answers 'denied'", persona: "emp", status: r.status, body: r.body, ok: r.status === 200 && r.body === "denied" });
    await unchanged("after the self function call: unchanged"); }

  // ----- (b) authorised HR ----------------------------------------------------------------------------------------------------------------------------------------------------------
  { const c = await call("hr1", "POST", "/rpc/session_account_active", {}); rec({ check: "session control (signed in and active)", persona: "hr1", status: c.status, ok: c.status === 200 && c.body === true }); }
  { const r = await reader("hr1"); rec({ check: "HR reads the stored date through the checked reader (populated)", persona: "hr1", status: r.status, ok: r.status === 200 && !!r.row && same(r.row.date_of_birth, ORIG.date_of_birth) }); }
  { const r = await fn("hr1", ORIG.date_of_birth, NEWDATE);
    rec({ check: "HR employee_set_date_of_birth(expected = current, new valid date) answers 'updated'", persona: "hr1", status: r.status, body: r.body, ok: r.status === 200 && r.body === "updated" });
    const seen = await reader("hr1");
    rec({ check: "the checked reader (as HR) shows the new date", persona: "hr1", status: seen.status, ok: seen.status === 200 && !!seen.row && same(seen.row.date_of_birth, NEWDATE) });
    const rep = await fn("hr1", ORIG.date_of_birth, "1971-03-03");
    rec({ check: "an outdated expected gives 'conflict' and keeps the newer value", persona: "hr1", status: rep.status, body: rep.body, ok: rep.status === 200 && rep.body === "conflict" });
    const rep2 = await fn("hr1", NEWDATE, NEWDATE);
    rec({ check: "the same value again gives 'unchanged'", persona: "hr1", status: rep2.status, body: rep2.body, ok: rep2.status === 200 && rep2.body === "unchanged" });
    const kept = await reader("hr1");
    rec({ check: "the newer value was kept after the conflict", persona: "hr1", status: kept.status, ok: !!kept.row && same(kept.row.date_of_birth, NEWDATE) });
    const back = await fn("hr1", NEWDATE, ORIG.date_of_birth);
    rec({ check: "restore through the same function answers 'updated'", persona: "hr1", status: back.status, body: back.body, ok: back.status === 200 && back.body === "updated" });
    await unchanged("after the restore: everything equals the original", "hr1"); }
  { const r = await call("hr1", "PATCH", `/employees?id=eq.${EVE}`, { date_of_birth: null }, MIN);
    rec({ check: "HR direct PATCH removing the date is refused (403, 42501, removal only through the function)", persona: "hr1", status: r.status, code: r.body?.code ?? null, ok: refused(r, REMOVAL_MSG) });
    await unchanged("after the refused HR removal: unchanged", "hr1"); }
  { const r = await call("hr1", "PATCH", `/employees?id=eq.${EVE}`, { job_title: "Dob Check Title", date_of_birth: null }, MIN);
    rec({ check: "the older web build's save (job title + blank date) is refused whole (403, 42501)", persona: "hr1", status: r.status, code: r.body?.code ?? null, ok: refused(r, REMOVAL_MSG) });
    const t = sql(`select count(*) from employees where id='${EVE}' and job_title='Dob Check Title'`);
    rec({ check: "the job title was NOT written either", persona: "hr1", ok: t === "0" });
    await unchanged("after the refused old-form save: the date is unchanged", "hr1"); }
  { const r = await fn("hr1", ORIG.date_of_birth, null);
    rec({ check: "HR removal through the function answers 'updated'", persona: "hr1", status: r.status, body: r.body, ok: r.status === 200 && r.body === "updated" });
    const seen = await reader("hr1");
    rec({ check: "the stored date is now empty", persona: "hr1", status: seen.status, ok: seen.status === 200 && !!seen.row && seen.row.date_of_birth === null });
    const back = await fn("hr1", null, ORIG.date_of_birth);
    rec({ check: "the date is restored through the function ('updated')", persona: "hr1", status: back.status, body: back.body, ok: back.status === 200 && back.body === "updated" });
    await unchanged("after the restore: everything equals the original", "hr1"); }
  { const r = await fn("hr1", OTHERDATE, NEWDATE);
    rec({ check: "HR with an outdated expected on the restored record: 'conflict'", persona: "hr1", status: r.status, body: r.body, ok: r.status === 200 && r.body === "conflict" });
    await unchanged("after the conflict: unchanged", "hr1"); }

  // ----- the same function as everyone else: 'denied', read-back unchanged -----------------------------------------------------------------------------------------------------------
  for (const p of ["mgr", "ceo", "fin.only", "admin"]) {
    const c = await call(p, "POST", "/rpc/session_account_active", {});
    rec({ check: "session control (signed in and active)", persona: p, status: c.status, ok: c.status === 200 && c.body === true });
    const r = await fn(p, ORIG.date_of_birth, NEWDATE);
    rec({ check: "employee_set_date_of_birth answers 'denied'", persona: p, status: r.status, body: r.body, ok: r.status === 200 && r.body === "denied" });
    const r2 = await fn(p, ORIG.date_of_birth, null);
    rec({ check: "employee_set_date_of_birth removal answers 'denied'", persona: p, status: r2.status, body: r2.body, ok: r2.status === 200 && r2.body === "denied" });
    await unchanged("read-back (as HR) unchanged", "hr1");
  }
  { const r = await fn(null, ORIG.date_of_birth, NEWDATE);
    rec({ check: "anonymous cannot call employee_set_date_of_birth", persona: "anonymous", status: r.status, code: r.body?.code ?? null, ok: r.status === 401 && r.body?.code === "42501" }); }
} finally {
  await restoreAll();
  await unchanged("final state: everything equals the original (nothing was left changed)", "hr1");
}
const summary = { pass: out.filter((o) => o.ok).length, fail, total: out.length, db: DB, gateway: GATEWAY };
console.log(JSON.stringify({ summary }));
process.exit(fail ? 1 : 0);
