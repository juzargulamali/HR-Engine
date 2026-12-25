import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { RlsTestDatabase } from "../src/harness";

// Batch 2 (SALES-05 / NEW-V1 / PROJ-10): who may read, submit, withdraw, assign or accept a Sales-to-Projects handover BEFORE the PM accepts it.
// Fictional data, a real Postgres, every call made as the signed-in person under the app role (a privileged connection only builds the fixtures).
const CO = randomUUID();
const OTHER = randomUUID();
const ORG = randomUUID();
const U = { sara: randomUUID(), sfound: randomUUID(), assigner: randomUUID(), pm: randomUUID(), stranger: randomUUID(), generic: randomUUID(), oFound: randomUUID(), title: randomUUID(), pjFound: randomUUID() };
type Row = Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any
const db = new RlsTestDatabase();
const admin = async <T = Row>(sql: string) => (await db.seed(sql)).rows as T[];
const attempt = async (user: string, sql: string) => {
  try { const r = await db.asUserCommit(user, (q) => q(sql)); return { ok: true as const, rows: r.rows as Row[] }; }
  catch (e) { return { ok: false as const, code: (e as { code?: string }).code, message: String((e as Error).message) }; }
};
const visible = async (user: string, sql: string) => (await db.asUser(user, async (q) => (await q(sql)).rows)) as Row[];
let n = 0;
/** A Won opportunity owned by Sara with a saved brief (draft). */
async function brief(withScope = true) {
  n += 1;
  const opp = (await admin<{ id: string }>(`insert into crm_opportunities (company_id, reference, title, stage, source, client_org_id, owner_id, created_by, value, currency, evidence_type, evidence_reference, evidence_date, closed_at)
    values ('${CO}', 'OPP-B2-${n}', 'Fictional stand ${n}', 'won', 'direct_client', '${ORG}', '${U.sara}', '${U.sara}', 1000, 'AED', 'purchase_order', 'PO-${n}', current_date, now()) returning id`))[0]!.id;
  const h = await attempt(U.sara, `select proj_save_handover('${opp}', '{"scope": ${withScope ? '"Fictional build and install"' : '""'}}'::jsonb, null) as v`);
  expect(h.ok, JSON.stringify(h)).toBe(true);
  return { opp, id: (h as { rows: Row[] }).rows[0]!.v as string };
}
const state = async (id: string) => (await admin(`select status, prepared_by, sales_owner_id, pm_user_id, revision, notes, project_id from proj_handovers where id = '${id}'`))[0]!;

describe("Handover authority before PM acceptance", () => {
  beforeAll(async () => {
    await db.setup();
    await admin(`
      insert into countries (code, name, default_currency) values ('AE', 'United Arab Emirates', 'AED') on conflict do nothing;
      insert into companies (id, legal_name, country_code, default_currency) values ('${CO}', 'Fictional Handover LLC', 'AE', 'AED'), ('${OTHER}', 'Fictional Other LLC', 'AE', 'AED');
      insert into auth.users (id, email) values ${Object.entries(U).map(([k, v]) => `('${v}', '${k}@b2-handover.test')`).join(", ")};
      insert into crm_organisations (id, name, kind) values ('${ORG}', 'Fictional Expo Client', 'client');
      insert into crm_company_grants (user_id, company_id, capabilities) values ('${U.sara}', '${CO}', '{}'), ('${U.generic}', '${CO}', '{}'), ('${U.sfound}', '${CO}', '{founder}'), ('${U.oFound}', '${OTHER}', '{founder}');
      insert into proj_company_settings (company_id, reference_code) values ('${CO}', 'UAE'), ('${OTHER}', 'UAO') on conflict do nothing;
      insert into proj_company_grants (user_id, company_id, capabilities) values ('${U.pjFound}', '${CO}', '{founder}'), ('${U.assigner}', '${CO}', '{assign_pm}'), ('${U.pm}', '${CO}', '{}'), ('${U.sara}', '${CO}', '{}');
      insert into user_roles (user_id, role, country_code) values ('${U.title}', 'ceo', 'AE');`);
  });
  afterAll(async () => db.teardown());

  it("an unrelated signed-in person is told 'not found' by every handover action, before and after a PM is assigned; nothing changes and nothing is listed", async () => {
    const { id } = await brief();
    const strangers = [U.stranger, U.generic, U.oFound, U.title];
    const calls = (sql: string) => Promise.all(strangers.map((u) => attempt(u, sql)));
    const run = async (label: string) => {
      for (const [i, r] of (await calls(`select proj_submit_handover('${id}')`)).entries()) expect([label, Object.keys(U).find((k) => (U as Record<string, string>)[k] === strangers[i]), r.ok ? "ok" : r.code]).toEqual([label, Object.keys(U).find((k) => (U as Record<string, string>)[k] === strangers[i]), "P0002"]);
      for (const r of await calls(`select proj_withdraw_handover('${id}', 'unrelated')`)) expect([label, r.ok ? "ok" : r.code], label).toEqual([label, "P0002"]);
      for (const r of await calls(`select proj_assign_handover_pm('${id}', '${U.pm}')`)) expect([label, r.ok ? "ok" : r.code], label).toEqual([label, "P0002"]);
      for (const r of await calls(`select proj_request_handover_clarification('${id}', 'x')`)) expect([label, r.ok ? "ok" : r.code], label).toEqual([label, "P0002"]);
      for (const r of await calls(`select proj_accept_handover('${id}')`)) expect([label, r.ok ? "ok" : r.code], label).toEqual([label, "P0002"]);
      for (const u of strangers) expect(await visible(u, `select id from proj_handovers where id = '${id}'`)).toHaveLength(0);
    };
    const before = await state(id);
    await run("no PM yet");
    expect(await state(id)).toEqual(before);
    expect((await attempt(U.sara, `select proj_submit_handover('${id}')`)).ok).toBe(true);
    expect((await attempt(U.assigner, `select proj_assign_handover_pm('${id}', '${U.pm}')`)).ok).toBe(true);
    const assigned = await state(id); expect(assigned.status).toBe("pm_assigned");
    await run("PM assigned");
    expect(await state(id)).toEqual(assigned);
  });

  it("a Sales founder authorised for the company, with NO Projects grant, covers the brief: reads it, resubmits after a clarification and withdraws with a reason; the preparer stays and the audit names the acting person", async () => {
    const { id } = await brief();
    expect(await visible(U.sfound, `select id from proj_handovers where id = '${id}'`)).toHaveLength(1);
    expect((await attempt(U.sfound, `select proj_submit_handover('${id}')`)).ok).toBe(true);
    expect((await state(id)).status).toBe("submitted");
    expect((await attempt(U.assigner, `select proj_assign_handover_pm('${id}', '${U.pm}')`)).ok).toBe(true);
    expect((await attempt(U.pm, `select proj_request_handover_clarification('${id}', 'Which hall?')`)).ok).toBe(true);
    const rev = (await state(id)).revision;
    const re = await attempt(U.sfound, `select proj_submit_handover('${id}')`); expect(re.ok, JSON.stringify(re)).toBe(true);
    const s = await state(id); expect(s.status).toBe("pm_assigned"); expect(s.revision).toBe(rev + 1); expect(s.prepared_by).toBe(U.sara);
    expect((await admin(`select actor_id from proj_audit_log where table_name = 'proj_handovers' and row_id = '${id}' order by id desc limit 1`))[0]!.actor_id).toBe(U.sfound);
    // what the cover does NOT give
    expect((await attempt(U.sfound, `select proj_assign_handover_pm('${id}', '${U.pm}')`)).ok).toBe(false);
    expect((await attempt(U.sfound, `select proj_accept_handover('${id}')`)).ok).toBe(false);
    expect((await attempt(U.sfound, `select proj_request_handover_clarification('${id}', 'x')`)).ok).toBe(false);
    expect((await attempt(U.sfound, `select proj_withdraw_handover('${id}', '   ')`)).ok).toBe(false);                      // a reason is required
    expect((await state(id)).status).toBe("pm_assigned");
    expect((await visible(U.sfound, `select id from proj_projects`)).length).toBe(0);                                          // no project access
    expect((await attempt(U.sfound, `select proj_withdraw_handover('${id}', 'Customer changed the scope')`)).ok).toBe(true);
    const w = await state(id); expect(w.status).toBe("withdrawn"); expect(w.notes).toMatch(/Customer changed the scope/); expect(w.prepared_by).toBe(U.sara);
    expect((await admin(`select actor_id from proj_audit_log where table_name = 'proj_handovers' and row_id = '${id}' order by id desc limit 1`))[0]!.actor_id).toBe(U.sfound);
    // the PM sees the withdrawal in the history it already has
    expect(await visible(U.pm, `select status from proj_handovers where id = '${id}'`)).toEqual([{ status: "withdrawn" }]);
    // a repeat is a no-op
    expect((await attempt(U.sfound, `select proj_withdraw_handover('${id}', 'again')`)).ok).toBe(true);
    expect((await state(id)).notes).not.toMatch(/again/);
  });

  it("no withdrawal after acceptance, and withdrawal racing acceptance leaves exactly one outcome and no orphan project", async () => {
    const a = await brief();
    expect((await attempt(U.sara, `select proj_submit_handover('${a.id}')`)).ok).toBe(true);
    expect((await attempt(U.assigner, `select proj_assign_handover_pm('${a.id}', '${U.pm}')`)).ok).toBe(true);
    const accepted = await attempt(U.pm, `select proj_accept_handover('${a.id}') as v`); expect(accepted.ok, JSON.stringify(accepted)).toBe(true);
    for (const u of [U.sfound, U.sara, U.pjFound]) { const r = await attempt(u, `select proj_withdraw_handover('${a.id}', 'too late')`); expect(r.ok).toBe(false); }
    expect((await state(a.id)).status).toBe("accepted");
    for (let i = 0; i < 3; i++) {
      const b = await brief();
      await attempt(U.sara, `select proj_submit_handover('${b.id}')`); await attempt(U.assigner, `select proj_assign_handover_pm('${b.id}', '${U.pm}')`);
      const [acc, wd] = await Promise.all([attempt(U.pm, `select proj_accept_handover('${b.id}') as v`), attempt(U.sfound, `select proj_withdraw_handover('${b.id}', 'race ${i}')`)]);
      const st = await state(b.id); const projects = await admin(`select id from proj_projects where id = '${st.project_id ?? randomUUID()}'`);
      expect(["accepted", "withdrawn"], JSON.stringify({ acc, wd })).toContain(st.status);
      if (st.status === "accepted") { expect(acc.ok).toBe(true); expect(projects).toHaveLength(1); } else { expect(wd.ok).toBe(true); expect(acc.ok).toBe(false); expect(st.project_id).toBeNull(); }
      expect((await admin(`select count(*)::int as c from proj_projects p join proj_handovers h on h.project_id = p.id where h.crm_opportunity_id = '${b.opp}'`))[0]!.c).toBe(st.status === "accepted" ? 1 : 0);
    }
  });
  it("the Sales-founder cover ENDS at PM acceptance: read and every action, on reload and from a stale tab; the preparer, a Projects founder and the PM keep their own rights; another company's founder never had any", async () => {
    const a = await brief();
    expect(await visible(U.sfound, `select id from proj_handovers where id = '${a.id}'`)).toHaveLength(1);       // cover before acceptance
    expect((await attempt(U.sara, `select proj_submit_handover('${a.id}')`)).ok).toBe(true);
    expect((await attempt(U.assigner, `select proj_assign_handover_pm('${a.id}', '${U.pm}')`)).ok).toBe(true);
    expect(await visible(U.sfound, `select id from proj_handovers where id = '${a.id}'`)).toHaveLength(1);       // still covered while the PM holds it
    expect(await visible(U.oFound, `select id from proj_handovers where id = '${a.id}'`)).toHaveLength(0);       // wrong company: never
    const stale = await state(a.id);                                                                              // what a stale tab last saw
    expect((await attempt(U.pm, `select proj_accept_handover('${a.id}') as v`)).ok).toBe(true);
    const after = await state(a.id); expect(after.status).toBe("accepted");
    expect(await visible(U.sfound, `select id from proj_handovers where id = '${a.id}'`)).toHaveLength(0);       // a reload shows nothing
    for (const sql of [`select proj_submit_handover('${a.id}')`, `select proj_withdraw_handover('${a.id}', 'stale tab')`, `select proj_assign_handover_pm('${a.id}', '${U.pm}')`,
                       `select proj_request_handover_clarification('${a.id}', 'x')`, `select proj_accept_handover('${a.id}')`]) {
      const r = await attempt(U.sfound, sql); expect([sql, r.ok ? "ok" : r.code]).toEqual([sql, "P0002"]);
    }
    expect(stale.status).toBe("pm_assigned");
    expect(await state(a.id)).toEqual(after);                                                                     // nothing changed
    for (const u of [U.sara, U.pjFound, U.pm]) expect(await visible(u, `select id from proj_handovers where id = '${a.id}'`)).toHaveLength(1);  // independent rights kept
    expect((await visible(U.sfound, `select id from proj_projects`)).length).toBe(0);                             // no project access came with it
    // a withdrawn brief is still before acceptance: the cover reads it (it withdrew it)
    const b = await brief(); await attempt(U.sara, `select proj_submit_handover('${b.id}')`);
    expect((await attempt(U.sfound, `select proj_withdraw_handover('${b.id}', 'Not going ahead')`)).ok).toBe(true);
    expect(await visible(U.sfound, `select id from proj_handovers where id = '${b.id}'`)).toHaveLength(1);
  });

  it("SALES-03 (characterised, no new rule): reopening a Won enquiry while the PM holds the brief leaves the brief untouched and acceptance is refused with a plain reason; after acceptance the project and brief stay intact", async () => {
    const NEXT = `'Call the client', now() + interval '2 days'`;
    const a = await brief();
    await attempt(U.sara, `select proj_submit_handover('${a.id}')`); await attempt(U.assigner, `select proj_assign_handover_pm('${a.id}', '${U.pm}')`);
    const r = await attempt(U.sfound, `select crm_reopen_opportunity('${a.opp}', 'Client changed scope', ${NEXT})`); expect(r.ok, JSON.stringify(r)).toBe(true);
    expect((await state(a.id)).status).toBe("pm_assigned");
    const acc = await attempt(U.pm, `select proj_accept_handover('${a.id}')`);
    expect(acc.ok).toBe(false); expect((acc as { message: string }).message).toMatch(/no longer Won/);
    expect((await admin(`select count(*)::int as c from proj_projects where crm_opportunity_id = '${a.opp}'`))[0]!.c).toBe(0);
    expect((await state(a.id)).status).toBe("pm_assigned");                                      // still visible to the PM and to Sales: nothing silently withdrawn

    const b = await brief();
    await attempt(U.sara, `select proj_submit_handover('${b.id}')`); await attempt(U.assigner, `select proj_assign_handover_pm('${b.id}', '${U.pm}')`);
    expect((await attempt(U.pm, `select proj_accept_handover('${b.id}')`)).ok).toBe(true);
    const before = await state(b.id);
    expect((await attempt(U.sfound, `select crm_reopen_opportunity('${b.opp}', 'Upsell', ${NEXT})`)).ok).toBe(true);
    expect(await state(b.id)).toEqual(before);
    expect((await admin(`select count(*)::int as c from proj_projects where crm_opportunity_id = '${b.opp}'`))[0]!.c).toBe(1);
  });
});
