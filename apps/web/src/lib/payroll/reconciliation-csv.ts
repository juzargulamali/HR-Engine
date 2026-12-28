import { csvDocument, csvNumber, csvText } from "@/lib/csv";
import { basisLines, noteWords, OUTCOME_WORDS, reasonWords, type InclusionBasis } from "./inclusion-reasons";

// The reconciliation file of ONE approved (or sent) payroll run, built from what payroll_reconciliation_export() returned.
// It is for checking the run against other records. It is not a bank file and it does not show that anyone was paid.

export interface ReconciliationExport {
  file_format: string;
  version: number;
  exported_at: string;
  exported_by: string | null;
  company: string | null;
  run: {
    id: string; period_month: number; period_year: number; state: "approved" | "sent";
    prepared_by: string | null; prepared_at: string | null;
    /** Payroll roles (row 96 B10): who submitted the run to Finance, and who marked it as sent. Absent on a file from before they were kept. */
    submitted_by?: string | null; submitted_at?: string | null;
    marked_sent_by?: string | null;
    finance_approver: string | null; finance_approved_at: string | null;
    executive_authoriser: string | null; authorised_at: string | null;
    marked_sent_at: string | null;
  };
  rows: ReconciliationRow[];
}

export interface ReconciliationRow {
  employee_number: string | null;
  employee_name: string | null;
  line_type: string | null;
  description: string | null;
  amount: number | string | null;
  currency: string | null;
  quantity_days: number | string | null;
  entered_by_hand: boolean | null;
  entered_by: string | null;
  /** Where the line came from, in words, when it has a source (an approved claim, a leave record, a leave pay difference carried from an earlier period). */
  source?: string | null;
  /** For a carried leave pay difference: the period it belongs to (YYYY-MM) and the leave request it came from. */
  original_period?: string | null;
  source_request?: string | null;
  outcome: string;
  reason_codes: string[];
  notes: string[];
  basis: InclusionBasis;
  review_decision: string | null;
  review_reason: string | null;
  review_decided_by: string | null;
  review_decided_at: string | null;
}

const LINE_TYPE: Record<string, string> = {
  basic_salary: "Basic salary", stipend: "Stipend", other_allowance: "Other allowance", reimbursement: "Reimbursement", leave_encashment: "Leave encashment (days, not money)", bonus: "Bonus", deduction: "Deduction",
};

export const RECONCILIATION_HEADER = [
  "Company", "Period", "Run status", "Export version", "Exported at", "Exported by",
  "Prepared by (HR)", "Prepared at", "Submitted to Finance by", "Submitted at", "Finance check by", "Finance check at", "Final approval by (CEO or CTO)", "Approved at", "Marked as sent by", "Marked as sent at (not proof of payment)",
  "Employee number", "Employee name", "Line type", "Description", "Amount", "Currency", "Leave days (not money)", "Entered by hand", "Entered by", "Source", "Original period", "Source request",
  "Included or excluded", "Reason", "Note", "Basis (full monthly figures; nothing is prorated)", "Finance review decision", "Finance review reason", "Finance review by", "Finance review at",
] as const;

const NOT_RECORDED = "Not recorded";

export function isReconciliationExport(value: unknown): value is ReconciliationExport {
  const v = value as Partial<ReconciliationExport> | null;
  return !!v && typeof v === "object" && typeof v.version === "number" && !!v.run && Array.isArray(v.rows);
}

/** The CSV text. Every text cell is neutralised against spreadsheet formulas; amounts are plain numbers; a currency is on every money line. */
export function buildReconciliationCsv(file: ReconciliationExport): string {
  const r = file.run;
  const period = `${r.period_year}-${String(r.period_month).padStart(2, "0")}`;
  const runCells = [
    csvText(file.company ?? NOT_RECORDED), csvText(period), csvText(r.state === "sent" ? "Sent (not proof of payment)" : "Approved"), csvNumber(file.version, 0), csvText(file.exported_at), csvText(file.exported_by ?? NOT_RECORDED),
    csvText(r.prepared_by ?? NOT_RECORDED), csvText(r.prepared_at ?? ""), csvText(r.submitted_by ?? NOT_RECORDED), csvText(r.submitted_at ?? ""),
    csvText(r.finance_approver ?? NOT_RECORDED), csvText(r.finance_approved_at ?? ""),
    csvText(r.executive_authoriser ?? NOT_RECORDED), csvText(r.authorised_at ?? ""),
    // Nobody is named for a run that was never marked as sent; a sent run with no person recorded says so.
    csvText(r.marked_sent_at ? r.marked_sent_by ?? NOT_RECORDED : ""), csvText(r.marked_sent_at ?? ""),
  ];
  const rows = file.rows.map((row) => [
    ...runCells,
    csvText(row.employee_number ?? ""), csvText(row.employee_name ?? ""),
    csvText(row.line_type ? LINE_TYPE[row.line_type] ?? row.line_type.replace(/_/g, " ") : ""), csvText(row.description ?? ""),
    csvNumber(row.amount), csvText(row.amount === null || row.amount === undefined ? "" : row.currency ?? ""), csvNumber(row.quantity_days),
    csvText(row.entered_by_hand === null || row.entered_by_hand === undefined ? "" : row.entered_by_hand ? "Yes" : "No"), csvText(row.entered_by ?? ""),
    csvText(row.source ?? ""), csvText(row.original_period ?? ""), csvText(row.source_request ?? ""),
    csvText(OUTCOME_WORDS[row.outcome] ?? row.outcome), csvText(reasonWords(row.reason_codes)), csvText(noteWords(row.notes)), csvText(basisLines(row.basis).join(". ")),
    csvText(row.review_decision === "pay_amount" ? "Amount set by Finance" : row.review_decision === "no_salary_line" ? "No salary line on this run" : ""),
    csvText(row.review_reason ?? ""), csvText(row.review_decided_by ?? ""), csvText(row.review_decided_at ?? ""),
  ]);
  return csvDocument([RECONCILIATION_HEADER.map((h) => csvText(h)), ...rows]);
}

/** payroll-reconciliation-<period>-v<version>.csv: the version is in the name so two downloads are never confused. */
export function reconciliationFileName(file: ReconciliationExport): string {
  return `payroll-reconciliation-${file.run.period_year}-${String(file.run.period_month).padStart(2, "0")}-v${file.version}.csv`;
}
