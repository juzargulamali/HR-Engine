/**
 * Spreadsheet rows to expense rows. Pure: nothing here reads the database or trusts the file. Every value stays text until it is checked, and a value that
 * could mean two things (03/04/2026) is reported, never guessed.
 */
export const FIELDS = [
  ["date", "Date", ["date", "expense date", "invoice date", "receipt date"]],
  ["amount", "Amount", ["amount", "total", "value", "gross"]],
  ["currency", "Currency", ["currency", "ccy", "curr"]],
  ["purpose", "Purpose", ["purpose", "description", "details", "what for"]],
  ["category", "Category", ["category", "type"]],
  ["job", "Job (code or name, or Internal)", ["job", "project", "project code", "job code", "cost centre"]],
  ["paidBy", "Paid by", ["paid by", "payment method", "payer"]],
  ["person", "Person (name or employee number)", ["person", "employee", "claimant", "name", "employee number"]],
  ["receipt", "Receipt file name", ["receipt", "receipt file", "file", "file name", "attachment"]],
] as const;
export type Field = (typeof FIELDS)[number][0];
export type Mapping = Partial<Record<Field, number>>;
export type DateOrder = "dmy" | "mdy" | "";
export type ImportRow = {
  key: string; source: number; date: string; amount: string; currency: string; purpose: string; category: string; job: string; projectId: string; kind: "project" | "internal";
  paidBy: "employee" | "company_card" | "company_bill" | "advance"; employeeId: string; receipt: string; reason: string; duplicateReason: string; include: boolean; problem: string;
};
export type Shared = { kind: "project" | "internal"; projectId: string; currency: string; category: string; paidBy: ImportRow["paidBy"]; employeeId: string };
export type Job = { project_id: string; reference: string; name: string };
export type Person = { employee_id: string; name: string; employee_number: string };

const norm = (s: string) => s.trim().replace(/\s+/g, " ").toLowerCase();

export function guessMapping(headers: string[]): Mapping {
  const map: Mapping = {};
  const used = new Set<number>();
  for (const [field, , names] of FIELDS) {
    const i = headers.findIndex((h, n) => !used.has(n) && (names as readonly string[]).includes(norm(h)));
    if (i >= 0) { map[field] = i; used.add(i); }
  }
  return map;
}

const iso = (y: number, m: number, d: number) => {
  const t = new Date(Date.UTC(y, m - 1, d));
  return t.getUTCFullYear() === y && t.getUTCMonth() === m - 1 && t.getUTCDate() === d ? t.toISOString().slice(0, 10) : null;
};

export function readDate(text: string, order: DateOrder): { date: string; problem: string } {
  const t = text.trim();
  if (!t) return { date: "", problem: "No date." };
  let m = /^(\d{4})-(\d{1,2})-(\d{1,2})/.exec(t);
  if (m) { const d = iso(+m[1]!, +m[2]!, +m[3]!); return d ? { date: d, problem: "" } : { date: "", problem: `“${t}” is not a real date.` }; }
  m = /^(\d{1,2})[/.-](\d{1,2})[/.-](\d{4})$/.exec(t);
  if (m) {
    const [a, b, y] = [+m[1]!, +m[2]!, +m[3]!];
    if (a <= 12 && b <= 12 && a !== b && !order) return { date: "", problem: `“${t}” could be two different days. Choose the date order above, or type the date.` };
    const dayFirst = order ? order === "dmy" : a > 12 || a === b;
    const d = dayFirst ? iso(y, b, a) : iso(y, a, b);
    return d ? { date: d, problem: "" } : { date: "", problem: `“${t}” is not a real date.` };
  }
  return { date: "", problem: `“${t}” is not a date this can read. Use YYYY-MM-DD.` };
}

/** Accepts 1234.5 and 1,234.50; anything that could be read two ways is refused. */
export function readAmount(text: string): { amount: string; problem: string } {
  const t = text.trim().replace(/\s/g, "");
  if (!t) return { amount: "", problem: "No amount. A formula with no stored value reads as empty." };
  if (!/^(\d+|\d{1,3}(,\d{3})+)(\.\d{1,3})?$/.test(t)) return { amount: "", problem: `“${text.trim()}” is not a clear amount. Use numbers like 1234.50.` };
  const n = Number(t.replace(/,/g, ""));
  return n > 0 ? { amount: String(n), problem: "" } : { amount: "", problem: "Amount must be greater than zero." };
}

export function matchOne<T>(list: readonly T[], text: string, names: (x: T) => string[]): T | "ambiguous" | null {
  const t = norm(text);
  const exact = list.filter((x) => names(x).some((n) => norm(n) === t));
  return exact.length === 1 ? exact[0]! : exact.length > 1 ? "ambiguous" : null;
}

const PAID: Record<string, ImportRow["paidBy"]> = { "": "employee", employee: "employee", me: "employee", own: "employee", cash: "employee", "company card": "company_card", card: "company_card", company_card: "company_card",
  "company bill": "company_bill", invoice: "company_bill", company_bill: "company_bill", advance: "advance", "cash advance": "advance" };

export function buildRows(cells: { source: number; cells: string[] }[], mapping: Mapping, shared: Shared, jobs: readonly Job[], people: readonly Person[], order: DateOrder, keyBase: string): ImportRow[] {
  return cells.map(({ source, cells: line }, i) => {
    const get = (f: Field) => (mapping[f] === undefined ? "" : (line[mapping[f]!] ?? "").trim());
    const problems: string[] = [];
    const d = readDate(get("date"), order); if (d.problem) problems.push(d.problem);
    const a = readAmount(get("amount")); if (a.problem) problems.push(a.problem);
    const currency = (get("currency") || shared.currency).toUpperCase();
    if (!/^[A-Z]{3}$/.test(currency)) problems.push("Currency must be a 3-letter code.");
    let kind = shared.kind; let projectId = shared.kind === "project" ? shared.projectId : "";
    const job = get("job");
    if (job) {
      if (norm(job) === "internal") { kind = "internal"; projectId = ""; }
      else {
        kind = "project";
        const found = matchOne(jobs, job, (j) => [j.reference, j.name, `${j.reference} ${j.name}`]);
        projectId = found && found !== "ambiguous" ? found.project_id : "";
        if (!projectId) problems.push(found === "ambiguous" ? `“${job}” fits more than one job. Choose it.` : `“${job}” is not a job you can see. Choose it, or leave the row out.`);
      }
    } else if (kind === "project" && !projectId) problems.push("No job.");
    let employeeId = shared.employeeId;
    const who = get("person");
    if (who) {
      const found = matchOne(people, who, (p) => [p.name, p.employee_number]);
      if (found && found !== "ambiguous") employeeId = found.employee_id;
      else problems.push(found === "ambiguous" ? `“${who}” fits more than one person.` : `“${who}” was not found.`);
    }
    const paid = get("paidBy"); const paidBy = paid ? PAID[norm(paid)] : shared.paidBy;
    if (!paidBy) problems.push(`Paid by “${paid}” is not clear.`);
    const purpose = get("purpose"); if (!purpose) problems.push("No purpose.");
    return { key: `${keyBase}:${i + 1}`, source, date: d.date, amount: a.amount, currency, purpose, category: get("category") || shared.category || "other", job, projectId, kind,
      paidBy: paidBy ?? "employee", employeeId, receipt: get("receipt"), reason: "", duplicateReason: "", include: true, problem: problems.join(" ") };
  });
}

/** Whether a row can be sent now, checked again after every edit. */
export function rowProblem(r: ImportRow, fileNames: ReadonlySet<string>): string {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(r.date)) return r.problem || "No date.";
  if (!(Number(r.amount) > 0)) return "No amount.";
  if (!/^[A-Z]{3}$/.test(r.currency)) return "Currency must be a 3-letter code.";
  if (r.kind === "project" && !r.projectId) return "Choose the job.";
  if (!r.purpose.trim()) return "No purpose.";
  if (r.receipt && !fileNames.has(norm(r.receipt)) && !r.reason.trim()) return `Add the file “${r.receipt}”, or say why there is no receipt.`;
  if (!r.receipt && !r.reason.trim()) return "No receipt. Attach one or say why.";
  return "";
}
export const fileKeyOf = norm;

/** The same date, amount and currency for the same person twice in one batch: shown to the person, never merged. */
export function repeatedInBatch(rows: readonly ImportRow[]): Set<string> {
  const seen = new Map<string, string[]>();
  for (const r of rows.filter((x) => x.include && x.date && x.amount)) {
    const k = `${r.employeeId}|${r.date}|${Number(r.amount)}|${r.currency}`;
    seen.set(k, [...(seen.get(k) ?? []), r.key]);
  }
  return new Set([...seen.values()].filter((v) => v.length > 1).flat());
}
