import { formatAmount } from "../expenses/money";

// The shapes and words shared by the report screen, the print view and the files. All figures and all access decisions come from the database (row 111).

export const REPORTS = {
  directory: "Employee directory",
  leave: "Leave statement",
  recovery: "Recovery statement",
  attendance: "Attendance statement",
  payroll: "Payroll statement",
  reimbursements: "Reimbursements",
  loans: "Loans and advances",
  internship: "Internship report",
  movements: "Employment movements",
  summary: "Monthly management summary",
} as const;
export type ReportKey = keyof typeof REPORTS;
export const isReportKey = (v: unknown): v is ReportKey => typeof v === "string" && Object.prototype.hasOwnProperty.call(REPORTS, v);

export interface Column { key: string; label: string; type: "text" | "date" | "number" | "money" | "days"; sum: boolean }
export type Row = Record<string, string | number | boolean | null> & { _pending?: boolean };
export interface Total { company: string; currency: string | null; pending: boolean; group?: string | null; values: Record<string, number | null> }
export interface ReportData { columns: Column[]; rows: Row[]; total_rows: number; totals: Total[]; refused?: boolean; too_large?: boolean; limit?: number }
export interface ReportOptions {
  reports: { key: ReportKey; download: boolean; limited?: boolean }[] | null;
  people: { id: string; name: string; number: string; company: string }[];
  companies: { id: string; name: string }[];
  departments: { id: string; name: string; company: string }[];
  managers: { id: string; name: string }[];
  own_company: string | null;
}

export const PRESETS = {
  today: "Today", yesterday: "Yesterday", this_week: "This week", last_week: "Last week", this_month: "This month", last_month: "Last month", quarter: "This quarter", year: "This year", custom: "Custom dates",
} as const;
export type Preset = keyof typeof PRESETS;

const iso = (d: Date) => d.toISOString().slice(0, 10);
const day = (s: string) => new Date(`${s}T00:00:00Z`);
const shift = (s: string, days: number) => { const d = day(s); d.setUTCDate(d.getUTCDate() + days); return iso(d); };

/** The dates of a preset, from "today" on the company's own calendar. Weeks start on Monday. Returns null when custom dates are missing or out of order. */
export function periodFor(preset: Preset, today: string, from?: string, to?: string): { from: string; to: string } | null {
  const t = day(today);
  const y = t.getUTCFullYear();
  const m = t.getUTCMonth();
  const monday = shift(today, -((t.getUTCDay() + 6) % 7));
  switch (preset) {
    case "today": return { from: today, to: today };
    case "yesterday": return { from: shift(today, -1), to: shift(today, -1) };
    case "this_week": return { from: monday, to: shift(monday, 6) };
    case "last_week": return { from: shift(monday, -7), to: shift(monday, -1) };
    case "this_month": return { from: iso(new Date(Date.UTC(y, m, 1))), to: iso(new Date(Date.UTC(y, m + 1, 0))) };
    case "last_month": return { from: iso(new Date(Date.UTC(y, m - 1, 1))), to: iso(new Date(Date.UTC(y, m, 0))) };
    case "quarter": { const q = m - (m % 3); return { from: iso(new Date(Date.UTC(y, q, 1))), to: iso(new Date(Date.UTC(y, q + 3, 0))) }; }
    case "year": return { from: `${y}-01-01`, to: `${y}-12-31` };
    case "custom": {
      const ok = (s: string | undefined): s is string => !!s && /^\d{4}-\d{2}-\d{2}$/.test(s) && !Number.isNaN(day(s).getTime());
      return ok(from) && ok(to) && from <= to ? { from, to } : null;
    }
  }
}

/** One cell as words. A figure the system does not hold is said to be unrecorded, never shown as zero. */
export function cellText(column: Column, value: string | number | boolean | null | undefined, currency?: string | null): string {
  if (value === null || value === undefined || value === "") return column.type === "text" || column.type === "date" ? "" : "Not recorded";
  if (column.type === "money") return formatAmount(currency, value as number);
  if (column.type === "days" || column.type === "number") return String(Math.round(Number(value) * 100) / 100);
  return String(value);
}

export function totalLabel(t: Total): string {
  return [t.company, t.currency, t.group].filter(Boolean).join(", ");
}

export interface ReportQuery { report: ReportKey; preset: Preset; from?: string; to?: string; company?: string; department?: string; employee?: string; type?: string; manager?: string; employment?: string; status?: string }
const FILTER_KEYS = ["company", "department", "employee", "type", "manager", "employment", "status"] as const;

export function readQuery(params: Record<string, string | undefined>): ReportQuery {
  const report = isReportKey(params.report) ? params.report : "leave";
  const preset = params.preset && params.preset in PRESETS ? (params.preset as Preset) : "this_month";
  const q: ReportQuery = { report, preset };
  for (const k of ["from", "to", ...FILTER_KEYS] as const) if (params[k]) q[k] = params[k];
  return q;
}
export const filtersOf = (q: ReportQuery): Record<string, string> => Object.fromEntries(FILTER_KEYS.flatMap((k) => (q[k] && q[k] !== "all" || (k === "employment" && q[k]) ? [[k, q[k]!]] : [])));
export const queryString = (q: ReportQuery, extra: Record<string, string | number> = {}) =>
  new URLSearchParams(Object.entries({ ...q, ...extra }).flatMap(([k, v]) => (v === undefined || v === "" ? [] : [[k, String(v)]]))).toString();
