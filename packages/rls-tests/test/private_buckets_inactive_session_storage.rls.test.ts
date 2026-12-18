import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { RlsTestDatabase } from "../src/harness";

// PR #129 close-out. Row 67 closed the `letters` bucket for a DEACTIVATED signed-in session. The four other private HR document buckets are tested here, one bucket at a time,
// against the EFFECTIVE policies on storage.objects (never inferred from a similar policy name): employee-documents, identity-documents, insurance-documents, receipts.
// Expected final behaviour (migration 20270122000900_private_document_buckets_active_session): every read, store, change and delete in those four buckets also needs an ACTIVE
// signed-in session (pay_session_active()). Role, company, folder and ownership rules are unchanged. The SAME identity (same user id, grants, employee link) is exercised
// before and after deactivating only their profile. Every protected call goes through the normal `authenticated` role (or `anon`) with row security enforced; the privileged
// connection is used only for fixtures and independent readback (a privileged fixture reader must still see every record).
// BEFORE EVIDENCE: on reviewed head 5d919826 (no migration 900) the inactive assertions below fail for the buckets that carry the gap. That run is kept in the PR; it is not an outcome.

const id = () => randomUUID();
const CO = { a: id(), b: id() };
const U = { emp: id(), peer: id(), hr: id(), hrB: id(), fin: id(), finB: id(), ceo: id() };
const E = { emp: id(), peer: id(), hr: id(), hrB: id(), fin: id(), finB: id(), ceo: id() };
const BUCKETS = ["employee-documents", "identity-documents", "insurance-documents", "receipts"] as const;
type Bucket = (typeof BUCKETS)[number];
const HR_BUCKET = (b: Bucket) => b !== "receipts";

describe("Four private document buckets: an INACTIVE signed-in session gets nothing; an active one keeps exactly its designed access", () => {
  const db = new RlsTestDatabase();
  const log: string[] = [];
  const note = (s: string) => log.push(s);
  const obj: Record<string, string> = {};
  const nm = (tag: string, emp = E.emp, co = CO.a) => `${co}/${emp}/${tag}-${id()}.pdf`;
  const seen = (user: string | null, b: string, name: string) => db.asUser(user, async (q) => (await q("select name from storage.objects where bucket_id = $1 and name = $2", [b, name])).rows.length);
  const stored = (b: string, name: string) => db.seed(`select count(*)::int as n from storage.objects where bucket_id = '${b}' and name = '${name}'`).then((r) => r.rows[0].n as number);
  const profile = (u: string) => db.seed(`select account_status || '/' || is_active as s from profiles where id = '${u}'`).then((r) => r.rows[0].s as string);
  const grants = (u: string) => db.seed(`select (select count(*) from user_roles where user_id = '${u}' and revoked_at is null)::int as r, (select count(*) from employees where user_id = '${u}')::int as e`).then((r) => `${r.rows[0].r}roles/${r.rows[0].e}employee`);
  const deactivate = (u: string) => db.seed(`update profiles set is_active = false, account_status = 'deactivated' where id = '${u}'`);
  const activate = (u: string) => db.seed(`update profiles set is_active = true, account_status = 'active' where id = '${u}'`);
  const ins = async (who: string, b: string, name: string) => { try { await db.asUserCommit(who, async (q) => q("insert into storage.objects (bucket_id, name) values ($1, $2)", [b, name])); return "stored"; } catch (e) { return String((e as Error).message); } };
  const upd = (who: string, b: string, name: string) => db.asUserCommit(who, async (q) => (await q("update storage.objects set metadata = metadata || '{\"touched\":true}'::jsonb where bucket_id = $1 and name = $2", [b, name])).rowCount);
  const del = (who: string, b: string, name: string) => db.asUserCommit(who, async (q) => (await q("delete from storage.objects where bucket_id = $1 and name = $2", [b, name])).rowCount);
  const touched = (b: string, name: string) => db.seed(`select count(*)::int as n from storage.objects where bucket_id = '${b}' and name = '${name}' and metadata ->> 'touched' = 'true'`).then((r) => r.rows[0].n as number);

  beforeAll(async () => {
    await db.setup();
    await db.seed(`
      insert into storage.buckets (id, name, public) values ${BUCKETS.map((b) => `('${b}', '${b}', false)`).join(", ")}, ('unrelated-control', 'unrelated-control', false) on conflict (id) do nothing;
      insert into countries (code, name, default_currency) values ('AE', 'United Arab Emirates', 'AED') on conflict do nothing;
      insert into companies (id, legal_name, country_code, default_currency) values ('${CO.a}', 'Enginious UAE', 'AE', 'AED'), ('${CO.b}', 'Other Co', 'AE', 'AED');
      insert into auth.users (id, email) values ${Object.entries(U).map(([k, v]) => `('${v}', '${k}@docs.ae')`).join(", ")};
      insert into employees (id, user_id, employee_number, company_id, country_code, first_name, last_name, hire_date) values
        ('${E.emp}', '${U.emp}', 'D-1', '${CO.a}', 'AE', 'Erin', 'Employee', '2024-01-01'), ('${E.peer}', '${U.peer}', 'D-2', '${CO.a}', 'AE', 'Pia', 'Peer', '2024-01-01'),
        ('${E.hr}', '${U.hr}', 'D-3', '${CO.a}', 'AE', 'Hana', 'Hr', '2024-01-01'), ('${E.fin}', '${U.fin}', 'D-4', '${CO.a}', 'AE', 'Fay', 'Finance', '2024-01-01'),
        ('${E.ceo}', '${U.ceo}', 'D-5', '${CO.a}', 'AE', 'Cara', 'Ceo', '2024-01-01'), ('${E.hrB}', '${U.hrB}', 'D-6', '${CO.b}', 'AE', 'Hugo', 'HrB', '2024-01-01'),
        ('${E.finB}', '${U.finB}', 'D-7', '${CO.b}', 'AE', 'Finn', 'FinB', '2024-01-01');
      insert into user_roles (user_id, role, company_id) values ('${U.hr}', 'hr_admin', '${CO.a}'), ('${U.hrB}', 'hr_admin', '${CO.b}'), ('${U.fin}', 'finance', '${CO.a}'), ('${U.finB}', 'finance', '${CO.b}'), ('${U.ceo}', 'ceo', '${CO.a}');
      update profiles set is_active = true, account_status = 'active';
      -- a synthetic UNRELATED bucket with its own simple permissive read policy (test fixture only): proves the guard passes other bucket ids through with a genuine allowed read
      create policy unrelated_control_select on storage.objects for select using (bucket_id = 'unrelated-control' and auth.role() = 'authenticated');
    `);
    for (const b of BUCKETS) { obj[b] = nm(`own-${b}`); await db.seed(`insert into storage.objects (bucket_id, name) values ('${b}', '${obj[b]}')`); }
    obj["unrelated-control"] = nm("unrelated"); await db.seed(`insert into storage.objects (bucket_id, name) values ('unrelated-control', '${obj["unrelated-control"]}')`);
  }, 90_000);
  afterAll(async () => { console.info(["PRIVATE BUCKETS MATRIX", ...log].join("\n")); await db.teardown(); });

  it("a privileged fixture reader sees every seeded record (the fixtures are real)", async () => {
    for (const b of [...BUCKETS, "unrelated-control"]) expect(await stored(b, obj[b]!), b).toBe(1);
  });

  // [caller, label, buckets where the ACTIVE read is allowed]
  const READS: Array<[keyof typeof U, string, (b: Bucket) => boolean]> = [
    ["emp", "employee (own folder)", () => true],
    ["hr", "HR Admin (company A)", () => true],
    ["fin", "Finance (company A)", (b) => b === "receipts"],
    ["peer", "employee peer", () => false],
    ["hrB", "HR Admin (company B, wrong company)", () => false],
    ["finB", "Finance (company B, wrong company)", () => false],
    ["ceo", "CEO (management: no read rule in these buckets)", () => false],
  ];
  for (const b of BUCKETS) {
    it.each(READS)(`${b} SELECT %s %s: active access exactly as designed; ONLY the profile deactivated, same grants: nothing`, async (who, label, allowed) => {
      const u = U[who]; const want = allowed(b) ? 1 : 0;
      const g0 = await grants(u); const s0 = await profile(u); const before = await seen(u, b, obj[b]!);
      note(`${b} SELECT ${label} | ${s0} ${g0} | rows = ${before}`);
      expect(before, `${label} active`).toBe(want);
      await deactivate(u);
      try {
        const g1 = await grants(u); const s1 = await profile(u); const after = await seen(u, b, obj[b]!);
        note(`${b} SELECT ${label} | ${s1} ${g1} | rows = ${after}`);
        expect(g1).toBe(g0); expect(after, `${label} inactive`).toBe(0);
      } finally { await activate(u); }
    });
    it(`${b} SELECT anonymous: refused (exact outcome recorded), nothing stored or changed`, async () => {
      let outcome = ""; try { outcome = `${await seen(null, b, obj[b]!)} rows`; } catch (e) { outcome = String((e as Error).message); }
      note(`${b} SELECT anonymous | outcome "${outcome}"`);
      expect(outcome).toMatch(/^0 rows$|permission denied/);
      expect(await stored(b, obj[b]!)).toBe(1);
    });
  }

  // the permitted writer for each bucket: HR Admin for the three HR buckets; the owning employee for receipts
  for (const b of BUCKETS) {
    const writer = HR_BUCKET(b) ? "hr" : "emp"; const wlabel = HR_BUCKET(b) ? "HR Admin (company A)" : "employee (own folder)";
    const wrong = HR_BUCKET(b) ? (["emp", "hrB", "fin", "ceo"] as const) : (["peer", "hr", "hrB", "ceo"] as const);
    it(`${b} INSERT, UPDATE, DELETE: active ${wlabel} succeeds with stored state read back; wrong scope is refused with the exact outcome`, async () => {
      const n = nm(`w-${b}`); expect(await ins(U[writer], b, n)).toBe("stored"); expect(await stored(b, n)).toBe(1);
      expect(await upd(U[writer], b, n)).toBe(1); expect(await touched(b, n)).toBe(1); note(`${b} INSERT/UPDATE ${wlabel} active | stored 1, updated 1`);
      expect(await del(U[writer], b, n)).toBe(1); expect(await stored(b, n)).toBe(0); note(`${b} DELETE ${wlabel} active | deleted 1, remaining 0`);
      for (const w of wrong) {
        const bad = nm(`bad-${b}`); const out = await ins(U[w], b, bad);
        expect(out, `${w} insert`).toMatch(/new row violates row-level security policy/); expect(await stored(b, bad)).toBe(0);
        expect(await upd(U[w], b, obj[b]!), `${w} update`).toBe(0); expect(await del(U[w], b, obj[b]!), `${w} delete`).toBe(0);
      }
      expect(await stored(b, obj[b]!)).toBe(1); expect(await touched(b, obj[b]!)).toBe(0);
    });
    it(`${b} INSERT, UPDATE, DELETE: the SAME ${wlabel}, only their profile deactivated, changes and stores nothing (exact outcome, stored state)`, async () => {
      const keep = nm(`keep-${b}`); await db.seed(`insert into storage.objects (bucket_id, name) values ('${b}', '${keep}')`);
      const g0 = await grants(U[writer]); await deactivate(U[writer]);
      try {
        expect(await grants(U[writer])).toBe(g0);
        const bad = nm(`inactive-${b}`); const out = await ins(U[writer], b, bad);
        const u = await upd(U[writer], b, keep); const d = await del(U[writer], b, keep);
        note(`${b} INSERT ${wlabel} inactive | outcome "${out.slice(0, 80)}" | stored ${await stored(b, bad)} | UPDATE rows ${u} | DELETE rows ${d} | remaining ${await stored(b, keep)}`);
        expect(out).toMatch(/new row violates row-level security policy/); expect(await stored(b, bad)).toBe(0);
        expect(u).toBe(0); expect(await touched(b, keep)).toBe(0); expect(d).toBe(0); expect(await stored(b, keep)).toBe(1);
      } finally { await activate(U[writer]); }
    });
    it(`${b} INSERT anonymous: refused, nothing stored`, async () => {
      const bad = nm(`anon-${b}`); let out = "stored";
      try { await db.asUserCommit(null, async (q) => q("insert into storage.objects (bucket_id, name) values ($1, $2)", [b, bad])); } catch (e) { out = String((e as Error).message); }
      note(`${b} INSERT anonymous | outcome "${out.slice(0, 80)}" | stored ${await stored(b, bad)}`);
      expect(out).toMatch(/row-level security|permission denied/); expect(await stored(b, bad)).toBe(0);
    });
  }

  it("an UNAFFECTED bucket keeps a genuine allowed read for an active caller, and no restrictive guard names it", async () => {
    expect(await seen(U.emp, "unrelated-control", obj["unrelated-control"]!)).toBe(1);
    const r = await db.seed(`select policyname, qual from pg_policies where schemaname = 'storage' and tablename = 'objects' and permissive = 'RESTRICTIVE'`);
    for (const p of r.rows) {
      const m = String(p.qual).match(/'([a-z-]+)'/g) ?? [];
      expect(m.map((x: string) => x.replace(/'/g, "")), p.policyname).not.toContain("unrelated-control");
    }
    note("UNRELATED bucket | active read allowed rows = 1 | no restrictive policy names it");
  });
});
