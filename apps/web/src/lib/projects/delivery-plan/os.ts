import type { DpItem, DpLine } from "./model";

/**
 * What Enginious OS 2A + 2B adds to the Tracker's records, as `proj_dp_os_extras` returns it (migration 20270120000400). One bounded read beside the plan; the plan itself
 * (`proj_dp_plan`) is unchanged and stays the source of every activation, requirement, task and equipment line. Pure types and rules: no database, no React.
 */
export type Language = "en" | "ar";
export const LANGUAGES: readonly Language[] = ["en", "ar"];
export const LANGUAGE_LABELS: Record<Language, string> = { en: "English", ar: "Arabic" };

export type ScopeState = "confirmed" | "matched" | "unmatched";
export interface OsScopeTech { name: string; key: string; qty: string | null; item_id: string | null; item_key: string | null; item_title: string | null; state: ScopeState }
export interface OsItemLang { item_id: string; language: Language; applicable: boolean; set_at?: string | null; set_by_name?: string | null }
export interface OsLineExt { line_id: string; language: Language | null; verified_at: string | null; verified_by_name: string | null; verified_note: string | null; /** An output version or decision came after the verification: it is history, the new version needs its own. */ verified_stale?: boolean }

export type InputStatus = "requested" | "received" | "clarification" | "accepted" | "rejected" | "not_needed";
export type ResponsibleKind = "client" | "agency" | "internal";
export const INPUT_STATUS_LABELS: Record<InputStatus, string> = { requested: "Requested", received: "Received", clarification: "Question open", accepted: "Accepted", rejected: "Rejected", not_needed: "Not needed" };
export const RESPONSIBLE_LABELS: Record<ResponsibleKind, string> = { client: "Client", agency: "Agency", internal: "Internal" };
export interface OsInputEvent { id: string; kind: "requested" | "received" | "question" | "feedback" | "decision" | "assignment"; body: string | null; version_no: number | null; task_id: string | null; at: string; by_name: string | null; file_id: string | null; file_hidden?: boolean; }
export interface OsInput {
  id: string; item_id: string | null; line_id: string | null; title: string; destination: string | null; format: string | null; responsible_kind: ResponsibleKind; responsible_org: string | null;
  follow_up_owner_id: string | null; follow_up_owner_name: string | null; deadline: string | null; status: InputStatus; received_version: number; received_at: string | null;
  outstanding_question: string | null; decided_at: string | null; decision_note: string | null; assigned_task_id: string | null; version: number;
  /** null when nothing was received, or when the file is one this reader may not open (then `received_file_hidden` is true and no name is given). */
  received_file_id: string | null; received_file_hidden: boolean; events: OsInputEvent[];
}
export type FileRole = "reference" | "workshop_photo" | "install_evidence";
export const FILE_ROLE_LABELS: Record<FileRole, string> = { reference: "Reference", workshop_photo: "Workshop photo", install_evidence: "Installation evidence" };
export interface OsFileLink { id: string; target_type: "item" | "line" | "input"; target_id: string; role: FileRole; file_id: string; label: string; mime_type: string | null; kind: "file" | "link" | "cloud"; size_bytes: number | null; linked_at: string; linked_by_name: string | null }

export interface OsExtras { rev: number; scope: OsScopeTech[]; item_langs: OsItemLang[]; line_ext: OsLineExt[]; inputs: OsInput[]; file_links: OsFileLink[] }
export const EMPTY_EXTRAS: OsExtras = { rev: 0, scope: [], item_langs: [], line_ext: [], inputs: [], file_links: [] };

/** One activation's language picture: each language is explicitly "work" (has requirements), "na" (marked not applicable) or "unset" (nobody has said). Never blank-means-fine. */
export type LanguageState = "work" | "na" | "unset";
export function languageStates(item: Pick<DpItem, "id" | "lines">, extras: Pick<OsExtras, "item_langs" | "line_ext">): Record<Language, LanguageState> {
  const ext = new Map(extras.line_ext.map((x) => [x.line_id, x]));
  const out = {} as Record<Language, LanguageState>;
  for (const lang of LANGUAGES) {
    const has = item.lines.some((l) => ext.get(l.id)?.language === lang);
    const na = extras.item_langs.some((x) => x.item_id === item.id && x.language === lang && !x.applicable);
    out[lang] = has ? "work" : na ? "na" : "unset";
  }
  return out;
}
export const lineLanguage = (line: Pick<DpLine, "id">, extras: Pick<OsExtras, "line_ext">): Language | null => extras.line_ext.find((x) => x.line_id === line.id)?.language ?? null;

/** Who acts next on an input, in words. The record names the organisation; the internal follow-up owner chases it. */
export function inputNext(i: Pick<OsInput, "status" | "responsible_kind" | "responsible_org" | "follow_up_owner_name" | "outstanding_question" | "deadline">, today: string): { who: string; action: string; late: boolean } {
  const org = i.responsible_org?.trim() || RESPONSIBLE_LABELS[i.responsible_kind];
  const owner = i.follow_up_owner_name || "the Project Manager";
  const late = !!i.deadline && i.deadline < today && ["requested", "clarification"].includes(i.status);
  switch (i.status) {
    case "requested": return { who: org, action: `Waiting for ${org}${i.deadline ? ` by ${i.deadline}` : ""}. ${owner} follows up.`, late };
    case "clarification": return { who: org, action: `${org} must answer: ${i.outstanding_question ?? "a question is open"}`, late };
    case "received": return { who: owner, action: "Received: accept it, reject it or ask a question", late: false };
    case "rejected": return { who: org, action: `Rejected. ${org} sends a corrected version`, late };
    case "accepted": return { who: "", action: "Accepted. Nothing more to do", late: false };
    default: return { who: "", action: "Not needed", late: false };
  }
}
export const inputIsOpen = (i: Pick<OsInput, "status">): boolean => !["accepted", "not_needed"].includes(i.status);
export const inputsOf = (extras: Pick<OsExtras, "inputs">, itemId: string): OsInput[] => extras.inputs.filter((i) => i.item_id === itemId);
export const filesOf = (extras: Pick<OsExtras, "file_links">, type: OsFileLink["target_type"], id: string): OsFileLink[] => extras.file_links.filter((f) => f.target_type === type && f.target_id === id);
