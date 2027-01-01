import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { RlsTestDatabase } from "../src/harness";

// Birthday delivery without employee access (migration 20270119000100): birthdays_today() and birthdays_upcoming().
//
// The public operations take NO argument (viewer, grants, membership and clock all come from the database), so the audience matrix and the date cases are driven through the internal
// _birthdays_*_for(viewer, instant) functions, which nobody signed in can execute (tested in employee_private_fields_direct_read.rls.test.ts). That is the "fixed local test clock":
// it exists only in the database and in this test; there is no way to pass an instant or a viewer through the public interface (also asserted below).
//
// Every expectation names the people it expects AND, for every other fixture person, that they are absent: an unrelated or wrong name can never pass.

const CO_A = "00000000-0000-0000-0000-0000000b0a01";
const CO_B = "00000000-0000-0000-0000-0000000b0b01";
const U = (n: number) => `00000000-0000-0000-0000-0000000b1${String(n).padStart(3, "0")}`;
const E = (n: number) => `00000000-0000-0000-0000-0000000b2${String(n).padStart(3, "0")}`;

// ---- people: [key, userIndex, company, country, dob, extra columns]. Names are "<Key> Fict". 15 June 2027 is the main fixed day; the dob year is irrelevant to the match.
type P = { key: string; co: string; cc: string; dob: string | null; status?: string; term?: string | null; deleted?: boolean; user?: boolean };
const D = "1990-06-15"; // celebrates on 15 June
const people: P[] = [
  { key: "Eve", co: CO_A, cc: "AE", dob: D }, // viewer: ordinary UAE employee, own birthday today
  { key: "Una", co: CO_A, cc: "AE", dob: D }, // same company + country
  { key: "Leo", co: CO_A, cc: "AE", dob: "1985-06-15" },
  { key: "Bea", co: CO_B, cc: "AE", dob: D }, // same country, OTHER company
  { key: "Sami", co: CO_A, cc: "SA", dob: D }, // same company, OTHER country (Saudi)
  { key: "Pola", co: CO_A, cc: "PL", dob: D },
  { key: "BPola", co: CO_B, cc: "PL", dob: D }, // other company, Poland
  { key: "Gone", co: CO_A, cc: "AE", dob: D, status: "terminated" },
  { key: "Past", co: CO_A, cc: "AE", dob: D, term: "2027-06-14" }, // termination date already passed
  { key: "Last", co: CO_A, cc: "AE", dob: D, term: "2027-06-15" }, // last working day is today: still celebrated
  { key: "Del", co: CO_A, cc: "AE", dob: D, deleted: true },
  { key: "NoDob", co: CO_A, cc: "AE", dob: null },
  { key: "Tom", co: CO_A, cc: "AE", dob: "1990-06-16" }, // tomorrow
  { key: "Yes", co: CO_A, cc: "AE", dob: "1990-06-14" }, // yesterday
  { key: "Max", co: CO_A, cc: "AE", dob: "1990-01-01" }, // viewer: a manager (ordinary)
  { key: "Hana", co: CO_A, cc: "AE", dob: "1990-01-02" }, // HR Admin viewer
  { key: "Fin", co: CO_A, cc: "AE", dob: "1990-01-03" }, // Finance viewer
  { key: "Sys", co: CO_A, cc: "AE", dob: "1990-01-04" }, // linked System Administrator viewer
  { key: "CeoA", co: CO_A, cc: "AE", dob: "1990-01-05" }, // CEO scoped to company A
  { key: "CeoPL", co: CO_A, cc: "PL", dob: "1990-01-06" }, // CEO scoped to country PL
  { key: "CeoAE", co: CO_A, cc: "AE", dob: "1990-01-07" }, // CEO scoped to country AE
  { key: "CtoSA", co: CO_A, cc: "SA", dob: "1990-01-08" }, // CTO scoped to country SA
  { key: "CeoGlobal", co: CO_A, cc: "AE", dob: "1990-01-09" }, // CEO, no scope
  { key: "Ex", co: CO_A, cc: "AE", dob: "1990-01-10" }, // used to be CEO (revoked), now an ordinary employee
  { key: "PlWorker", co: CO_A, cc: "PL", dob: "1990-01-11" }, // ordinary Polish viewer
  { key: "SaWorker", co: CO_A, cc: "SA", dob: "1990-01-12" }, // ordinary Saudi viewer
  { key: "Left", co: CO_A, cc: "AE", dob: "1990-01-13", status: "terminated" }, // terminated viewer
  { key: "Inact", co: CO_A, cc: "AE", dob: "1990-01-14" }, // deactivated account
];
const idx = Object.fromEntries(people.map((p, i) => [p.key, i + 1]));
const uid = (k: string) => U(idx[k]!);
// users that have NO employee record
const U_SYS_UNLINKED = U(900), U_CEO_UNLINKED = U(901), U_PLAIN_UNLINKED = U(902), U_CEO_REVOKED_UNLINKED = U(903);

const names = people.filter((p) => p.dob).map((p) => `${p.key} Fict`);
const ROLES: [string, string, string | null, string | null, boolean][] = [ // user key, role, company, country, revoked
  ["Hana", "hr_admin", CO_A, null, false], ["Fin", "finance", CO_A, null, false], ["Sys", "sys_admin", null, null, false],
  ["CeoA", "ceo", CO_A, null, false], ["CeoPL", "ceo", CO_A, "PL", false], ["CeoAE", "ceo", CO_A, "AE", false], ["CtoSA", "cto", CO_A, "SA", false], ["CeoGlobal", "ceo", null, null, false],
  ["Ex", "ceo", CO_A, null, true], ["Max", "line_manager", CO_A, null, false],
];

describe("birthdays_today / birthdays_upcoming", () => {
  const db = new RlsTestDatabase();
  beforeAll(async () => {
    await db.setup();
    const emp = people.map((p, i) => `('${E(i + 1)}', '${U(i + 1)}', 'BD-${String(i + 1).padStart(3, "0")}', '${p.co}', '${p.cc}', '${p.key}', 'Fict', '2020-01-01', ${p.dob ? `'${p.dob}'` : "null"}, '${p.status ?? "active"}', ${p.term ? `'${p.term}'` : "null"}, ${p.deleted ? "now()" : "null"})`).join(",");
    await db.seed(`
      insert into companies (id, legal_name, country_code, default_currency) values ('${CO_A}', 'Bday A', 'AE', 'AED'), ('${CO_B}', 'Bday B', 'AE', 'AED');
      insert into auth.users (id, email) values ${[...people.map((_, i) => U(i + 1)), U_SYS_UNLINKED, U_CEO_UNLINKED, U_PLAIN_UNLINKED, U_CEO_REVOKED_UNLINKED].map((u, i) => `('${u}', 'bd${i}@example.invalid')`).join(",")};
      insert into employees (id, user_id, employee_number, company_id, country_code, first_name, last_name, hire_date, date_of_birth, employment_status, termination_date, deleted_at) values ${emp};
      update profiles set is_active = false, account_status = 'deactivated' where id = '${uid("Inact")}';
      insert into user_roles (user_id, role, company_id, country_code, revoked_at) values
        ${ROLES.map(([k, r, c, cc, rev]) => `('${uid(k)}', '${r}', ${c ? `'${c}'` : "null"}, ${cc ? `'${cc}'` : "null"}, ${rev ? "now()" : "null"})`).join(",")},
        ('${U_SYS_UNLINKED}', 'sys_admin', null, null, null), ('${U_CEO_UNLINKED}', 'ceo', null, null, null), ('${U_CEO_REVOKED_UNLINKED}', 'ceo', null, null, now()),
        ('${uid("Inact")}', 'ceo', null, null, null);
    `);
  }, 90_000);
  afterAll(async () => { await db.teardown(); });

  const NOON = "2027-06-15T10:00:00Z"; // 14:00 Dubai, 13:00 Riyadh, 12:00 Warsaw: the same date everywhere
  const today = async (user: string, at = NOON) => (await db.seed(`select kind, display_name, given_name, country_code from _birthdays_today_for('${user}', '${at}')`)).rows as { kind: string; display_name: string; given_name: string | null; country_code: string }[];
  const colleagues = async (user: string, at = NOON) => (await today(user, at)).filter((r) => r.kind === "colleague").map((r) => r.display_name).sort();
  const everyone = (...keys: string[]) => keys.map((k) => `${k} Fict`).sort();
  // the exact set expected AND every other celebrating fixture name absent
  const expectSet = async (label: string, user: string, expected: string[], at = NOON) => {
    const got = await colleagues(user, at);
    expect(got, label).toEqual(expected.slice().sort());
    for (const n of names) if (!expected.includes(n)) expect(got, `${label}: ${n} must be absent`).not.toContain(n);
  };

  // celebrating on 15 June 2027 and eligible: Eve (self for her), Una, Leo, Bea, Sami, Pola, BPola, Last. Not eligible: Gone, Past, Del, NoDob, Tom, Yes.
  const ELIGIBLE = ["Una", "Leo", "Bea", "Sami", "Pola", "BPola", "Last", "Eve"];

  describe("ordinary viewers: their own company AND country only", () => {
    it("an ordinary UAE employee sees the local colleagues outside their normal row scope, never themself, other-company, other-country, former, deleted or empty-date people", async () => {
      await expectSet("Eve", uid("Eve"), everyone("Una", "Leo", "Last"));
      const me = (await today(uid("Eve"))).filter((r) => r.kind === "self");
      expect(me).toEqual([{ kind: "self", display_name: "Eve Fict", given_name: "Eve", country_code: "AE" }]);
    });
    it("a UAE manager sees the same local colleagues, outside their reports", async () => {
      await expectSet("Max", uid("Max"), everyone("Eve", "Una", "Leo", "Last"));
      expect((await today(uid("Max"))).filter((r) => r.kind === "self")).toEqual([]);
    });
    it("HR Admin, Finance and a linked System Administrator get the local notice only (no title widens it)", async () => {
      for (const k of ["Hana", "Fin", "Sys"]) await expectSet(k, uid(k), everyone("Eve", "Una", "Leo", "Last"));
    });
    it("same country different company, and same company different country, are negatives; Poland and Saudi are served to their own people in both directions", async () => {
      await expectSet("PlWorker", uid("PlWorker"), everyone("Pola"));
      await expectSet("SaWorker", uid("SaWorker"), everyone("Sami"));
      expect(await colleagues(uid("Eve"))).not.toContain("Bea Fict");
      expect(await colleagues(uid("Eve"))).not.toContain("Sami Fict");
      expect(await colleagues(uid("PlWorker"))).not.toContain("BPola Fict");
    });
    it("an unlinked ordinary viewer, an unlinked System Administrator, a terminated viewer, a deactivated account and an anonymous caller get nothing (never a fallback to all regions)", async () => {
      for (const u of [U_PLAIN_UNLINKED, U_SYS_UNLINKED, uid("Left"), U_CEO_REVOKED_UNLINKED]) expect(await today(u), u).toEqual([]);
      expect(await today(uid("Inact")), "deactivated executive").toEqual([]);
      expect(await db.asUser(null, (q) => q("select * from birthdays_today()")).then(() => "answered", (e: { code?: string }) => e.code)).toBe("42501");
    });
  });

  describe("CEO and CTO: every region, by active role, whatever the scope", () => {
    const ALL = everyone("Eve", "Una", "Leo", "Bea", "Sami", "Pola", "BPola", "Last");
    it("a company-scoped, a UAE-only, a Poland-only, a CTO scoped to Saudi and an unscoped executive each see every region with the right country on each name", async () => {
      for (const k of ["CeoA", "CeoAE", "CeoPL", "CtoSA", "CeoGlobal"]) {
        await expectSet(k, uid(k), ALL);
        const rows = (await today(uid(k))).filter((r) => r.kind === "colleague");
        const byName = Object.fromEntries(rows.map((r) => [r.display_name, r.country_code]));
        expect(byName).toMatchObject({ "Una Fict": "AE", "Sami Fict": "SA", "Pola Fict": "PL", "BPola Fict": "PL" });
      }
    });
    it("an executive with no employee link is served by the verified active role alone", async () => {
      await expectSet("unlinked CEO", U_CEO_UNLINKED, ALL);
    });
    it("a revoked executive role removes the worldwide exception: the person is served only as the ordinary employee they still are", async () => {
      await expectSet("Ex", uid("Ex"), everyone("Eve", "Una", "Leo", "Last"));
      expect(await today(U_CEO_REVOKED_UNLINKED)).toEqual([]);
    });
    it("the executive's own birthday is the personal greeting (self row), not a team notice", async () => {
      await db.seed(`update employees set date_of_birth = '1990-06-15' where id = '${E(idx.CeoGlobal!)}'`);
      const rows = await today(uid("CeoGlobal"));
      expect(rows.filter((r) => r.kind === "self").map((r) => r.display_name)).toEqual(["CeoGlobal Fict"]);
      expect(rows.filter((r) => r.kind === "colleague").map((r) => r.display_name)).not.toContain("CeoGlobal Fict");
      await db.seed(`update employees set date_of_birth = '1990-01-09' where id = '${E(idx.CeoGlobal!)}'`);
    });
  });

  describe("the celebrant's own local date (a fixed clock across Dubai, Riyadh and Warsaw)", () => {
    // 2027-02-28 20:30Z = Dubai 00:30 on 1 March, Riyadh 23:30 on 28 February, Warsaw 21:30 on 28 February
    const MID = "2027-02-28T20:30:00Z";
    beforeAll(async () => {
      await db.seed(`
        insert into employees (id, user_id, employee_number, company_id, country_code, first_name, last_name, hire_date, date_of_birth) values
          ('${E(101)}', null, 'CL-101', '${CO_A}', 'AE', 'AeMar1', 'Fict', '2020-01-01', '1990-03-01'),
          ('${E(102)}', null, 'CL-102', '${CO_A}', 'AE', 'AeFeb28', 'Fict', '2020-01-01', '1990-02-28'),
          ('${E(103)}', null, 'CL-103', '${CO_A}', 'SA', 'SaMar1', 'Fict', '2020-01-01', '1990-03-01'),
          ('${E(104)}', null, 'CL-104', '${CO_A}', 'SA', 'SaFeb28', 'Fict', '2020-01-01', '1990-02-28'),
          ('${E(105)}', null, 'CL-105', '${CO_A}', 'PL', 'PlMar1', 'Fict', '2020-01-01', '1990-03-01'),
          ('${E(106)}', null, 'CL-106', '${CO_A}', 'PL', 'PlFeb28', 'Fict', '2020-01-01', '1990-02-28'),
          ('${E(107)}', null, 'CL-107', '${CO_A}', 'AE', 'AeLeap', 'Fict', '2020-01-01', '2000-02-29'),
          ('${E(108)}', null, 'CL-108', '${CO_A}', 'PL', 'PlLeap', 'Fict', '2020-01-01', '2000-02-29');`);
    });
    const only = async (at: string) => (await colleagues(uid("CeoGlobal"), at)).filter((n) => /^(Ae|Sa|Pl)/.test(n));
    it("at the midnight boundary each country is on its own date: Dubai is already 1 March, Riyadh and Warsaw are still 28 February", async () => {
      expect(await only(MID)).toEqual(["AeMar1 Fict", "PlFeb28 Fict", "PlLeap Fict", "SaFeb28 Fict"]); // not AeFeb28, AeLeap, SaMar1, SaLeap, PlMar1
    });
    it("29 February is celebrated on 28 February in a common year (and only there), and on 29 February in a leap year", async () => {
      const common = await only("2027-02-28T10:00:00Z");
      expect(common).toEqual(expect.arrayContaining(["AeLeap Fict", "PlLeap Fict"]));
      expect(await only("2027-03-01T10:00:00Z")).not.toEqual(expect.arrayContaining(["AeLeap Fict"]));
      expect(await only("2028-02-29T10:00:00Z")).toEqual(expect.arrayContaining(["AeLeap Fict", "PlLeap Fict"]));
      expect(await only("2028-02-28T10:00:00Z")).not.toEqual(expect.arrayContaining(["AeLeap Fict"]));
      expect(await only("2028-03-01T10:00:00Z")).not.toEqual(expect.arrayContaining(["AeLeap Fict"]));
    });
    it("yesterday and tomorrow are never announced, and a termination date of today still celebrates while yesterday's does not", async () => {
      const day = await colleagues(uid("CeoGlobal"), NOON);
      expect(day).not.toContain("Tom Fict"); expect(day).not.toContain("Yes Fict");
      expect(day).toContain("Last Fict"); expect(day).not.toContain("Past Fict");
      expect(await colleagues(uid("CeoGlobal"), "2027-06-16T10:00:00Z")).toContain("Tom Fict");
      expect(await colleagues(uid("CeoGlobal"), "2027-06-14T10:00:00Z")).toContain("Yes Fict");
    });
    it("a former employee is not announced today and not announced tomorrow either (advance card)", async () => {
      const up = (await db.seed(`select display_name from _birthdays_upcoming_for('${uid("Hana")}', '2027-06-14T10:00:00Z')`)).rows.map((r: { display_name: string }) => r.display_name);
      expect(up).not.toContain("Gone Fict"); expect(up).not.toContain("Past Fict"); expect(up).not.toContain("Del Fict"); expect(up).not.toContain("NoDob Fict");
    });
  });

  describe("upcoming birthdays (days 1 to 3): the same authorised audience as before, without the date of birth", () => {
    const up = async (user: string, at: string) => (await db.seed(`select employee_id, display_name, country_code, days_until from _birthdays_upcoming_for('${user}', '${at}') order by days_until, display_name`)).rows as { employee_id: string; display_name: string; country_code: string; days_until: number }[];
    const ON_12 = "2027-06-12T10:00:00Z"; // 15 June is 3 days away
    it("HR Admin, CEO and CTO of the company get days 1 to 3 for that company's people only; today (day 0) and day 4 are not listed", async () => {
      for (const k of ["Hana", "CeoA"]) {
        const r = await up(uid(k), ON_12);
        expect(r.every((x) => x.days_until >= 1 && x.days_until <= 3)).toBe(true);
        expect(r.map((x) => x.display_name)).toContain("Una Fict");
        expect(r.map((x) => x.display_name)).not.toContain("Bea Fict"); // other company
        expect(r.find((x) => x.display_name === "Una Fict")!.days_until).toBe(3);
      }
      expect((await up(uid("Hana"), "2027-06-15T10:00:00Z")).map((x) => x.display_name)).not.toContain("Una Fict"); // day 0 belongs to the Today notice
      expect((await up(uid("Hana"), "2027-06-11T10:00:00Z")).map((x) => x.display_name)).not.toContain("Una Fict"); // day 4
      const tomorrow = await up(uid("Hana"), "2027-06-14T10:00:00Z");
      expect(tomorrow.find((x) => x.display_name === "Tom Fict")!.days_until).toBe(2);
      expect((await up(uid("Hana"), "2027-06-15T10:00:00Z")).find((x) => x.display_name === "Tom Fict")!.days_until).toBe(1);
    });
    it("everybody else gets nothing: ordinary employee, manager, Finance, System Administrator, a country-scoped executive (no broadening), an unlinked or deactivated viewer", async () => {
      for (const k of ["Eve", "Max", "Fin", "Sys", "CeoPL", "CeoAE", "CtoSA", "PlWorker", "Left"]) expect(await up(uid(k), ON_12), k).toEqual([]);
      for (const u of [U_SYS_UNLINKED, U_PLAIN_UNLINKED]) expect(await up(u, ON_12)).toEqual([]);
      expect(await up(uid("Inact"), ON_12)).toEqual([]);
    });
    it("an unscoped executive sees every company; a revoked executive sees nothing", async () => {
      expect((await up(uid("CeoGlobal"), ON_12)).map((x) => x.display_name)).toEqual(expect.arrayContaining(["Una Fict", "Bea Fict"]));
      expect(await up(uid("Ex"), ON_12)).toEqual([]);
    });
  });

  describe("the public interface", () => {
    it("takes no argument and returns no date, year, age, contact or (for today) identifier", async () => {
      const r = await db.seed(`select proname, pronargs from pg_proc where pronamespace = 'public'::regnamespace and proname in ('birthdays_today', 'birthdays_upcoming')`);
      for (const row of r.rows) expect(row.pronargs).toBe(0);
      const cols = (await db.seed(`select proname, pg_get_function_result(oid) as res from pg_proc where pronamespace = 'public'::regnamespace and proname in ('birthdays_today', 'birthdays_upcoming') order by 1`)).rows;
      const text = JSON.stringify(cols.map((c: { res: string }) => c.res));
      for (const bad of ["date_of_birth", "birth_", "age", "email", "phone", "company_id"]) expect(text).not.toContain(bad);
      expect(String(cols.find((c: { proname: string }) => c.proname === "birthdays_today").res)).not.toContain("id");
    });
    it("called as a signed-in user it derives the viewer from the session (real clock)", async () => {
      // The real clock decides the day, so every fixture birthday is placed relative to it: Una on the current Dubai date, everyone else half a year away (so no other fixture
      // person, whatever their fixed date above, can be celebrating in any of the three countries). 1996 is a leap year, so 29 February is a valid month and day.
      const original = (await db.seed("select id, date_of_birth::text as d from employees where date_of_birth is not null")).rows as { id: string; d: string }[];
      const dubaiToday = async () => (await db.seed("select (now() at time zone 'Asia/Dubai')::date::text as d")).rows[0].d as string;
      let day: string, mine: unknown[], other: unknown[];
      try {
        do { // repeated only if Dubai's date changed while the calls were being made
          day = await dubaiToday();
          await db.seed(`update employees set date_of_birth = make_date(1996, extract(month from x.d)::int, extract(day from x.d)::int)
            from (select id as eid, '${day}'::date + case when id = '${E(idx.Una!)}' then 0 else 180 end as d from employees) x
            where id = x.eid and date_of_birth is not null`);
          mine = await db.asUser(uid("Eve"), (q) => q("select kind, display_name from birthdays_today()")).then((r) => r.rows);
          // a different signed-in person gets their own answer from the same call, and an unrelated person (other country) gets theirs
          other = await db.asUser(uid("PlWorker"), (q) => q("select display_name from birthdays_today()")).then((r) => r.rows);
        } while ((await dubaiToday()) !== day);
      } finally {
        for (const o of original) await db.seed(`update employees set date_of_birth = '${o.d}' where id = '${o.id}'`);
      }
      expect(mine).toEqual([{ kind: "colleague", display_name: "Una Fict" }]);
      expect(other).toEqual([]);
      // the checked private reader and the notice are separate doors: the notice never returns a private value
      const keys = Object.keys((await db.asUser(uid("Eve"), (q) => q("select * from birthdays_today()"))).fields.reduce((a: Record<string, number>, f) => ({ ...a, [f.name]: 1 }), {} as Record<string, number>));
      expect(keys.sort()).toEqual(["country_code", "display_name", "given_name", "kind"]);
    });
  });
});
