import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { RlsTestDatabase } from "../src/harness";
import { RECORD_PAID_BEFORE } from "../src/payrollFixtures";

// HR Batch 1 policy closeout (row 97, migration 20270126000900), items 1 and 4. Fictional data only, against a real Postgres.
//   1. An approved, UNSENT run with a known or uncertain leave pay difference is sent as approved only by an EXCEPTION: Finance requests it
//      with a reason, either founder (a CEO or CTO grant not tied to one company) approves it once. The payroll approval is not that authority.
//   4. The FULL reconciliation file is taken by active Finance of the run's company and the founders only.
const CO = randomUUID();
const OTHER = randomUUID();
const PLCO = randomUUID();
const U = {
  hr: randomUUID(), fin: randomUUID(), finB: randomUUID(), coCeo: randomUUID(), gCeo: randomUUID(), gCto: randomUUID(), emp: randomUUID(), emp2: randomUUID(), mgr: randomUUID(),
  hrFin: randomUUID(), hrCeo: randomUUID(), finCeo: randomUUID(), plCeo: randomUUID(), sys: randomUUID(), oHr: randomUUID(), oFin: randomUUID(), offFin: randomUUID(), coCto: randomUUID(),
  aeCeo: randomUUID(), aeCto: randomUUID(), aeCeoHr: randomUUID(), gCtoHr: randomUUID(),
};
const E = Object.fromEntries(Object.keys(U).map((k) => [k, randomUUID()])) as Record<keyof typeof U, string>;
type Row = Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any

const db = new RlsTestDatabase();
const admin = async <T = Row>(sql: string) => (await db.seed(sql)).rows as T[];
const as = (user: string, sql: string, params: unknown[] = []) => db.asUserCommit(user, (q) => q(sql, params));
const attempt = async (user: string, sql: string, params: unknown[] = []) => {
  try { const r = await as(user, sql, params); return { ok: true as const, rowCount: r.rowCount ?? 0, rows: r.rows as Row[] }; }
  catch (e) { return { ok: false as const, code: (e as { code?: string }).code, hint: (e as { hint?: string }).hint, message: String((e as Error).message) }; }
};
let period = 0;
const nextPeriod = () => { period += 1; return { m: ((period - 1) % 12) + 1, y: 2040 + Math.floor((period - 1) / 12) }; };
const newRun = async (user: string, p = nextPeriod(), company = CO) => {
  const id = randomUUID();
  await as(user, `insert into payroll_export_runs (id, company_id, period_month, period_year, generated_by) values ($1, $2, $3, $4, $5)`, [id, company, p.m, p.y, user]);
  return id;
};
const generate = (user: string, run: string) => attempt(user, `select count(*)::int as n from generate_payroll_export_lines($1)`, [run]);
const submit = (user: string, run: string) => attempt(user, `select submit_payroll_run($1) as r`, [run]);
const state = async (user: string, run: string) => (await as(user, `select payroll_run_state($1) as s`, [run])).rows[0]!.s as Row;
const prepare = (user: string, run: string, stage: string, decision: string, reason: string | null, version: string | null) =>
  attempt(user, `select payroll_decide_prepare($1, $2, $3, $4, $5) as r`, [run, stage, decision, reason, version]);
const go = async (user: string, run: string, stage: "finance" | "executive", decision: "approved" | "rejected" = "approved", reason: string | null = null) => {
  let version: string | null = null;
  try { version = (await state(user, run)).version; } catch { /* not theirs to read */ }
  const p = await prepare(user, run, stage, decision, reason, version);
  if (!p.ok) return p;
  const r = p.rows[0]!.r as Row;
  if (r.replayed) return { ok: true as const, replayed: true, rows: p.rows, rowCount: 1 };
  const d = await attempt(user, `select decide_leave_approval($1, $2::approval_decision, $3)`, [r.approval_id, decision, reason]);
  return d.ok ? { ...d, replayed: false } : d;
};
const runRow = async (id: string) => (await admin(`select r.status::text as status, r.sent_at is not null as sent, r.authorized_by, r.authorized_at, r.checked_version,
    (select md5(coalesce(string_agg(l.id::text || l.employee_id::text || l.component_code || l.amount::text || l.currency, ';' order by l.id), '')) from payroll_export_lines l where l.run_id = r.id) as figures
    from payroll_export_runs r where id = '${id}'`))[0]!;
const submitted = async (by = U.hr) => {
  const id = await newRun(by);
  expect(await generate(by, id)).toMatchObject({ ok: true });
  expect(await submit(by, id)).toMatchObject({ ok: true, rows: [{ r: "submitted" }] });
  return id;
};
/** HR prepares, one Finance check, the company CEO approves: the ordinary run, approved and not sent. */
const approvedRun = async () => {
  const id = await submitted();
  expect(await go(U.fin, id, "finance")).toMatchObject({ ok: true });
  expect(await go(U.coCeo, id, "executive")).toMatchObject({ ok: true });
  return id;
};
const monthOf = async (runId: string) => { const p = (await admin<{ y: number; m: number }>(`select period_year as y, period_month as m from payroll_export_runs where id = '${runId}'`))[0]!; return `${p.y}-${String(p.m).padStart(2, "0")}`; };
const leaveFor = async (employee: string, runId: string) => (await admin<{ id: string }>(`
  insert into leave_requests (employee_id, leave_type_code, start_date, end_date, total_days, reason, status, submitted_at)
    select '${employee}', 'sick', make_date(r.period_year, r.period_month, 10), make_date(r.period_year, r.period_month, 10), 1, 'Fictional', 'submitted', now() from payroll_export_runs r where r.id = '${runId}' returning id`))[0]!.id;
const keyOf = async (leaveId: string) => (await admin<{ k: string }>(`select o.basis ->> 'key' as k from leave_request_reviews_outstanding('${leaveId}') o where o.kind = 'closed_period'`))[0]!.k;
const agree = async (leaveId: string, rec: Row, by = U.fin) =>
  attempt(by, `select leave_decide_request_review($1, 'closed_period', 'agreed', null, $2, $3::jsonb) as r`, [leaveId, await keyOf(leaveId), JSON.stringify(rec)]);
const findingsOf = (leaveId: string) => admin(`select id, finding, status, released_at is not null as released, released_by, release_reason, jsonb_array_length(history) as events, hr_decided_by from leave_pay_findings where leave_request_id = '${leaveId}' order by recorded_at, id`);
/** An approved unsent run that Finance knows differs for one leave (a known difference). */
const heldRun = async (who = E.emp, by = U.fin) => {
  const id = await approvedRun();
  const month = await monthOf(id);
  const leave = await leaveFor(who, id);
  const agreed = await agree(leave, { [month]: { finding: "difference", reason: "Fictional: one unpaid day is not in the approved figures" } }, by);
  expect(agreed, JSON.stringify(agreed)).toMatchObject({ ok: true });
  const fid = (await findingsOf(leave))[0]!.id as string;
  return { id, month, leave, fid };
};
const request = (user: string, run: string, reason: string | null = "Fictional: send the approved amounts, the day is reconciled after payment") =>
  attempt(user, `select payroll_release_exception_request($1, $2) as r`, [run, reason]);
const decide = (user: string, id: string, decision: string, note: string | null, key: string) =>
  attempt(user, `select payroll_release_exception_decide($1, $2, $3, $4) as r`, [id, decision, note, key]);
const view = async (user: string, run: string) => (await as(user, `select payroll_release_exception_view($1) as v`, [run])).rows[0]!.v as Row;
const exceptionsOf = (run: string) => admin(`select id, status, requested_by, decided_by, basis_key from payroll_release_exceptions where run_id = '${run}' order by requested_at, id`);
const exportFile = (user: string, run: string) => attempt(user, `select payroll_reconciliation_export($1) as f`, [run]);
const markSent = (user: string, run: string) => attempt(user, `update payroll_export_runs set sent_at = now() where id = $1`, [run]);
const exportCount = async (run: string) => Number((await admin<{ n: string }>(`select count(*)::int as n from payroll_run_exports where run_id = '${run}'`))[0]!.n);

beforeAll(async () => {
  await db.setup();
  const people = Object.keys(U) as (keyof typeof U)[];
  const company = (k: keyof typeof U) => (k === "oHr" || k === "oFin" ? OTHER : k === "plCeo" ? PLCO : CO);
  await db.seed(`
    insert into auth.users (id, email) values ${people.map((k) => `('${U[k]}', '${k}@closeout.example.test')`).join(",")};
    update profiles set is_active = true, account_status = 'active' where id in (${people.map((k) => `'${U[k]}'`).join(",")});
    ${people.map((k) => `update profiles set full_name = 'Fictional ${k}' where id = '${U[k]}';`).join("\n")}
    insert into countries (code, name, default_currency) values ('AE', 'United Arab Emirates', 'AED'), ('PL', 'Poland', 'PLN') on conflict do nothing;
    insert into companies (id, legal_name, country_code, default_currency) values ('${CO}', 'Fictional Closeout LLC', 'AE', 'AED'), ('${OTHER}', 'Fictional Other Closeout LLC', 'AE', 'AED'),
      ('${PLCO}', 'Fictional Closeout Sp. z o.o.', 'PL', 'PLN');
    insert into employees (id, user_id, employee_number, company_id, country_code, first_name, last_name, hire_date) values
      ${people.filter((k) => k !== "sys").map((k, i) => `('${E[k]}', '${U[k]}', 'CL-${i}', '${company(k)}', '${k === "plCeo" ? "PL" : "AE"}', 'Fictional', '${k}', '2024-01-01')`).join(",")};
    insert into user_roles (user_id, role, company_id, country_code, granted_at) values
      ('${U.hr}', 'hr_admin', '${CO}', null, now() - interval '90 days'), ('${U.fin}', 'finance', '${CO}', null, now() - interval '90 days'),
      ('${U.finB}', 'finance', '${CO}', null, now() - interval '80 days'),
      ('${U.coCeo}', 'ceo', '${CO}', null, now() - interval '90 days'), ('${U.coCto}', 'cto', '${CO}', null, now() - interval '70 days'),
      ('${U.gCeo}', 'ceo', null, null, now() - interval '90 days'), ('${U.gCto}', 'cto', null, null, now() - interval '60 days'),
      ('${U.mgr}', 'line_manager', '${CO}', null, now() - interval '90 days'), ('${U.sys}', 'sys_admin', null, null, now() - interval '90 days'),
      ('${U.hrFin}', 'hr_admin', '${CO}', null, now() - interval '30 days'), ('${U.hrFin}', 'finance', '${CO}', null, now() - interval '30 days'),
      ('${U.hrCeo}', 'hr_admin', '${CO}', null, now() - interval '30 days'), ('${U.hrCeo}', 'ceo', null, null, now() - interval '30 days'),
      ('${U.finCeo}', 'finance', '${CO}', null, now() - interval '30 days'), ('${U.finCeo}', 'cto', null, null, now() - interval '30 days'),
      ('${U.plCeo}', 'ceo', null, 'PL', now() - interval '30 days'),
      ('${U.aeCeo}', 'ceo', null, 'AE', now() - interval '30 days'), ('${U.aeCto}', 'cto', null, 'AE', now() - interval '30 days'),
      ('${U.aeCeoHr}', 'ceo', null, 'AE', now() - interval '30 days'), ('${U.aeCeoHr}', 'hr_admin', '${CO}', null, now() - interval '30 days'),
      ('${U.gCtoHr}', 'cto', null, null, now() - interval '20 days'), ('${U.gCtoHr}', 'hr_admin', '${CO}', null, now() - interval '20 days'),
      ('${U.oHr}', 'hr_admin', '${OTHER}', null, now() - interval '90 days'), ('${U.oFin}', 'finance', '${OTHER}', null, now() - interval '95 days'),
      ('${U.offFin}', 'finance', '${CO}', null, now() - interval '95 days');
    update user_roles set revoked_at = now() where user_id = '${U.offFin}';          -- an inactive Finance grant
    update user_roles set revoked_at = now() where user_id = '${U.hrFin}';            -- brought in by the cases that need them
    update employees set manager_id = '${E.mgr}' where id in ('${E.emp}', '${E.emp2}');
    insert into policy_versions (id, country_code, policy_type, version_no, effective_from, status, payload, created_by, approved_by, approved_at)
      values ('${randomUUID()}', 'AE', 'leave_rules', 401, '2026-01-01', 'active', '{"deduction_mode":"calendarDays","extend_for_holidays":false}'::jsonb, '${U.hr}', '${U.coCeo}', now());
    insert into policy_leave_types (policy_version_id, leave_type_code, name, accrual_method) select id, 'sick', 'Sick Leave', 'none' from policy_versions where policy_type = 'leave_rules' and version_no = 401;
    insert into compensation_details (employee_id, effective_from, base_salary, allowances, currency, is_current, created_by)
      select e.id, '2024-01-01', 3000 + 100 * row_number() over (order by e.employee_number), '{}', 'AED', true, case when e.id = '${E.hr}' then '${U.sys}'::uuid else '${U.hr}'::uuid end
        from employees e where e.company_id in ('${CO}', '${OTHER}');
  `);
  await db.seed(RECORD_PAID_BEFORE);
}, 180_000);
afterAll(async () => { await db.teardown(); });

const setRole = (user: string, role: string, on: boolean, company: string | null = CO) => admin(`update user_roles set revoked_at = ${on ? "null" : "now()"} where user_id = '${user}' and role = '${role}' and company_id ${company === null ? "is null" : `= '${company}'`}`);

describe("1. an approved, unsent run with a known or uncertain pay difference is sent as approved only by an exception", () => {
  it("Finance alone cannot release it, by the resolver or by a direct write; the payroll approval does not authorise it; nothing changes", async () => {
    const { id, leave, fid } = await heldRun();
    const before = await runRow(id);
    expect((await state(U.fin, id)).leave_pay_holds).toBe(1);
    expect(await attempt(U.fin, `select leave_pay_finding_resolve($1, $2::jsonb)`, [fid, JSON.stringify({ finding: "release_as_approved", reason: "Fictional: pay as approved" })]))
      .toMatchObject({ ok: false, code: "42501", hint: "release_needs_exception" });
    // a direct write by a signed-in person: not a privilege of theirs (nothing changes), and the trigger refuses it even for the table owner's role
    for (const who of [U.fin, U.gCeo]) {
      const direct = await attempt(who, `update leave_pay_findings set released_at = now(), released_by = $2, release_reason = 'Fictional' where id = $1`, [fid, who]);
      expect(direct.ok ? direct.rowCount : -1, who).toBe(0);
    }
    const viaOwner = await db.asUserCommit(U.fin, async (q) => { await q("reset role"); return q(`update leave_pay_findings set released_at = now(), released_by = $2, release_reason = 'Fictional' where id = $1`, [fid, U.fin]); }).then(() => null, (e: Error & { hint?: string }) => e);
    expect(viaOwner?.hint).toBe("release_needs_exception");
    const unrelease = await db.asUserCommit(U.fin, async (q) => { await q("reset role"); return q(`update leave_pay_findings set released_at = null where id = $1`, [fid]); }).then(() => null, (e: Error) => e);
    expect(unrelease).toBeNull();           // not released yet: nothing to undo
    expect(await findingsOf(leave)).toMatchObject([{ status: "open", released: false, events: expect.any(Number) }]);
    expect((await state(U.fin, id)).leave_pay_holds).toBe(1);
    expect(await exportFile(U.fin, id)).toMatchObject({ ok: false, hint: "leave_pay_difference" });
    expect(await markSent(U.fin, id)).toMatchObject({ ok: false, hint: "leave_pay_difference" });
    expect(await runRow(id)).toEqual(before);
    expect(await exportCount(id)).toBe(0);
  });

  it("who may ask: Finance of the company only, never HR, an executive, an employee, another company, or an inactive grant; the reason is required", async () => {
    const { id } = await heldRun();
    for (const [who, code] of [[U.hr, "42501"], [U.coCeo, "42501"], [U.gCeo, "42501"], [U.emp, "42501"], [U.oFin, "42501"], [U.offFin, "42501"], [U.mgr, "42501"]] as const)
      expect(await request(who, id), who).toMatchObject({ ok: false, code });
    expect(await request(U.fin, id, "  ")).toMatchObject({ ok: false, code: "22023" });
    expect(await request(U.fin, id, null)).toMatchObject({ ok: false, code: "22023" });
    expect(await exceptionsOf(id)).toEqual([]);
    const ok = await request(U.fin, id);
    expect(ok).toMatchObject({ ok: true, rows: [{ r: { status: "requested", replayed: false } }] });
    expect(await request(U.fin, id)).toMatchObject({ ok: true, rows: [{ r: { replayed: true, exception_id: ok.ok ? ok.rows[0]!.r.exception_id : null } }] });   // a repeat is the same request
    expect(await exceptionsOf(id)).toHaveLength(1);
    // the employee never starts an escalation and cannot read it
    expect((await attempt(U.emp, `select payroll_release_exception_view($1)`, [id])).ok).toBe(false);
  });

  it("one founder approves once: the finding is released and stays open, the file and Mark as sent open, the figures never change; a second decision is stale", async () => {
    const { id, leave, fid, month } = await heldRun();
    const before = await runRow(id);
    const req = await request(U.fin, id);
    const x = req.ok ? (req.rows[0]!.r as Row) : ({} as Row);
    const v = await view(U.gCeo, id);
    expect(v).toMatchObject({ can_decide: true, can_request: false, next_actor: "executive", exception: { status: "requested", basis_key: x.basis_key }, findings: [{ employee_name: expect.any(String), kind: "difference", period: month }] });
    expect(v.approved.line_count).toBeGreaterThan(0);
    // not a founder: the company's own CEO or CTO, HR, the requester
    for (const who of [U.coCeo, U.coCto, U.hr, U.emp, U.oFin]) expect(await decide(who, x.exception_id, "approved", null, x.basis_key), who).toMatchObject({ ok: false, code: "42501" });
    expect(await decide(U.fin, x.exception_id, "approved", null, x.basis_key)).toMatchObject({ ok: false });
    expect((await findingsOf(leave))[0]).toMatchObject({ released: false });
    // a basis other than the one shown is refused
    expect(await decide(U.gCeo, x.exception_id, "approved", null, "0".repeat(32))).toMatchObject({ ok: false, code: "P0001", hint: "exception_basis_changed" });
    const eventsBefore = (await findingsOf(leave))[0]!.events;
    expect(await decide(U.gCeo, x.exception_id, "approved", null, x.basis_key)).toMatchObject({ ok: true, rows: [{ r: { status: "approved", replayed: false } }] });
    expect(await findingsOf(leave)).toMatchObject([{ status: "open", released: true, released_by: U.gCeo, release_reason: expect.stringMatching(/^Fictional: send the approved/), events: eventsBefore + 1 }]);
    expect((await state(U.fin, id)).leave_pay_holds).toBe(0);
    expect(await decide(U.gCeo, x.exception_id, "approved", null, x.basis_key)).toMatchObject({ ok: true, rows: [{ r: { replayed: true } }] });             // a retry is the same decision
    expect(await decide(U.gCto, x.exception_id, "approved", null, x.basis_key)).toMatchObject({ ok: false, code: "P0001", hint: "exception_already_decided" });     // the other founder, stale
    expect(await decide(U.gCto, x.exception_id, "declined", "Fictional: too late", x.basis_key)).toMatchObject({ ok: false, hint: "exception_already_decided" });
    expect((await findingsOf(leave))[0]!.events).toBe(eventsBefore + 1);                          // no duplicate effect
    expect(await exceptionsOf(id)).toMatchObject([{ status: "approved", decided_by: U.gCeo }]);
    const file = await exportFile(U.fin, id);
    expect(file).toMatchObject({ ok: true });
    expect(await markSent(U.fin, id)).toMatchObject({ ok: true, rowCount: 1 });
    expect(await runRow(id)).toMatchObject({ ...before, sent: true });                              // the approved figures and the approval are untouched
    expect(await findingsOf(leave)).toMatchObject([{ status: "open", released: true }]);          // released findings stay open for reconciliation
    // after sending, an exception can no longer be asked for
    expect(await request(U.fin, id, "Fictional: late")).toMatchObject({ ok: false, hint: "release_exception_run_state" });
  });

  it("a decline needs a reason, keeps the hold, and Finance may ask again with a new reason; the first request stays on record", async () => {
    const { id, leave } = await heldRun();
    const a = await request(U.fin, id);
    const x = a.ok ? (a.rows[0]!.r as Row) : ({} as Row);
    expect(await decide(U.gCto, x.exception_id, "declined", "", x.basis_key)).toMatchObject({ ok: false, code: "22023" });
    expect(await decide(U.gCto, x.exception_id, "declined", "Fictional: settle with HR first", x.basis_key)).toMatchObject({ ok: true, rows: [{ r: { status: "declined" } }] });
    expect((await findingsOf(leave))[0]).toMatchObject({ released: false });
    expect((await state(U.fin, id)).leave_pay_holds).toBe(1);
    expect(await exportFile(U.fin, id)).toMatchObject({ ok: false, hint: "leave_pay_difference" });
    expect(await view(U.fin, id)).toMatchObject({ can_request: true, next_actor: "hr_finance", exception: { status: "declined", decision_note: "Fictional: settle with HR first" } });
    const b = await request(U.fin, id, "Fictional: a new reason after speaking to HR");
    expect(b).toMatchObject({ ok: true, rows: [{ r: { replayed: false } }] });
    expect(await exceptionsOf(id)).toMatchObject([{ status: "declined" }, { status: "requested" }]);
    expect(await decide(U.gCeo, b.ok ? b.rows[0]!.r.exception_id : "", "approved", null, b.ok ? b.rows[0]!.r.basis_key : "")).toMatchObject({ ok: true });
    expect(await exportFile(U.fin, id)).toMatchObject({ ok: true });
  });

  it("a changed case is refused with nothing saved: a new finding after the request, and a new reason that replaces an open request", async () => {
    const { id, leave, month } = await heldRun();
    const a = await request(U.fin, id);
    const x = a.ok ? (a.rows[0]!.r as Row) : ({} as Row);
    const leave2 = await leaveFor(E.emp2, id);
    expect(await agree(leave2, { [month]: { finding: "unresolved", reason: "Fictional: waiting for the attendance record" } })).toMatchObject({ ok: true });
    expect((await view(U.gCeo, id)).exception.status).toBe("superseded");
    expect(await decide(U.gCeo, x.exception_id, "approved", null, x.basis_key)).toMatchObject({ ok: false, code: "P0001", hint: "exception_basis_changed" });
    expect((await findingsOf(leave))[0]).toMatchObject({ released: false });
    expect((await findingsOf(leave2))[0]).toMatchObject({ released: false });
    // Finance asks again for what is outstanding now: both findings are named and one approval releases both
    const b = await request(U.fin, id, "Fictional: both are reconciled after payment");
    expect(b).toMatchObject({ ok: true });
    expect((await view(U.gCto, id)).findings).toHaveLength(2);
    expect(await decide(U.gCto, b.ok ? b.rows[0]!.r.exception_id : "", "approved", null, b.ok ? b.rows[0]!.r.basis_key : "")).toMatchObject({ ok: true });
    expect([(await findingsOf(leave))[0]!.released, (await findingsOf(leave2))[0]!.released]).toEqual([true, true]);
    // a request replaced by a new reason is kept as superseded
    const { id: id2 } = await heldRun();
    await request(U.fin, id2, "Fictional: first reason");
    await request(U.fin, id2, "Fictional: second reason");
    expect(await exceptionsOf(id2)).toMatchObject([{ status: "superseded" }, { status: "requested" }]);
  });

  it("no eligible executive: the hold stays and the reason is said; the requester and the person the finding is about never decide", async () => {
    const { id, fid } = await heldRun();
    await setRole(U.gCeo, "ceo", false, null); await setRole(U.gCto, "cto", false, null); await setRole(U.finCeo, "cto", false, null); await setRole(U.hrCeo, "ceo", false, null); await setRole(U.gCtoHr, "cto", false, null);
    try {
      expect(await request(U.fin, id)).toMatchObject({ ok: false, code: "23514", hint: "release_exception_no_executive", message: expect.stringMatching(/Nobody can decide this exception/) });
      expect(await view(U.fin, id)).toMatchObject({ can_request: false, no_eligible_executive: true });
      expect(await exportFile(U.fin, id)).toMatchObject({ ok: false });
    } finally { await setRole(U.gCeo, "ceo", true, null); await setRole(U.gCto, "cto", true, null); await setRole(U.finCeo, "cto", true, null); await setRole(U.hrCeo, "ceo", true, null); await setRole(U.gCtoHr, "cto", true, null); }
    expect((await findingsOf((await admin<{ l: string }>(`select leave_request_id as l from leave_pay_findings where id = '${fid}'`))[0]!.l))[0]).toMatchObject({ released: false });
  });

  it("separation: a founder who is also Finance cannot decide a request they made; a founder cannot decide a finding about their own leave; HR who confirmed it cannot also ask as Finance", async () => {
    const own = await heldRun();
    const r1 = await attempt(U.finCeo, `select payroll_release_exception_request($1, 'Fictional: both roles') as r`, [own.id]);
    expect(r1, JSON.stringify(r1)).toMatchObject({ ok: true });
    const x1 = r1.ok ? (r1.rows[0]!.r as Row) : ({} as Row);
    expect(await decide(U.finCeo, x1.exception_id, "approved", null, x1.basis_key)).toMatchObject({ ok: false, code: "42501", hint: "same_person_request_and_decision" });
    expect(await decide(U.gCeo, x1.exception_id, "approved", null, x1.basis_key)).toMatchObject({ ok: true });
    // a finding about the founder's own leave: the other founder decides
    const mine = await heldRun(E.gCto);
    const r2 = await request(U.fin, mine.id);
    const x2 = r2.ok ? (r2.rows[0]!.r as Row) : ({} as Row);
    expect(await view(U.gCto, mine.id)).toMatchObject({ can_decide: false });
    expect(await decide(U.gCto, x2.exception_id, "approved", null, x2.basis_key)).toMatchObject({ ok: false, code: "42501", hint: "release_exception_conflict" });
    expect(await decide(U.gCeo, x2.exception_id, "approved", null, x2.basis_key)).toMatchObject({ ok: true });
    // the Finance person whose own leave it is cannot ask
    const fin = await heldRun(E.fin, U.finB);
    expect(await request(U.fin, fin.id)).toMatchObject({ ok: false, code: "42501", hint: "release_exception_conflict" });
    expect(await request(U.finB, fin.id)).toMatchObject({ ok: true });
    // HR and Finance independence: a person who confirmed a finding as HR cannot ask as Finance
    await setRole(U.hrFin, "hr_admin", true); await setRole(U.hrFin, "finance", true);
    try {
      const h = await heldRun();
      await admin(`update leave_pay_findings set hr_decided_by = '${U.hrFin}', hr_decision = 'confirmed' where id = '${h.fid}'`);
      expect(await request(U.hrFin, h.id)).toMatchObject({ ok: false, code: "42501", hint: "same_person_hr_and_finance" });
    } finally { await setRole(U.hrFin, "hr_admin", false); await setRole(U.hrFin, "finance", false); }
  });

  it("zero impact, an unsent run only, and a leave still waiting for Finance: nothing to except, no request", async () => {
    const clean = await approvedRun();
    expect(await request(U.fin, clean)).toMatchObject({ ok: false, hint: "release_exception_nothing_held" });
    expect(await exportFile(U.fin, clean)).toMatchObject({ ok: true });
    const draft = await submitted();
    expect(await request(U.fin, draft)).toMatchObject({ ok: false, hint: "release_exception_run_state" });
  });

  it("two founders at the same instant: one decision stands and the other is told it is decided; one set of effects", async () => {
    const { id, leave } = await heldRun();
    const req = await request(U.fin, id);
    const x = req.ok ? (req.rows[0]!.r as Row) : ({} as Row);
    const [a, b] = await Promise.all([decide(U.gCeo, x.exception_id, "approved", null, x.basis_key), decide(U.gCto, x.exception_id, "approved", null, x.basis_key)]);
    expect([a.ok, b.ok].filter(Boolean)).toHaveLength(1);
    const loser = a.ok ? b : a;
    expect(loser).toMatchObject({ ok: false, hint: "exception_already_decided" });
    expect((await exceptionsOf(id))).toHaveLength(1);
    expect((await findingsOf(leave))[0]).toMatchObject({ released: true });
    expect(Number((await admin<{ n: string }>(`select count(*) as n from leave_pay_findings f, jsonb_array_elements(f.history) h where f.leave_request_id = '${leave}' and h ->> 'event' = 'released as approved by exception'`))[0]!.n)).toBe(1);
  });

  it("the exception record cannot be edited, deleted or read by people who are not Finance or a founder", async () => {
    const { id } = await heldRun();
    const req = await request(U.fin, id);
    const x = req.ok ? (req.rows[0]!.r as Row) : ({} as Row);
    for (const [who, n] of [[U.fin, 1], [U.gCto, 1], [U.hr, 0], [U.emp, 0]] as const)
      expect((await as(who, `select count(*)::int as n from payroll_release_exceptions where run_id = $1`, [id])).rows, who).toEqual([{ n }]);
    for (const sql of [`update payroll_release_exceptions set status = 'approved', decided_by = $2, decided_at = now() where id = $1`, `delete from payroll_release_exceptions where id = $1`]) {
      const r = await attempt(U.fin, sql, sql.startsWith("update") ? [x.exception_id, U.fin] : [x.exception_id]);
      expect(r.ok ? r.rowCount : 0, sql).toBe(0);          // no policy lets a signed-in person write it
      const owner = await db.asUserCommit(U.fin, async (q) => { await q("reset role"); return q(sql, sql.startsWith("update") ? [x.exception_id, U.fin] : [x.exception_id]); }).then(() => null, (e: Error) => e);
      expect(owner, sql).not.toBeNull();                      // and the record guard refuses it on any path (an unrelated decision is not one that can be forged)
    }
    expect(await admin(`select status from payroll_release_exceptions where id = '${x.exception_id}'`)).toEqual([{ status: "requested" }]);
    expect(await attempt(U.gCeo, `select jsonb_array_length(payroll_release_exception_list()) as n`)).toMatchObject({ ok: true });
  });
});

describe("4. who may take the full reconciliation file", () => {
  const allowed = async (user: string, company = CO) => (await as(user, `select payroll_reconciliation_download_allowed($1) as a`, [company])).rows[0]!.a as boolean;

  it("the rule: active Finance of the company and the founders; not HR alone, a manager, a company-only CEO or CTO, another company, a revoked grant, or a country founder of another country", async () => {
    expect(await Promise.all([U.fin, U.finB, U.gCeo, U.gCto, U.finCeo, U.hrCeo].map((u) => allowed(u)))).toEqual([true, true, true, true, true, true]);
    expect(await Promise.all([U.hr, U.mgr, U.coCeo, U.coCto, U.emp, U.oFin, U.oHr, U.offFin, U.plCeo, U.sys, U.aeCeo, U.aeCto, U.aeCeoHr].map((u) => allowed(u)))).toEqual(Array(13).fill(false));
    expect(await allowed(U.plCeo, PLCO)).toBe(false);       // QA correction: a CEO grant that names a country is not a founder, even in that country
    expect(await allowed(U.gCeo, PLCO)).toBe(true);
    expect(await allowed(U.fin, PLCO)).toBe(false);
    await setRole(U.hrFin, "hr_admin", true);
    try { expect(await allowed(U.hrFin)).toBe(false); await setRole(U.hrFin, "finance", true); expect(await allowed(U.hrFin)).toBe(true); }
    finally { await setRole(U.hrFin, "hr_admin", false); await setRole(U.hrFin, "finance", false); }
  });

  it("the file: scoped Finance, CEO and CTO each take it with the right totals, caller and a new version; HR and the others get nothing and leave no record", async () => {
    const id = await approvedRun();
    const lines = await admin<{ n: string; total: string }>(`select count(*)::int as n, sum(amount) as total from payroll_export_lines where run_id = '${id}'`);
    const sentBefore = (await runRow(id)).sent;
    expect(await exportCount(id)).toBe(0);
    for (const who of [U.hr, U.hrCeo === U.hrCeo ? U.mgr : U.mgr, U.coCeo, U.coCto, U.emp, U.oFin, U.oHr, U.offFin, U.plCeo, U.aeCeo, U.aeCto, U.aeCeoHr]) {
      const denied = await exportFile(who, id);
      expect(denied, who).toMatchObject({ ok: false, code: "42501", message: "Not allowed" });
    }
    expect(await exportCount(id)).toBe(0);
    const fileFin = await exportFile(U.fin, id);
    const fileCeo = await exportFile(U.gCeo, id);
    const fileCto = await exportFile(U.gCto, id);
    for (const f of [fileFin, fileCeo, fileCto]) expect(f).toMatchObject({ ok: true });
    const [a, b, c] = [fileFin, fileCeo, fileCto].map((f) => (f.ok ? (f.rows[0]!.f as Row) : ({} as Row))) as [Row, Row, Row];
    expect([a.version, b.version, c.version]).toEqual([1, 2, 3]);
    expect([a.exported_by, b.exported_by, c.exported_by]).toEqual(["Fictional fin", "Fictional gCeo", "Fictional gCto"]);
    expect(a.file_format).toBe("reconciliation-csv-1");
    expect(a.run).toMatchObject({ period_month: expect.any(Number), period_year: expect.any(Number), state: "approved" });
    expect((a.rows as Row[]).filter((r) => r.line_type).reduce((s, r) => s + (r.amount ?? 0), 0)).toBeCloseTo(Number(lines[0]!.total), 2);
    expect(await exportCount(id)).toBe(3);
    expect(await admin(`select exported_by from payroll_run_exports where run_id = '${id}' order by version`)).toEqual([{ exported_by: U.fin }, { exported_by: U.gCeo }, { exported_by: U.gCto }]);
    expect((await runRow(id)).sent).toBe(sentBefore);         // taking the file never marks the run sent
    // the stored export record: Finance and the founders read it; HR, the company's own CEO and others do not
    for (const [who, n] of [[U.fin, 3], [U.gCeo, 3], [U.gCto, 3], [U.hr, 0], [U.coCeo, 0], [U.emp, 0], [U.oFin, 0]] as const)
      expect((await as(who, `select count(*)::int as n from payroll_run_exports where run_id = $1`, [id])).rows, who).toEqual([{ n }]);
    // the run state says the same as the function
    for (const [who, can] of [[U.fin, true], [U.gCeo, true], [U.gCto, true], [U.hr, false], [U.coCeo, false]] as const)
      expect((await state(who, id)).viewer.can_export, who).toBe(can);
    // a sent run: the authorised sent-history download still works and the denied stay denied
    expect(await markSent(U.fin, id)).toMatchObject({ ok: true });
    expect(await exportFile(U.gCto, id)).toMatchObject({ ok: true, rows: [{ f: { version: 4, run: { state: "sent" } } }] });
    expect(await exportFile(U.hr, id)).toMatchObject({ ok: false, code: "42501" });
    expect(await exportCount(id)).toBe(4);
  });

  it("not approved: no file for anybody, with the same refusal as before; a Finance person holding HR too keeps the Finance right", async () => {
    const id = await submitted();
    expect(await exportFile(U.fin, id)).toMatchObject({ ok: false, code: "23514" });
    expect(await exportFile(U.hr, id)).toMatchObject({ ok: false, code: "42501" });
    await setRole(U.hrFin, "hr_admin", true); await setRole(U.hrFin, "finance", true);
    try {
      const a = await approvedRun();
      expect(await exportFile(U.hrFin, a)).toMatchObject({ ok: true });
    } finally { await setRole(U.hrFin, "hr_admin", false); await setRole(U.hrFin, "finance", false); }
    expect(await exportCount(id)).toBe(0);
  });
});

// ===== QA corrections of 25 December 2026 (the three demonstrated failures; written before the fix and failing on the starting tree) =====
const stateOf = async (id: string) => ({ run: await runRow(id), exports: await exportCount(id), exceptions: await exceptionsOf(id).then((r) => r.map((x) => `${x.status}:${x.decided_by ?? ""}`)),
  released: await admin(`select f.id, f.released_at is not null as r, jsonb_array_length(f.history) as h from leave_pay_findings f join leave_requests lr on lr.id = f.leave_request_id
    join payroll_export_runs r on r.company_id = f.company_id and r.period_year = f.period_year and r.period_month = f.period_month where r.id = '${id}' order by f.id`) });

describe("QA 1. the founders are the two ALL-COMPANIES, ALL-COUNTRIES grants; a country-only or company-only executive is neither", () => {
  it("the same-country CEO and CTO (and one who also holds HR) are refused the file, the decision and the list on every path; both global founders and scoped Finance still work", async () => {
    const { id, leave } = await heldRun();
    const req = await request(U.fin, id); const x = req.ok ? (req.rows[0]!.r as Row) : ({} as Row);
    expect(req).toMatchObject({ ok: true });
    const before = await stateOf(id);
    for (const who of [U.aeCeo, U.aeCto, U.aeCeoHr, U.plCeo]) {
      expect(await decide(who, x.exception_id, "approved", null, x.basis_key), who).toMatchObject({ ok: false, code: "42501" });
      expect((await as(who, `select payroll_is_founder($1) as f`, [CO])).rows[0]!.f, who).toBe(false);
      const v = await attempt(who, `select payroll_release_exception_view($1) as v`, [id]);
      if (v.ok) { expect(v.rows[0]!.v.can_decide, who).toBe(false); expect(v.rows[0]!.v.can_request, who).toBe(false); }
      expect((await as(who, `select count(*)::int as n from payroll_release_exceptions where run_id = $1`, [id])).rows, who).toEqual([{ n: 0 }]);
      const list = await attempt(who, `select payroll_release_exception_list() as l`);
      expect(list.ok ? list.rows[0]!.l : [], who).toEqual([]);
      expect(await exportFile(who, id), who).toMatchObject({ ok: false, code: "42501" });
    }
    expect(await stateOf(id)).toEqual(before);                       // no decision, release, history, download or version
    // and on an APPROVED run the file and the stored history are refused too, for every one of them
    const clear = await approvedRun();
    for (const who of [U.aeCeo, U.aeCto, U.aeCeoHr, U.plCeo]) {
      expect(await exportFile(who, clear), who).toMatchObject({ ok: false, code: "42501", message: "Not allowed" });
      const st = await attempt(who, `select payroll_run_state($1) as s`, [clear]);
      if (st.ok) expect(st.rows[0]!.s.viewer.can_export, who).toBe(false);          // those who can read the run at all are told they cannot take the file
      expect((await as(who, `select count(*)::int as n from payroll_run_exports where run_id = $1`, [clear])).rows, who).toEqual([{ n: 0 }]);
    }
    expect(await exportCount(clear)).toBe(0);
    for (const who of [U.gCeo, U.gCto, U.gCtoHr, U.fin]) expect(await exportFile(who, clear), who).toMatchObject({ ok: true });
    expect(await exportCount(clear)).toBe(4);
    // a global founder who also holds HR keeps the founder right (nothing narrows it)
    expect(await decide(U.gCtoHr, x.exception_id, "approved", null, x.basis_key)).toMatchObject({ ok: true });
    expect(await findingsOf(leave)).toMatchObject([{ released: true, released_by: U.gCtoHr }]);
  });

  it("with only country-scoped executives left there is nobody eligible: the hold stays and the answer says so, nobody is told to grant global authority", async () => {
    const { id } = await heldRun();
    const off = [[U.gCeo, "ceo"], [U.gCto, "cto"], [U.hrCeo, "ceo"], [U.finCeo, "cto"], [U.gCtoHr, "cto"]] as const;
    for (const [u, r] of off) await setRole(u, r, false, null);
    try {
      const r = await request(U.fin, id);
      expect(r).toMatchObject({ ok: false, hint: "release_exception_no_executive" });
      expect(r.ok ? "" : r.message).not.toMatch(/give the role to .*all companies|grant.*global|for all companies to/i);
      const v = await view(U.fin, id);
      expect(v).toMatchObject({ no_eligible_executive: true, can_request: false });
      expect(await exceptionsOf(id)).toEqual([]);
    } finally { for (const [u, r] of off) await setRole(u, r, true, null); }
  });
});

describe("QA 2. a decision must be explicit before anything is written", () => {
  it("null, blank and unknown decisions are refused with nothing written; only an explicit approval releases; a retry with other inputs is not a replay", async () => {
    const { id, leave } = await heldRun();
    const req = await request(U.fin, id); const x = req.ok ? (req.rows[0]!.r as Row) : ({} as Row);
    const before = await stateOf(id);
    for (const d of [null, "", "   ", "approve", "APPROVED", "maybe", "approved "])
      expect(await decide(U.gCto, x.exception_id, d as string, null, x.basis_key), String(d)).toMatchObject({ ok: false, code: "22023", hint: "decision_required" });
    expect(await decide(U.gCto, x.exception_id, null as unknown as string, "Fictional note", x.basis_key)).toMatchObject({ ok: false, hint: "decision_required" });
    expect(await stateOf(id)).toEqual(before);
    expect(await findingsOf(leave)).toMatchObject([{ released: false }]);
    expect((await state(U.fin, id)).leave_pay_holds).toBe(1);
    expect(await exportFile(U.fin, id)).toMatchObject({ ok: false, hint: "leave_pay_difference" });
    expect(await decide(U.gCto, x.exception_id, "declined", "  ", x.basis_key)).toMatchObject({ ok: false, code: "22023" });     // a decline still needs its reason
    expect(await stateOf(id)).toEqual(before);
    // the ordinary explicit approval
    expect(await decide(U.gCto, x.exception_id, "approved", null, x.basis_key)).toMatchObject({ ok: true, rows: [{ r: { status: "approved", replayed: false } }] });
    // the same inputs replay; different inputs do NOT report an identical replay
    expect(await decide(U.gCto, x.exception_id, "approved", null, x.basis_key)).toMatchObject({ ok: true, rows: [{ r: { replayed: true } }] });
    expect(await decide(U.gCto, x.exception_id, "approved", "Fictional: another note", x.basis_key)).toMatchObject({ ok: false, hint: "exception_already_decided" });
    expect(await decide(U.gCto, x.exception_id, "approved", null, "0".repeat(32))).toMatchObject({ ok: false, hint: "exception_already_decided" });
    expect(await decide(U.gCto, x.exception_id, "declined", "Fictional: changed my mind", x.basis_key)).toMatchObject({ ok: false, hint: "exception_already_decided" });
    expect(await findingsOf(leave)).toMatchObject([{ released: true, events: before.released[0]!.h + 1 }]);
  });

  it("deciding rechecks the person and conflicts: a founder who lost the role, or who is now conflicted, changes nothing; a requester who lost Finance makes it stale and another Finance person can ask again", async () => {
    const { id, leave } = await heldRun();
    const req = await request(U.fin, id); const x = req.ok ? (req.rows[0]!.r as Row) : ({} as Row);
    await setRole(U.gCto, "cto", false, null);
    try { expect(await decide(U.gCto, x.exception_id, "approved", null, x.basis_key)).toMatchObject({ ok: false, code: "42501" }); }
    finally { await setRole(U.gCto, "cto", true, null); }
    await setRole(U.fin, "finance", false);
    try {
      expect(await decide(U.gCeo, x.exception_id, "approved", null, x.basis_key)).toMatchObject({ ok: false, hint: "exception_requester_changed" });
      expect(await findingsOf(leave)).toMatchObject([{ released: false }]);
      expect((await view(U.finB, id)).exception).toMatchObject({ status: "superseded" });
      expect((await view(U.finB, id)).can_request).toBe(true);
      const again = await request(U.finB, id, "Fictional: asked again by a colleague");
      expect(again).toMatchObject({ ok: true, rows: [{ r: { replayed: false } }] });
      expect((await exceptionsOf(id)).map((e) => e.status)).toEqual(["superseded", "requested"]);
    } finally { await setRole(U.fin, "finance", true); }
  });
});

describe("QA 3. a new difference after a first exception has a working route", () => {
  it("A approved, B appears: A stays as decided, B is a new hold Finance can ask for, the file and sending stay blocked until B is decided, the second decision covers only B, exactly one send", async () => {
    const A = await heldRun();
    expect((await view(U.fin, A.id)).exception).toBeNull();          // no request yet: a real null, not an empty record
    const a = await request(U.fin, A.id); const xa = a.ok ? (a.rows[0]!.r as Row) : ({} as Row);
    expect(await decide(U.gCeo, xa.exception_id, "approved", null, xa.basis_key)).toMatchObject({ ok: true });
    const total = (await runRow(A.id)).figures;
    // after A, with nothing else outstanding, sending is open
    expect((await view(U.fin, A.id)).next_actor).toBeNull();
    // B appears before Finance sends: an independent unresolved issue for another person
    const leaveB = await leaveFor(E.emp2, A.id);
    expect(await agree(leaveB, { [A.month]: { finding: "unresolved", reason: "Fictional: waiting for the attendance record" } })).toMatchObject({ ok: true });
    const fidB = (await findingsOf(leaveB))[0]!.id as string;
    expect((await state(U.fin, A.id)).leave_pay_holds).toBe(1);
    expect(await exportFile(U.fin, A.id)).toMatchObject({ ok: false, hint: "leave_pay_difference" });
    expect(await markSent(U.fin, A.id)).toMatchObject({ ok: false, hint: "leave_pay_difference" });
    const vB = await view(U.fin, A.id);
    expect(vB.findings.map((f: Row) => f.finding_id)).toEqual([fidB]);                      // only B is outstanding
    expect(vB).toMatchObject({ can_request: true, next_actor: "hr_finance" });
    expect(vB.exception).toMatchObject({ status: "approved" });                              // A is kept, unchanged
    expect(JSON.stringify(vB)).not.toMatch(/"can_send"|Finance can mark/);
    expect(await findingsOf(A.leave)).toMatchObject([{ released: true, released_by: U.gCeo }]);
    // Finance asks again, for B only; a previous approval never covers B
    const b = await request(U.fin, A.id, "Fictional: B is also reconciled after payment");
    expect(b).toMatchObject({ ok: true, rows: [{ r: { replayed: false } }] });
    const xb = b.ok ? (b.rows[0]!.r as Row) : ({} as Row);
    expect(xb.exception_id).not.toBe(xa.exception_id);
    expect((await exceptionsOf(A.id)).map((e) => e.status)).toEqual(["approved", "requested"]);
    expect(await markSent(U.fin, A.id)).toMatchObject({ ok: false, hint: "leave_pay_difference" });   // still blocked between the decisions
    expect(await exportFile(U.fin, A.id)).toMatchObject({ ok: false, hint: "leave_pay_difference" });
    // a stale action changes nothing: A's old key on the old record, and A's key on B's record
    expect(await decide(U.gCeo, xa.exception_id, "declined", "Fictional: too late", xa.basis_key)).toMatchObject({ ok: false, hint: "exception_already_decided" });
    expect(await decide(U.gCeo, xb.exception_id, "approved", null, xa.basis_key)).toMatchObject({ ok: false, hint: "exception_basis_changed" });
    expect((await state(U.fin, A.id)).leave_pay_holds).toBe(1);
    expect(await decide(U.gCto, xb.exception_id, "approved", null, xb.basis_key)).toMatchObject({ ok: true });
    expect(await findingsOf(leaveB)).toMatchObject([{ released: true, released_by: U.gCto, status: "open" }]);
    expect(await findingsOf(A.leave)).toMatchObject([{ released: true, released_by: U.gCeo, status: "open" }]);
    expect((await admin(`select decided_by from payroll_release_exceptions where id = '${xa.exception_id}'`))[0]!.decided_by).toBe(U.gCeo);
    expect((await state(U.fin, A.id)).leave_pay_holds).toBe(0);
    expect((await view(U.fin, A.id)).next_actor).toBeNull();
    // exactly one send succeeds; the approved figures are the same throughout
    const sends = await Promise.all([markSent(U.fin, A.id), markSent(U.finB, A.id)]);
    expect(sends.filter((r) => r.ok && r.rowCount === 1)).toHaveLength(1);
    expect((await runRow(A.id)).figures).toBe(total);
    expect((await runRow(A.id)).sent).toBe(true);
  });

  it("while B is waiting for a Finance review the request is refused with the reason, and when nobody is eligible the hold stays with guidance", async () => {
    const A = await heldRun();
    const a = await request(U.fin, A.id); const xa = a.ok ? (a.rows[0]!.r as Row) : ({} as Row);
    expect(await decide(U.gCeo, xa.exception_id, "approved", null, xa.basis_key)).toMatchObject({ ok: true });
    const leaveB = await leaveFor(E.emp2, A.id);          // not yet agreed: still waits for Finance's review
    const waiting = await view(U.fin, A.id);
    expect(waiting.can_request).toBe(false);
    expect(await markSent(U.fin, A.id)).toMatchObject({ ok: false });
    expect(await agree(leaveB, { [A.month]: { finding: "difference", reason: "Fictional: B" } })).toMatchObject({ ok: true });
    for (const u of [U.gCeo, U.gCto, U.hrCeo, U.finCeo, U.gCtoHr]) await setRole(u, u === U.gCeo || u === U.hrCeo ? "ceo" : "cto", false, null);
    try { expect(await request(U.fin, A.id)).toMatchObject({ ok: false, hint: "release_exception_no_executive" }); expect(await view(U.fin, A.id)).toMatchObject({ no_eligible_executive: true }); }
    finally { for (const u of [U.gCeo, U.gCto, U.hrCeo, U.finCeo, U.gCtoHr]) await setRole(u, u === U.gCeo || u === U.hrCeo ? "ceo" : "cto", true, null); }
    expect(await markSent(U.fin, A.id)).toMatchObject({ ok: false, hint: "leave_pay_difference" });
  });
});

// ===== Payroll hold before Finance review (25 December 2026, second QA pass) =====
const reviewState = async (user: string, run: string) => { const st = await state(user, run); return { waiting: st.leave_reviews_waiting as number, holds: st.leave_pay_holds as number }; };
const decisionRow = (id: string) => admin(`select id, status, decided_by, decided_at, basis_key from payroll_release_exceptions where id = '${id}'`);

describe("QA 4. a waiting Finance leave review holds an approved, unsent run, with or without an earlier exception", () => {
  it("after exception A, one Finance review waiting and no outstanding finding: the database holds the run; A, the sent flag, the exports and the totals are untouched; no-impact recovery then sends once", async () => {
    const A = await heldRun();
    const a = await request(U.fin, A.id); const xa = a.ok ? (a.rows[0]!.r as Row) : ({} as Row);
    expect(await decide(U.gCeo, xa.exception_id, "approved", null, xa.basis_key)).toMatchObject({ ok: true });
    const decisionA = await decisionRow(xa.exception_id);
    const leaveB = await leaveFor(E.emp2, A.id);                                         // the helper's moment just before it records finding B
    expect(await reviewState(U.fin, A.id)).toEqual({ waiting: 1, holds: 0 });             // one review waiting, zero outstanding findings
    const v = await view(U.fin, A.id);
    expect(v.findings).toEqual([]); expect(v.exception).toMatchObject({ status: "approved" }); expect(v.can_request).toBe(false);
    const before = await stateOf(A.id);
    expect(await markSent(U.fin, A.id)).toMatchObject({ ok: false });
    expect(await exportFile(U.fin, A.id)).toMatchObject({ ok: false, hint: "leave_review_waiting" });
    expect(await exportFile(U.gCeo, A.id)).toMatchObject({ ok: false, hint: "leave_review_waiting" });
    expect(await stateOf(A.id)).toEqual(before);                                           // sent flag, exports, totals (figures), findings, exceptions
    expect(await decisionRow(xa.exception_id)).toEqual(decisionA);
    // Finance confirms no impact: the usual actions return, with no second approval, and decision A is unchanged
    expect(await agree(leaveB, { [A.month]: { finding: "unchanged", reason: "Fictional: no effect on pay" } })).toMatchObject({ ok: true });
    expect(await reviewState(U.fin, A.id)).toEqual({ waiting: 0, holds: 0 });
    expect(await exportFile(U.fin, A.id)).toMatchObject({ ok: true });
    const sends = await Promise.all([markSent(U.fin, A.id), markSent(U.finB, A.id)]);
    expect(sends.filter((r) => r.ok && r.rowCount === 1)).toHaveLength(1);
    expect((await runRow(A.id)).figures).toBe(before.run.figures);
    expect(await decisionRow(xa.exception_id)).toEqual(decisionA);
    expect(await exceptionsOf(A.id)).toHaveLength(1);
  });

  it("a hold with no earlier exception reads the same, and a clear run has none", async () => {
    const clear = await approvedRun();
    expect(await reviewState(U.fin, clear)).toEqual({ waiting: 0, holds: 0 });
    const run = await approvedRun();
    const leave = await leaveFor(E.emp, run);
    expect(await reviewState(U.fin, run)).toEqual({ waiting: 1, holds: 0 });
    expect((await view(U.fin, run)).exception).toBeNull();
    expect(await markSent(U.fin, run)).toMatchObject({ ok: false });
    expect(await exportFile(U.fin, run)).toMatchObject({ ok: false, hint: "leave_review_waiting" });
    expect(await agree(leave, { [await monthOf(run)]: { finding: "unchanged", reason: "Fictional: no effect on pay" } })).toMatchObject({ ok: true });
    expect(await markSent(U.fin, run)).toMatchObject({ ok: true, rowCount: 1 });
  });

  it("no eligible founder: the refusal keeps the hold and points to HR or the existing eligibility, never to granting a role", async () => {
    const { id } = await heldRun();
    const off = [[U.gCeo, "ceo"], [U.gCto, "cto"], [U.hrCeo, "ceo"], [U.finCeo, "cto"], [U.gCtoHr, "cto"]] as const;
    for (const [u, r] of off) await setRole(u, r, false, null);
    try {
      const r = await request(U.fin, id);
      expect(r).toMatchObject({ ok: false, code: "23514", hint: "release_exception_no_executive" });
      const m = r.ok ? "" : r.message;
      expect(m).toMatch(/The hold stays/); expect(m).toMatch(/HR/);
      expect(m).not.toMatch(/give the role|grant|alternate|People and Access|System Administrator/i);
    } finally { for (const [u, r] of off) await setRole(u, r, true, null); }
  });
});

describe("QA 5. a Finance person whose own pay is in the run (Q24/Q25)", () => {
  it("a nonzero hand-entered line for them: they cannot give the Finance check; an independent Finance person checks, the CEO approves, and they record the one external sending", async () => {
    const id = await newRun(U.hr);
    expect(await generate(U.hr, id)).toMatchObject({ ok: true });
    const add = await attempt(U.finB, `insert into payroll_export_lines (run_id, employee_id, component_code, label, amount, currency, is_manual) values ($1, $2, 'bonus', 'Fictional adjustment', 250, 'AED', true)`, [id, E.fin]);
    expect(add, JSON.stringify(add)).toMatchObject({ ok: true });
    const line = (await admin<{ id: string; amount: string; is_manual: boolean; created_by: string }>(`select id, amount, is_manual, created_by from payroll_export_lines where run_id = '${id}' and employee_id = '${E.fin}' and is_manual`))[0]!;
    expect(Number(line.amount)).toBe(250); expect(line.created_by).toBe(U.finB);
    expect(await submit(U.hr, id)).toMatchObject({ ok: true, rows: [{ r: "submitted" }] });
    const refused = await go(U.fin, id, "finance");
    expect(refused).toMatchObject({ ok: false });
    expect(refused.ok ? "" : refused.message).toMatch(/your own pay/);
    expect((await runRow(id)).status).not.toBe("approved");
    expect(await go(U.finB, id, "finance")).toMatchObject({ ok: true });                  // the independent check
    expect(await go(U.coCeo, id, "executive")).toMatchObject({ ok: true });               // the normal approval
    expect((await runRow(id)).status).toBe("approved");
    const figures = (await runRow(id)).figures;
    const sends = await Promise.all([markSent(U.fin, id), markSent(U.fin, id)]);
    expect(sends.filter((r) => r.ok && r.rowCount === 1), JSON.stringify(sends)).toHaveLength(1);
    const row = (await admin<{ sent_by: string; sent: boolean }>(`select sent_by, sent_at is not null as sent from payroll_export_runs where id = '${id}'`))[0]!;
    expect(row).toEqual({ sent_by: U.fin, sent: true });
    expect((await runRow(id)).figures).toBe(figures);
    expect(await admin(`select count(*)::int as n from payroll_export_lines where run_id = '${id}' and employee_id = '${E.fin}' and is_manual and amount = 250`)).toEqual([{ n: 1 }]);
  });
});
