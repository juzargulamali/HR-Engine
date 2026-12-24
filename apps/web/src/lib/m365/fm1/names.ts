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
