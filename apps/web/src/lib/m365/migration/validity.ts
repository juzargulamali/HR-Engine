// WHAT MAY BE MIGRATED WHERE. A declared family is a claim, not a fact: before a single byte is sent the row's bucket, family, purpose, slot, file type, path shape, company and parent (employee, enquiry, project,
// proposal) must agree with each other AND with an independent export of the authoritative records. A row that does not fit is refused with a fixed word and nothing is copied. Pure; no I/O. NOT a server action file.
import { GROUP_OF, type Family } from "../private-store";
import { sha256Hex } from "../hash";
import type { MigrationRow } from "./migrate";

/**
 * What the authoritative record says about a record id, read from the OLD TABLES (never from the inventory rows under test): its company, its parent (HR: the employee; Sales: the enquiry; Projects: the project;
 * a pinned picture: the proposal; a logo: the company), the ORIGINAL object it is stored at (the full bucket/key, or its SHA-256 fingerprint), its purpose, its slot and, for Sales and Projects files,
 * whether the record is restricted. A record is migrated only when the row under test agrees with ALL of it; anything missing is a refusal, never a guess.
 */
export type RecordFact = { companyId: string; parentId?: string; sourceKey?: string; sourceKeySha256?: string; purpose: string; slot: string; restricted?: boolean };
/** Independent export of the records (never the inventory's own claim). null = no such record. */
export type RecordFacts = (family: Family, recordId: string) => Promise<RecordFact | null>;

const IMAGES = ["image/png", "image/jpeg", "image/webp"];
const HR_TYPES = ["application/pdf", ...IMAGES];
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const PIN_NAME = /^(?:logo|line-[0-9a-f-]{36})-([0-9a-f]{64})\.(png|jpg|webp)$/i;
type Rule = { families: Family[]; mimes: string[]; shape(segments: string[]): { parent: string } | null };
const deep = (min: number) => (s: string[]) => (s.length >= min && s.every((x) => x !== "") ? { parent: s[1]! } : null);
/** The only buckets that exist, the families each may hold, the file types each takes and the path shape each uses. */
export const BUCKET_RULES: Record<string, Rule> = {
  "employee-documents": { families: ["hr_employee_document"], mimes: HR_TYPES, shape: deep(3) },
  "identity-documents": { families: ["hr_identity_document"], mimes: HR_TYPES, shape: deep(3) },
  "insurance-documents": { families: ["hr_insurance_document"], mimes: HR_TYPES, shape: deep(3) },
  receipts: { families: ["hr_receipt"], mimes: HR_TYPES, shape: deep(3) },
  letters: { families: ["hr_letter"], mimes: ["application/pdf"], shape: deep(3) },
  "crm-files": { families: ["commercial_original", "crm_working_file"], mimes: [...HR_TYPES, "application/msword", "application/vnd.openxmlformats-officedocument.wordprocessingml.document", "application/vnd.ms-excel", "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet", "application/vnd.openxmlformats-officedocument.presentationml.presentation", "text/csv", "text/plain"], shape: deep(3) },
  "proj-files": { families: ["proj_private_media", "proj_working_file"], mimes: [...HR_TYPES, "application/msword", "application/vnd.openxmlformats-officedocument.wordprocessingml.document", "application/vnd.ms-excel", "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet", "application/vnd.openxmlformats-officedocument.presentationml.presentation", "text/csv", "text/plain"], shape: deep(3) },
  "company-logos": { families: ["company_logo"], mimes: IMAGES, shape: (s) => (s.length === 2 && s[0] !== "" && s[1] !== "" ? { parent: s[0]! } : null) },
  "quotation-assets": { families: ["quotation_asset"], mimes: IMAGES, shape: (s) => (s.length === 2 && UUID.test(s[0]!) && PIN_NAME.test(s[1]!) ? { parent: s[0]! } : null) },
};
const EXT_MIME: Record<string, string> = { png: "image/png", jpg: "image/jpeg", webp: "image/webp" };

/** Everything that can be decided from the row alone. null = acceptable so far; otherwise a fixed sentence (never a path, name or id). */
export function rowProblem(r: MigrationRow): string | null {
  const rule = BUCKET_RULES[r.bucket];
  if (!rule) return "the old bucket is not one this tool migrates";
  if (!rule.families.includes(r.family)) return "the family does not belong to this old bucket";
  if (r.key !== `${r.bucket}/${r.path}`) return "the key is not the bucket and path";
  if ((r.slot ?? "file") !== "file") return "the family has no such slot";
  if (!r.purpose || r.purpose.trim() === "" || r.purpose.length > 64 || !/^[A-Za-z0-9 _.\-]+$/.test(r.purpose)) return "the purpose is missing or not acceptable";
  if (!rule.mimes.includes(r.mime)) return "the file type is not one this family takes";
  if (!GROUP_OF[r.family]) return "the family is unknown";
  if (!rule.shape(r.path.split("/"))) return "the old path does not have the shape of this bucket";
  if (r.bucket === "quotation-assets") { const ext = PIN_NAME.exec(r.path.split("/")[1]!)?.[2]?.toLowerCase(); if (!ext || EXT_MIME[ext] !== r.mime) return "the picture's type does not match its name"; }
  return null;
}
/** The parent the old path itself names (employee, enquiry, project, proposal or company). Only call after rowProblem is null. */
export const pathParent = (r: MigrationRow): string => BUCKET_RULES[r.bucket]!.shape(r.path.split("/"))!.parent;

const sig = (b: Uint8Array, ...bytes: number[]) => bytes.every((x, i) => b[i] === x);
/** The real leading bytes must be what the declared type says (a PDF is a PDF, a picture a picture). Text and office types are accepted on their declared type, as the app's own Sales rules do. */
export function contentProblem(r: MigrationRow, bytes: Uint8Array): string | null {
  if (bytes.length === 0) return "the old file is empty";
  const ok = r.mime === "application/pdf" ? sig(bytes, 0x25, 0x50, 0x44, 0x46)
    : r.mime === "image/png" ? sig(bytes, 0x89, 0x50, 0x4e, 0x47)
    : r.mime === "image/jpeg" ? sig(bytes, 0xff, 0xd8, 0xff)
    : r.mime === "image/webp" ? sig(bytes, 0x52, 0x49, 0x46, 0x46) && bytes[8] === 0x57 && bytes[9] === 0x45 && bytes[10] === 0x42 && bytes[11] === 0x50
    : true;
  return ok ? null : "the file's content is not the type it is declared to be";
}
/** A pinned picture is content-addressed: the SHA-256 in its name IS its content. */
export const pinnedHash = (r: MigrationRow): string | null => (r.bucket === "quotation-assets" ? (PIN_NAME.exec(r.path.split("/")[1] ?? "")?.[1]?.toLowerCase() ?? null) : null);

/** The fingerprint of a full old key (bucket/path). Facts carry either the key or this value. */
export const keyFingerprint = (key: string): string => sha256Hex(new TextEncoder().encode(key));
/** Where the record's own stored source, purpose, slot and restriction disagree with, or do not cover, the row under test. null = they all agree. Fixed sentences; never a path, name or id. */
export function factProblem(r: MigrationRow, fact: RecordFact): string | null {
  const have = fact.sourceKeySha256 ?? (fact.sourceKey ? keyFingerprint(fact.sourceKey) : null);
  if (!have) return "the record's original location is not in the authoritative list";
  if (have.toLowerCase() !== keyFingerprint(r.key)) return "the record is stored at a different original location than this row claims";
  if (typeof fact.purpose !== "string" || fact.purpose === "" || fact.purpose !== r.purpose) return "the record's purpose is missing or is not this row's purpose";
  if ((fact.slot ?? "") !== (r.slot ?? "file")) return "the record's slot is missing or is not this row's slot";
  const needsFlag = r.bucket === "proj-files" || r.bucket === "crm-files";
  if (needsFlag && typeof fact.restricted !== "boolean") return "whether the record is restricted is not in the authoritative list";
  if (typeof fact.restricted === "boolean" && fact.restricted !== (GROUP_OF[r.family] !== "shared")) return "the record's restriction contradicts the library this family goes to";
  return null;
}
