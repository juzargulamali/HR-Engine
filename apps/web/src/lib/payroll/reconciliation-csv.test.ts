import { describe, expect, it } from "vitest";
import { buildReconciliationCsv, isReconciliationExport, RECONCILIATION_HEADER, reconciliationFileName, type ReconciliationExport, type ReconciliationRow } from "./reconciliation-csv";
import { basisLines } from "./inclusion-reasons";

const row = (over: Partial<ReconciliationRow>): ReconciliationRow => ({
  employee_number: "F-001", employee_name: "Fictional Person", line_type: "basic_salary", description: null, amount: 5000, currency: "AED", quantity_days: null,
  entered_by_hand: false, entered_by: "Fictional Finance", outcome: "included", reason_codes: ["in_force_whole_period"], notes: [],
  basis: { period_start: "2030-02-01", period_end: "2030-02-28", hire_date: "2024-01-01", pay: { effective_from: "2024-01-01", basic_salary: 5000, currency: "AED" } },
  review_decision: null, review_reason: null, review_decided_by: null, review_decided_at: null, ...over,
});
const file = (rows: ReconciliationRow[], over: Partial<ReconciliationExport> = {}): ReconciliationExport => ({
  file_format: "reconciliation-csv-1", version: 3, exported_at: "2030-03-02T08:00:00+00:00", exported_by: "Fictional Finance", company: "Fictional Alder LLC",
  run: { id: "r1", period_month: 2, period_year: 2030, state: "approved", prepared_by: "Fictional Preparer", prepared_at: "2030-03-01T08:00:00+00:00", submitted_by: "Fictional Submitter", submitted_at: "2030-03-01T08:30:00+00:00", finance_approver: "Fictional Approver",
    finance_approved_at: "2030-03-01T09:00:00+00:00", executive_authoriser: "Fictional Chief", authorised_at: "2030-03-01T10:00:00+00:00", marked_sent_at: null },
  rows, ...over,
});
const parse = (csv: string) => csv.trimEnd().split("\r\n");

describe("buildReconciliationCsv", () => {
  it("has the agreed columns, the run's people and times and the version on every row", () => {
    const lines = parse(buildReconciliationCsv(file([row({})])));
    // CHANGED (payroll roles): the people of each step are named for what they did; who submitted and who marked as sent are new columns.
    expect(lines[0]!.startsWith("Company,Period,Run status,Export version,Exported at,Exported by,Prepared by (HR),Prepared at,Submitted to Finance by,Submitted at,Finance check by,Finance check at,Final approval by (CEO or CTO),Approved at,Marked as sent by,Marked as sent at (not proof of payment),")).toBe(true);
    for (const column of ["Employee number", "Employee name", "Line type", "Amount", "Currency", "Included or excluded", "Reason", "Export version", "Prepared by (HR)", "Submitted to Finance by", "Finance check by", "Final approval by (CEO or CTO)", "Marked as sent by", "Source", "Original period", "Source request", "Run status", "Period"]) {
      expect(RECONCILIATION_HEADER).toContain(column);
    }
    expect(new Set(RECONCILIATION_HEADER).size).toBe(RECONCILIATION_HEADER.length);
    expect(lines[1]!.split(",")).toHaveLength(RECONCILIATION_HEADER.length); // this row has no comma inside a cell
    expect(lines[1]).toContain("Fictional Alder LLC,2030-02,Approved,3,2030-03-02T08:00:00+00:00,Fictional Finance,Fictional Preparer,");
    expect(lines[1]).toContain(",Fictional Preparer,2030-03-01T08:00:00+00:00,Fictional Submitter,2030-03-01T08:30:00+00:00,Fictional Approver,2030-03-01T09:00:00+00:00,Fictional Chief,2030-03-01T10:00:00+00:00,,,F-001,"); // not sent: nobody is named as the sender
    expect(lines[1]).toContain(",F-001,Fictional Person,Basic salary,,5000.00,AED,,No,Fictional Finance,,,,Included,Employed and paid on one pay record for the whole period,");
    expect(reconciliationFileName(file([]))).toBe("payroll-reconciliation-2030-02-v3.csv");
  });

  it("neutralises text a spreadsheet would run as a formula, wherever a person could have typed it", () => {
    const csv = buildReconciliationCsv(file([row({ employee_name: "=cmd|' /C calc'!A0", description: "+SUM(1,2)", review_reason: "@import", employee_number: "-7", entered_by: "=1+1" })], { company: "=Evil LLC", exported_by: "+x" }));
    const cells = parse(csv)[1]!;
    for (const bad of [",=cmd", ",+SUM", ",@import", ",-7,", ",=1+1", ",+x,"]) expect(cells).not.toContain(bad);
    expect(cells.startsWith("'=Evil LLC,")).toBe(true);
    expect(cells).toContain(",'=cmd|' /C calc'!A0,");
    expect(cells).toContain("\"'+SUM(1,2)\"");
    expect(cells).toContain("'@import");
    expect(cells).toContain("'-7");
  });

  it("keeps a deduction a negative number, gives each money line its currency, and never adds currencies together", () => {
    const csv = buildReconciliationCsv(file([row({ line_type: "deduction", amount: -50, description: "Fictional deduction" }), row({ employee_name: "Fictional Dollar", amount: 1000, currency: "USD" })]));
    const lines = parse(csv);
    expect(lines[1]).toContain(",Deduction,Fictional deduction,-50.00,AED,");
    expect(lines[2]).toContain(",1000.00,USD,");
    expect(lines).toHaveLength(3); // a header and the two lines: no total row at all
    expect(csv).not.toMatch(/total/i);
  });

  it("lists a person with no line, with the reason and no amount (not zero); leave encashment is days, never money", () => {
    const lines = parse(buildReconciliationCsv(file([
      row({ line_type: null, amount: null, currency: null, entered_by_hand: null, entered_by: null, outcome: "excluded", reason_codes: ["no_pay_record"], notes: ["no_linked_account"], basis: {} }),
      row({ line_type: "leave_encashment", amount: null, currency: null, quantity_days: 3 }),
      row({ line_type: null, amount: null, currency: null, entered_by_hand: null, entered_by: null, outcome: "no_salary_line_after_review", reason_codes: ["on_leave"], review_decision: "no_salary_line", review_reason: "Fictional reason", review_decided_by: "Fictional Finance" }),
    ])));
    expect(lines[1]).toContain(",F-001,Fictional Person,,,,,,,,,,,Not on this run,No pay record,No sign-in account is linked to this employee record,");
    expect(lines[2]).toContain(",\"Leave encashment (days, not money)\",,,,3.00,");
    expect(lines[3]).toContain("No salary line (Finance review),Status is On leave,");
    expect(lines[3]).toContain(",No salary line on this run,Fictional reason,Fictional Finance,");
  });

  it("a sent run says sent is not proof of payment; a missing name is 'Not recorded', never blank approval", () => {
    const f = file([row({})], {});
    f.run.state = "sent"; f.run.marked_sent_at = "2030-03-03T08:00:00+00:00"; f.run.finance_approver = null;
    const line = parse(buildReconciliationCsv(f))[1]!;
    expect(line).toContain("Sent (not proof of payment)");
    expect(line).toContain(",Not recorded,");
    // CHANGED (payroll roles): the person who marked the run as sent is on the file; a sent run from before that was kept says "Not recorded".
    expect(line).toContain(",Not recorded,2030-03-03T08:00:00+00:00,F-001,");
    f.run.marked_sent_by = "Fictional Sender";
    expect(parse(buildReconciliationCsv(f))[1]!).toContain(",Fictional Sender,2030-03-03T08:00:00+00:00,F-001,");
  });

  it("a leave pay difference carried from an earlier period is its own line with its source, original period and request (Q12)", () => {
    const lines = parse(buildReconciliationCsv(file([
      row({ line_type: "bonus", amount: 250, description: "Leave pay difference for 2030-01: Fictional: two days were unpaid", entered_by_hand: true, source: "leave pay difference carried from an earlier period", original_period: "2030-01", source_request: "Sick leave 2030-01-12 to 2030-01-13" }),
      row({ line_type: "deduction", amount: -120.5, description: "Leave pay recovery for 2030-01", entered_by_hand: true, source: "leave pay difference carried from an earlier period", original_period: "2030-01", source_request: "Annual leave 2030-01-20" }),
    ])));
    expect(lines[1]).toContain(",Bonus,Leave pay difference for 2030-01: Fictional: two days were unpaid,250.00,AED,,Yes,Fictional Finance,leave pay difference carried from an earlier period,2030-01,Sick leave 2030-01-12 to 2030-01-13,Included,");
    expect(lines[2]).toContain(",Deduction,Leave pay recovery for 2030-01,-120.50,AED,,Yes,Fictional Finance,leave pay difference carried from an earlier period,2030-01,Annual leave 2030-01-20,Included,");
  });

  it("carries no private field: the builder has no column for personal e-mail, phone, date of birth or bank details", () => {
    const leaked = { ...row({}), personal_email: "private@example.test", phone: "+000-555", date_of_birth: "1990-04-05", bank_iban: "XX00FICTIONAL" } as ReconciliationRow;
    const csv = buildReconciliationCsv(file([leaked]));
    for (const forbidden of ["private@example.test", "+000-555", "1990-04-05", "XX00FICTIONAL"]) expect(csv).not.toContain(forbidden);
    expect(RECONCILIATION_HEADER.join(" ").toLowerCase()).not.toMatch(/e-?mail|phone|birth|iban|bank/);
  });

  it("recognises only a real export answer", () => {
    expect(isReconciliationExport(file([]))).toBe(true);
    expect(isReconciliationExport(null)).toBe(false);
    expect(isReconciliationExport({ rows: [] })).toBe(false);
  });
});

describe("basisLines", () => {
  it("shows the dates and both pay records for a mid-period change, as full monthly figures", () => {
    expect(basisLines({ period_start: "2030-02-01", period_end: "2030-02-28", hire_date: "2024-01-01",
      pay: { effective_from: "2030-02-15", basic_salary: 4500, currency: "AED" }, pay_at_period_start: { effective_from: "2024-01-01", basic_salary: 4000, other_allowance: 300, currency: "AED" } })).toEqual([
      "Period 2030-02-01 to 2030-02-28", "Joined 2024-01-01",
      "Monthly pay at the start of the period: AED 4000.00 plus other allowance 300.00 (from 2024-01-01)",
      "Monthly pay at the end of the period: AED 4500.00 (from 2030-02-15)",
    ]);
    expect(basisLines({ termination_date: "2030-02-20", employment_status: "terminated" })).toEqual(["Left 2030-02-20", "Status now: terminated"]);
    expect(basisLines(null)).toEqual([]);
  });
});
