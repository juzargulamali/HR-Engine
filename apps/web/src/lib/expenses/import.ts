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
  ["receipt", "Receipt file name", ["receipt file name", "receipt", "receipt file", "file", "file name", "attachment"]],
] as const;
export type Field = (typeof FIELDS)[number][0];
export type Mapping = Partial<Record<Field, number>>;
export type DateOrder = "dmy" | "mdy" | "";
export type ImportRow = {
  key: string; source: number; date: string; amount: string; currency: string; purpose: string; category: string; job: string; projectId: string; kind: "project" | "internal";
  /** "" = the sheet's value could not be understood: pending until chosen in the row. It is never filled in with a default. */
  paidBy: "" | "employee" | "company_card" | "company_bill" | "advance";
  /** "" = the person entering it; UNRESOLVED = the sheet names somebody who was not found, or two people. */
  employeeId: string; receipt: string; reason: string; duplicateReason: string; include: boolean; problem: string;
  /** What the sheet said, shown beside an unresolved choice. */
  personText?: string; paidText?: string;
  /** The chosen file when two different files share a name. */
  fileKey?: string;
  /** A file already stored for this row whose expense was not saved: reused on retry, discarded if the row is dropped. */
  uploadedPath?: string;
};
export const UNRESOLVED = "?";
export type Shared = { kind: "project" | "internal"; projectId: string; currency: string; category: string; paidBy: Exclude<ImportRow["paidBy"], "">; employeeId: string };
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

/** `self` lets a sheet name the person doing the import without that becoming an unknown name. Shared values fill only cells that are blank. */
export function buildRows(cells: { source: number; cells: string[] }[], mapping: Mapping, shared: Shared, jobs: readonly Job[], people: readonly Person[], order: DateOrder, keyBase: string, self?: { name: string; employee_number: string }): ImportRow[] {
  const known: readonly Person[] = self ? [...people, { employee_id: "", ...self }] : people;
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
      const found = matchOne(known, who, (p) => [p.name, p.employee_number]);
      if (found && found !== "ambiguous") employeeId = found.employee_id;
      else { employeeId = UNRESOLVED; problems.push(found === "ambiguous" ? `“${who}” fits more than one person.` : `“${who}” was not found.`); }
    }
    const paid = get("paidBy"); const paidBy = paid ? PAID[norm(paid)] : shared.paidBy;
    if (!paidBy) problems.push(`Paid by “${paid}” is not clear.`);
    const purpose = get("purpose"); if (!purpose) problems.push("No purpose.");
    return { key: `${keyBase}:${i + 1}`, source, date: d.date, amount: a.amount, currency, purpose, category: get("category") || shared.category || "other", job, projectId, kind,
      paidBy: paidBy ?? "", employeeId, receipt: get("receipt"), reason: "", duplicateReason: "", include: true, problem: problems.join(" "), personText: who, paidText: paid, fileKey: "" };
  });
}

export const fileKeyOf = norm;
/** Two different files with one name are both kept: the later ones get a suffix that no file name can contain. */
const SEP = "\u0001";
export const nameOfKey = (key: string) => key.split(SEP)[0]!;
type ChosenFile = { name: string; size: number; lastModified: number };
export function addFiles<F extends ChosenFile>(current: ReadonlyMap<string, F>, chosen: readonly F[]): Map<string, F> {
  const next = new Map(current);
  for (const f of chosen) {
    const base = norm(f.name);
    const same = [...next].find(([k, x]) => nameOfKey(k) === base && x.size === f.size && x.lastModified === f.lastModified);
    if (same) { next.set(same[0], f); continue; }
    let key = base;
    for (let n = 2; next.has(key); n++) key = `${base}${SEP}${n}`;
    next.set(key, f);
  }
  return next;
}
/** The file a row means: the chosen one, or the only one with the named name. */
export function fileFor(r: ImportRow, keys: ReadonlySet<string>): string | "ambiguous" | null {
  if (r.fileKey && keys.has(r.fileKey)) return r.fileKey;
  if (!r.receipt) return null;
  const found = [...keys].filter((k) => nameOfKey(k) === norm(r.receipt));
  return found.length === 1 ? found[0]! : found.length > 1 ? "ambiguous" : null;
}

/** Whether a row can be sent now, checked again after every edit. `hasStored` = its receipt is already on the saved draft. */
export function rowProblem(r: ImportRow, fileKeys: ReadonlySet<string>, hasStored = false): string {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(r.date)) return r.problem || "No date.";
  if (!(Number(r.amount) > 0)) return "No amount.";
  if (!/^[A-Z]{3}$/.test(r.currency)) return "Currency must be a 3-letter code.";
  if (r.employeeId === UNRESOLVED) return `Choose the person: the sheet says “${r.personText ?? ""}”.`;
  if (!r.paidBy) return `Choose who paid: the sheet says “${r.paidText ?? ""}”.`;
  if (r.kind === "project" && !r.projectId) return "Choose the job.";
  if (!r.purpose.trim()) return "No purpose.";
  const file = fileFor(r, fileKeys);
  if (file === "ambiguous") return `Two different files are named “${r.receipt}”. Choose which one is this row's.`;
  if (file || hasStored) return "";
  if (!r.reason.trim()) return r.receipt ? `Add the file “${r.receipt}”, or say why there is no receipt.` : "No receipt. Attach one or say why.";
  return "";
}

/** The facts a preview's checks were made on. Any difference means the preview is out of date. */
export const checkSignature = (rows: readonly ImportRow[]) => JSON.stringify(rows.filter((r) => r.include).map((r) => [r.key, r.employeeId, r.amount, r.currency, r.date, r.kind, r.projectId]));

/** The same date, amount and currency for the same person twice in one batch: shown to the person, never merged. */
export function repeatedInBatch(rows: readonly ImportRow[]): Set<string> {
  const seen = new Map<string, string[]>();
  for (const r of rows.filter((x) => x.include && x.date && x.amount)) {
    const k = `${r.employeeId}|${r.date}|${Number(r.amount)}|${r.currency}`;
    seen.set(k, [...(seen.get(k) ?? []), r.key]);
  }
  return new Set([...seen.values()].filter((v) => v.length > 1).flat());
}
