// Folder names of the job-folder lifecycle (FM1). Pure. A name is EVIDENCE recorded at creation, never identity: identity is the Microsoft item id (design 2.0).
export const BRANCH_NAMES = { enquiries: "Enquiries", in_progress: "Projects in Progress", completed: "Completed Projects" } as const;
export type BranchKind = keyof typeof BRANCH_NAMES;
export const SALES_CHILD = "Sales";
export const PROJECT_CHILD = "Project";
const MAX_NAME = 60;

/** Same rules as the Protected folder names (approval.ts safeFolderName): path and wildcard characters out, spaces collapsed, no trailing dots, Arabic letters kept. */
export function safeJobName(title: string): string {
  const s = String(title ?? "").replace(/[/\\:*?"<>|#%]/g, "").replace(/\s+/g, " ").trim().slice(0, MAX_NAME).replace(/[.\s]+$/g, "").trim();
  return s || "Untitled";
}

// ---- Job folder names (Package 6). `<reference> - <client> - <event or short title>`, built only from trusted CRM fields at the moment the folder is first prepared. The folder keeps that name for its whole life
// (the database fixes it at the first prepare; an edit to the title, the agency or the project number never renames or moves it). The AGENCY is deliberately NOT in the name: it stays a separate searchable
// field, so a shared folder never discloses which agency a bid came through. Identity is always the Microsoft item id; a name is evidence only.
export const NEUTRAL_JOB_LABEL = "Job";
const CLIENT_CAP = 24, TITLE_CAP = 33;            // 24 + " - " + 33 = 60: the same cap as every other FM1 name
const clean = (v: unknown, cap: number) => String(v ?? "").replace(/[/\\:*?"<>|#%]/g, "").replace(/[\u0000-\u001f]/g, "").replace(/\s+/g, " ").trim().slice(0, cap).replace(/[.\s]+$/g, "").trim();
const words = (v: string) => v.split(" ").filter(Boolean);
const key = (w: string) => w.toLocaleLowerCase();
/** A title with the client's own words taken off its front ("RTA GITEX stand" for client RTA is "GITEX stand") and a word never said twice in a row. */
function tidyTitle(client: string, title: string): string {
  let w = words(title); const c = words(client);
  while (c.length > 0 && w.length > c.length && c.every((x, i) => key(w[i]!) === key(x))) w = w.slice(c.length);
  const out: string[] = []; for (const x of w) if (out.length === 0 || key(out[out.length - 1]!) !== key(x)) out.push(x);
  return out.join(" ");
}
/**
 * The readable part after the reference. Client and event/title when both are usable; the title alone when there is no client; the client alone when the title is empty or only repeats it; a neutral label
 * when nothing is usable. Arabic letters are kept; path and wildcard characters, control characters and repeated words are removed; lengths are capped.
 */
export function jobFolderLabel(a: { client?: string | null; title?: string | null }): string {
  const client = clean(a.client, CLIENT_CAP);
  const title = clean(tidyTitle(client, clean(a.title, 200)), TITLE_CAP);
  const label = [client, title].filter(Boolean).join(" - ");
  return label || NEUTRAL_JOB_LABEL;
}

/** `<REF> - <safe name>`. The reference is the stable part; the enquiry title renaming later never renames the folder. */
export function containerName(reference: string, title: string): string { return `${safeJobName(reference)} - ${safeJobName(title)}`; }
/** Does this folder name belong to the reference (exactly the reference, or the reference followed by " - ")? `OPP-1` never matches `OPP-10`. */
export function isContainerNameFor(reference: string, name: string): boolean { return name === reference || name.startsWith(`${reference} - `); }
/** The enquiry year: the UTC year of created_at, the same convention as file_canonical_path. */
export function jobYear(createdAt: string): number { const y = new Date(createdAt).getUTCFullYear(); return Number.isFinite(y) ? y : 0; }
/** The completion year: the calendar year in Dubai (the company's day), not UTC. */
export function completionYear(completedAt: string): number {
  const d = new Date(completedAt); if (Number.isNaN(d.getTime())) return 0;
  return Number(new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Dubai", year: "numeric" }).format(d));
}
