import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { RlsTestDatabase } from "../src/harness";
import { COMPANY_AE, H, createRecoveryFixtures, plusSeconds, type Person } from "../src/recoveryFixtures";

// Fix: 20270123000200_attendance_presence_stale_clear.sql (Part B F10). After HR moves a shift off a local date, the obsolete SELF-CLOCK presence row of the vacated date is
// cleared; manual rows (the vacated date's or the target date's) are never touched. BEFORE = every migration before the fix. Fictional data only.
const FIX = "20270123000200_attendance_presence_stale_clear.sql";
const D1_START = "2027-01-05T08:00:00Z"; // Tuesday 12:00 Dubai
const D2_START = "2027-01-06T08:00:00Z"; // Wednesday 12:00 Dubai

describe.each([
  { label: "BEFORE the fix", before: true },
  { label: "AFTER the fix", before: false },
])("stale self-clock presence after a shift moves ($label)", ({ before }) => {
  const db = new RlsTestDatabase();
  const fx = createRecoveryFixtures(db);
  const { setClock, newPerson, seedSessions } = fx;
  let hr: Person;

  beforeAll(async () => {
    if (before) await db.setupBefore(FIX);
    else await db.setup();
    await fx.setupDatabase();
    hr = await newPerson(COMPANY_AE, "AE", ["hr_admin"]);
  }, 90_000);
  afterAll(async () => {
    await db.teardown();
  });

  const sync = (p: Person, d: string) => db.seed(`select sync_attendance_presence_for_day('${p.employeeId}'::uuid, '${d}'::date)`);
  const record = async (p: Person, d: string) =>
    (await db.seed(`select status, work_mode, hours_worked::float8 as hours, source, presence_conflict from attendance_records where employee_id = '${p.employeeId}' and work_date = '${d}'`)).rows[0] as
      | { status: string; work_mode: string | null; hours: number | null; source: string; presence_conflict: string | null }
      | undefined;

  async function shift() {
    const person = await newPerson(COMPANY_AE, "AE");
    await setClock(plusSeconds(D2_START, 60 * H));
    await seedSessions(person, [{ start: D1_START, end: plusSeconds(D1_START, 1.5 * H), mode: "office" }]);
    await sync(person, "2027-01-05");
    const { rows } = await db.seed(`select id from attendance_sessions where employee_id = '${person.employeeId}'`);
    return { person, sessionId: rows[0].id as string };
  }
  const move = (sessionId: string) =>
    db.asUserCommit(hr.userId, async (q) => q("select hr_correct_attendance_session($1, $2, $3, 'Fictional: clocked on the wrong day')", [sessionId, D2_START, plusSeconds(D2_START, 1.5 * H)]));

  // Round A decision 3 (row 114): moving a shift can lose paid time, so it is now held (hr_attendance_hold.rls.test.ts). The presence cleanup after an applied
  // move is unchanged and is proved here with that switch off.
  beforeAll(async () => { if (!before) await db.seed(`insert into hr_integrity_switches (key, enabled, note) values ('correction_employee_review', false, 'test: earlier rule') on conflict (key) do update set enabled = false`); });

  it("the Part B case: the self-clock row of the vacated date is cleared (before: it stays present / self_clock / 1.5 h)", async () => {
    const { person, sessionId } = await shift();
    expect(await record(person, "2027-01-05")).toMatchObject({ status: "present", source: "self_clock", hours: 1.5 });
    await move(sessionId);
    const old = await record(person, "2027-01-05");
    if (before) {
      expect(old).toMatchObject({ status: "present", source: "self_clock", hours: 1.5 });
    } else {
      expect(old).toMatchObject({ status: "not_recorded", work_mode: null, hours: null, presence_conflict: null });
    }
    expect(await record(person, "2027-01-06")).toMatchObject({ status: "present", source: "self_clock", hours: 1.5 }); // the new date is shown present
  });

  it.skipIf(before)("guard: a MANUAL entry on the vacated date is never touched", async () => {
    const { person, sessionId } = await shift();
    await db.seed(`update attendance_records set status = 'leave', source = 'manual', hours_worked = null, work_mode = null where employee_id = '${person.employeeId}' and work_date = '2027-01-05'`);
    await move(sessionId);
    expect(await record(person, "2027-01-05")).toMatchObject({ status: "leave", source: "manual", hours: null });
  });

  it.skipIf(before)("guard: a MANUAL entry on the target date keeps its status, source and hours (only the existing conflict marker appears)", async () => {
    const { person, sessionId } = await shift();
    await db.seed(`insert into attendance_records (employee_id, work_date, status, work_mode, hours_worked, source) values ('${person.employeeId}', '2027-01-06', 'absent', null, null, 'manual')`);
    await move(sessionId);
    expect(await record(person, "2027-01-06")).toMatchObject({ status: "absent", source: "manual", hours: null });
    expect((await record(person, "2027-01-06"))!.presence_conflict).toMatch(/Not overwritten/);
    expect(await record(person, "2027-01-05")).toMatchObject({ status: "not_recorded" });
  });

  it.skipIf(before)("guard: another segment still on the date keeps the date present, and a day with no row creates none", async () => {
    const person = await newPerson(COMPANY_AE, "AE");
    await seedSessions(person, [
      { start: D1_START, end: plusSeconds(D1_START, 1 * H), mode: "office" },
      { start: plusSeconds(D1_START, 3 * H), end: plusSeconds(D1_START, 5 * H), mode: "office" },
    ]);
    await sync(person, "2027-01-05");
    await db.seed(`delete from attendance_segments where employee_id = '${person.employeeId}' and segment_start = '${D1_START}'`);
    await sync(person, "2027-01-05");
    expect(await record(person, "2027-01-05")).toMatchObject({ status: "present", source: "self_clock", hours: 2 });
    await sync(person, "2027-02-03");
    expect(await record(person, "2027-02-03")).toBeUndefined();
  });
});
