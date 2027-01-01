"use server";

import { z } from "zod";
import { createClient } from "@/lib/supabase/server";
import { firstIssue, refreshProjects, uuid } from "@/lib/projects/action-utils";
import { friendlyProjectError, isNotInstalled } from "@/lib/projects/errors";
import { canEditSection, type DeliveryPlan, type DpItem, type DpLine, type DpSection } from "@/lib/projects/delivery-plan/model";
import { checkValue, isLegacySection } from "@/lib/projects/delivery-plan/sheet/sheet-model";
import { SHEET_FIELDS, SHEET_ITEM_FIELDS, SHEET_MAX_EDITS, type SheetAdd, type SheetEdit, type SheetField, type SheetOutcome, type SheetResult, type SheetUpdate, type SheetValue } from "@/lib/projects/delivery-plan/sheet/sheet-types";
import { LANGUAGE_LABELS, type OsExtras } from "@/lib/projects/delivery-plan/os";
import { SUPPLY_ROUTE_LABELS } from "@/lib/projects/delivery-plan/model";

export type { SheetAdd, SheetEdit, SheetOutcome, SheetResult, SheetUpdate };

/**
 * The Sheet's save (Tracker 2A). One call carries up to 200 staged edits of ONE project and answers each edit on its own: a bad edit never blocks the others. The plan is read
 * ONCE with the caller's own session, and what it says about released rows, versions and sections is what counts (the client is never trusted for any of it). Every write
 * goes through the same database functions the Tracker's forms use (proj_dp_save_line, proj_dp_save_item, proj_dp_add_lines, proj_dp_set_line_language), so the database's
 * permission, state and version rules apply again. The Sheet never releases, approves, removes, dispatches or publishes: those are not edits and have no field here.
 * A blank value is never an edit (it means "leave as it is"); emptying a cell is an explicit `null`.
 */
type Row = { item: DpItem; line: DpLine };
type Body = SheetResult extends infer U ? (U extends SheetResult ? Omit<U, "id"> : never) : never;
type DbError = { code?: string; message?: string };

const valueSchema = z.union([z.string().max(5000), z.number().finite(), z.null()]);
const updateSchema = z.object({ id: z.string().min(1).max(100), kind: z.literal("update"), target: z.enum(["item", "line"]), targetId: uuid, field: z.string(), value: valueSchema, expectedVersion: z.number().int().min(0), expectedValue: valueSchema.optional() });
const addSchema = z.object({ kind: z.literal("add"), itemId: uuid, section: z.string(), fields: z.record(z.string(), valueSchema), clientKey: z.string().min(1).max(100) });

const MAX_ADD_ROWS = 50;
const ITEM_KEY: Record<string, string> = { zone: "zone", title: "title" };
const LINE_KEY: Record<string, string> = { description: "description", qty: "qty", supply: "supply_route", stock: "inv_item_id", assignee: "assignee_id", start: "start_date", needed_by: "needed_by", notes: "notes" };

const idOf = (e: unknown): string => {
  const o = (e ?? {}) as { id?: unknown; clientKey?: unknown };
  return typeof o.id === "string" && o.id ? o.id : typeof o.clientKey === "string" && o.clientKey ? o.clientKey : "";
};

function currentOf(item: DpItem, line: DpLine | null, field: SheetField): { value: SheetValue; label: string } {
  switch (field) {
    case "zone": return { value: item.zone, label: item.zone };
    case "title": return { value: item.title, label: item.title };
    case "description": return { value: line?.description ?? null, label: line?.description ?? "" };
    case "qty": return { value: line?.qty ?? null, label: line?.qty == null ? "" : String(line.qty) };
    case "supply": { const r = line?.supply_route ?? (line?.section === "hardware" ? "inventory" : null); return { value: r, label: r ? SUPPLY_ROUTE_LABELS[r] : "" }; }
    case "stock": return { value: line?.inv_item_id ?? null, label: line?.inv_item_name ?? "" };
    case "assignee": return { value: line?.assignee_id ?? null, label: line?.assignee_name ?? "" };
    case "start": return { value: line?.start_date ?? null, label: line?.start_date ?? "" };
    case "needed_by": return { value: line?.needed_by ?? null, label: line?.needed_by ?? "" };
    case "notes": return { value: line?.notes ?? null, label: line?.notes ?? "" };
    case "language": return { value: null, label: "" };
  }
}

/** What the database said, as one of the Sheet's answers. 40001 (the row moved on) is handled by the caller because it needs the current value. */
function failure(err: DbError): { status: "protected" | "invalid" | "denied" | "error"; message: string } {
  const message = friendlyProjectError(err?.message ?? "The save failed");
  const code = err.code ?? "";
  if (code === "42501" || /permission denied|not authenticated|row-level security/i.test(message)) return { status: "denied", message: /permission denied|row-level security/i.test(message) ? "You are not allowed to change this." : message };
  if (code === "23514") return { status: /read-only|released|warehouse|equipment tab/i.test(message) ? "protected" : "invalid", message };
  if (code === "22023" || code === "23505") return { status: "invalid", message };
  if (code === "P0002") return { status: "error", message: "This row is no longer in the plan. Reload the page" };
  return { status: "error", message };
}

type Group = { target: "item" | "line"; targetId: string; version: number; row: Row; edits: SheetUpdate[] };

export async function applySheetEdits(input: { projectId: string; edits: SheetEdit[] } | unknown): Promise<SheetOutcome> {
  const top = z.object({ projectId: uuid, edits: z.array(z.unknown()).min(1, "Nothing to save").max(SHEET_MAX_EDITS, `Save at most ${SHEET_MAX_EDITS} cells at a time`) }).safeParse(input);
  if (!top.success) return { error: firstIssue(top.error), results: [] };
  const { projectId } = top.data;

  const order: string[] = [];
  const out = new Map<string, SheetResult>();
  const set = (id: string, r: Body) => { if (!out.has(id)) order.push(id); out.set(id, { ...r, id } as SheetResult); };
  const ready: (SheetUpdate | SheetAdd)[] = [];
  const seen = new Set<string>();
  top.data.edits.forEach((raw, n) => {
    const kind = (raw as { kind?: unknown } | null)?.kind;
    const p = kind === "add" ? addSchema.safeParse(raw) : updateSchema.safeParse(raw);
    const id = idOf(raw) || `edit-${n + 1}`;
    if (!p.success) { set(id, { status: "invalid", message: "This edit is not in the right form" }); return; }
    if (seen.has(id)) return;                                           // the same edit sent twice (an add retried inside one call) is one edit
    seen.add(id);
    ready.push(p.data as SheetUpdate | SheetAdd);
  });
  const rest = ready.map((e) => editId(e));
  const answerAll = (r: Body) => { for (const id of rest) set(id, r); return finish(); };
  const finish = (): SheetOutcome => ({ error: null, results: order.map((id) => out.get(id)!) });
  if (ready.length === 0) return finish();

  const supabase = await createClient();
  const read = async (): Promise<{ plan: DeliveryPlan } | { error: DbError }> => {
    const { data, error } = await supabase.rpc("proj_dp_plan", { p_project_id: projectId });
    if (error) return { error };
    return data && typeof data === "object" ? { plan: data as unknown as DeliveryPlan } : { error: { message: "The plan could not be read" } };
  };
  const first = await read();
  if ("error" in first) {
    if (isNotInstalled(first.error)) return answerAll({ status: "error", message: "The Delivery plan is not installed in this environment yet." });
    const f = failure(first.error);
    if (first.error.code === "P0002") return answerAll({ status: "denied", message: "You cannot change this project's plan." });
    return answerAll({ status: f.status, message: f.message });
  }
  let plan = first.plan;
  const rows = () => new Map(plan.items.flatMap((item) => item.lines.map((line) => [line.id, { item, line }] as [string, Row])));
  let rowIndex = rows();
  let rereadDone = false;
  let changedPlan = false;   // an update or language edit of THIS save succeeded: the plan we hold is older than the database
  const reread = async () => { if (rereadDone) return; rereadDone = true; const r = await read(); if ("plan" in r) { plan = r.plan; rowIndex = rows(); } };
  // Functions of the Tracker 2A migration are not in the generated database types yet.
  const loose = supabase as unknown as { rpc: (fn: string, args: Record<string, unknown>) => Promise<{ data: unknown; error: DbError | null }> };
  let extras: Promise<OsExtras | null> | null = null;
  const getExtras = () => (extras ??= Promise.resolve(loose.rpc("proj_dp_os_extras", { p_project_id: projectId })).then((r) => (r.data && typeof r.data === "object" ? (r.data as unknown as OsExtras) : null), () => null));
  const languageNow = async (lineId: string): Promise<{ value: SheetValue; label: string }> => {
    const lang = (await getExtras())?.line_ext.find((x) => x.line_id === lineId)?.language ?? null;
    return { value: lang, label: lang ? LANGUAGE_LABELS[lang] : "" };
  };
  const nowOf = async (e: SheetUpdate, row: Row | null, item: DpItem) => (e.field === "language" ? languageNow(e.targetId) : currentOf(item, row?.line ?? null, e.field as SheetField));
  const conflict = async (e: SheetUpdate): Promise<SheetResult> => {
    const item = e.target === "item" ? plan.items.find((i) => i.id === e.targetId) : rowIndex.get(e.targetId)?.item;
    if (!item) return { id: e.id, status: "error", message: "This row is no longer in the plan. Reload the page" };
    const row = e.target === "line" ? rowIndex.get(e.targetId) ?? null : null;
    const version = e.target === "item" ? item.version : row?.line.version ?? 0;
    return { id: e.id, status: "conflict", message: "Someone else changed this row since you opened it", current: await nowOf(e, row, item), currentVersion: version };
  };

  // 1. Per-edit checks against the plan just read: nothing is sent to the database for an edit that is refused here.
  const groups = new Map<string, Group>();
  const languages: { e: SheetUpdate; row: Row }[] = [];
  const adds: SheetAdd[] = [];
  for (const e of ready) {
    if (e.kind === "add") { adds.push(e); continue; }
    if (!(SHEET_FIELDS as readonly string[]).includes(e.field)) { set(e.id, { status: "protected", message: "This cell cannot be edited here" }); continue; }
    const field = e.field as SheetField;
    const isItem = (SHEET_ITEM_FIELDS as readonly string[]).includes(field);
    if (isItem !== (e.target === "item")) { set(e.id, { status: "protected", message: "This cell cannot be edited here" }); continue; }
    const row = e.target === "line" ? rowIndex.get(e.targetId) : undefined;
    const item = e.target === "item" ? plan.items.find((i) => i.id === e.targetId) : row?.item;
    if (!item || (e.target === "line" && !row)) { set(e.id, { status: "error", message: "This row is no longer in the plan. Reload the page" }); continue; }
    if (e.target === "item") {
      if (item.released_at) { set(e.id, { status: "protected", message: "The activation is released. Change it in the Tracker" }); continue; }
      if (!plan.can_manage) { set(e.id, { status: "denied", message: "Only the Project Manager changes the activation" }); continue; }
    } else {
      const l = row!.line;
      if (l.released_at) { set(e.id, { status: "protected", message: "This requirement is released. Change it in the Tracker, where a change is sent as a proposal" }); continue; }
      if (isLegacySection(l.section)) { set(e.id, { status: "protected", message: "This is from the earlier plan and is read only" }); continue; }
      if (!canEditSection(plan, l.section)) { set(e.id, { status: "denied", message: "This section is not yours to change" }); continue; }
      if ((field === "supply" || field === "stock") && l.section !== "hardware") { set(e.id, { status: "protected", message: "Only Hardware has this" }); continue; }
      if (field === "language" && l.section !== "content") { set(e.id, { status: "protected", message: "Language applies to Content requirements" }); continue; }
    }
    const checked = checkValue(field, e.value);
    if (!checked.ok) { set(e.id, { status: "invalid", message: checked.message }); continue; }
    const have = e.target === "item" ? item.version : row!.line.version;
    if (have !== e.expectedVersion) { set(e.id, await conflict(e)); continue; }
    const norm: SheetUpdate = { ...e, value: checked.value };
    if (field === "language") { languages.push({ e: norm, row: row! }); continue; }
    const gk = `${e.target}:${e.targetId}:${e.expectedVersion}`;
    const g = groups.get(gk) ?? { target: e.target, targetId: e.targetId, version: e.expectedVersion, row: row ?? { item, line: null as unknown as DpLine }, edits: [] };
    g.edits.push(norm); groups.set(gk, g);
  }

  // 2. Updates, one database call per row (the edits of one row that were made against the same version travel together); a refused group is retried edit by edit.
  const fieldsOf = (edits: SheetUpdate[], target: "item" | "line") => Object.fromEntries(edits.map((e) => {
    const key = (target === "item" ? ITEM_KEY : LINE_KEY)[e.field]!;
    return [key, e.value === null && key === "zone" ? "" : e.value];
  }));
  const call = async (g: Group, edits: SheetUpdate[]): Promise<{ data: unknown } | { error: DbError }> => {
    const { data, error } = g.target === "item"
      ? await supabase.rpc("proj_dp_save_item", { p_project_id: projectId, p_item_id: g.targetId, p_fields: fieldsOf(edits, "item") as never, p_expected_version: g.version })
      : await supabase.rpc("proj_dp_save_line", { p_item_id: g.row.item.id, p_line_id: g.targetId, p_fields: fieldsOf(edits, "line") as never, p_expected_version: g.version });
    return error ? { error } : { data };
  };
  const answerGroup = async (g: Group, edits: SheetUpdate[]): Promise<boolean> => {
    const r = await call(g, edits);
    if ("error" in r) {
      if (r.error.code === "40001") { await reread(); for (const e of edits) set(e.id, await conflict(e)); return true; }
      if (edits.length > 1) return false;
      const f = failure(r.error); set(edits[0]!.id, { status: f.status, message: f.message }); return true;
    }
    const d = (r.data ?? {}) as { proposed?: string; unchanged?: boolean };
    for (const e of edits) {
      if (d.proposed) set(e.id, { status: "protected", message: "This is already released, so the change was sent as a proposal and nothing changed. Use the Tracker" });
      else { set(e.id, { status: "saved", version: d.unchanged ? g.version : g.version + 1 }); if (!d.unchanged) changedPlan = true; }
    }
    // A later single retry of the same row must carry the version this save produced, or it would read as someone else's change.
    if (!d.proposed && !d.unchanged) g.version += 1;
    return true;
  };
  for (const g of groups.values()) {
    if (!(await answerGroup(g, g.edits))) for (const e of g.edits) await answerGroup(g, [e]);
  }

  // 3. Language: its own database function (it keeps the language beside the requirement, not in it).
  for (const { e, row } of languages) {
    // The database refuses a stale language with 40001, which PostgREST can retry for a long time: check the language the cell showed first, so the refusal is answered at once (the database stays the last word if two saves race).
    if (e.expectedValue !== undefined) {
      const now = await languageNow(e.targetId);
      if ((now.value ?? "") !== (e.expectedValue ?? "") && (now.value ?? "") !== (e.value ?? "")) { set(e.id, { status: "conflict", message: "Someone else changed this row since you opened it", current: now, currentVersion: row.line.version }); continue; }
    }
    const { error} = await loose.rpc("proj_dp_set_line_language", { p_line_id: e.targetId, p_language: e.value as string | null, p_expected: e.expectedValue === undefined ? "*" : String(e.expectedValue ?? "") });
    if (error) { const err = error; if (err.code === "40001") set(e.id, await conflict(e)); else { const f = failure(err); set(e.id, { status: f.status, message: f.message }); } } else { set(e.id, { status: "saved", version: row.line.version }); changedPlan = true; }
  }

  // A mixed save (edits and new rows together): the new rows are judged against the plan AS IT NOW IS, not as it was when the save began. A rename made in this same save frees
  // its old name and takes the new one. One fresh read (plan and language data), never one per row.
  if (adds.length > 0 && changedPlan) { const r = await read(); if ("plan" in r) { plan = r.plan; rowIndex = rows(); } extras = null; }

  // 4. New rows: grouped by activation and section; each group is ONE all-or-nothing database call (up to 50 rows), so a refused row refuses its group and names it.
  const addGroups = new Map<string, { item: DpItem; section: DpSection; edits: { e: SheetAdd; row: Record<string, unknown>; language: string | null }[] }>();
  const batchFirst = new Map<string, { clientKey: string; row: Record<string, unknown>; language: string | null }>();
  const duplicates: { clientKey: string; of: string }[] = [];
  for (const a of adds) {
    const item = plan.items.find((i) => i.id === a.itemId);
    if (!item) { set(a.clientKey, { status: "error", message: "This activation is no longer in the plan. Reload the page" }); continue; }
    const section = a.section as DpSection;
    if (!["hardware", "content", "apps", "engineering", "site"].includes(section)) { set(a.clientKey, { status: "protected", message: "Rows are added to Hardware, Content, Apps, Engineering or Site work" }); continue; }
    if (!canEditSection(plan, section)) { set(a.clientKey, { status: "denied", message: "This section is not yours to change" }); continue; }
    const row: Record<string, unknown> = {}; let language: string | null = null; let bad: string | null = null, protect: string | null = null;
    for (const [f, v] of Object.entries(a.fields)) {
      if (!(SHEET_FIELDS as readonly string[]).includes(f) || (SHEET_ITEM_FIELDS as readonly string[]).includes(f)) { protect = "This cell cannot be set on a new row"; break; }
      if ((f === "supply" || f === "stock") && section !== "hardware") { protect = "Only Hardware has this"; break; }
      if (f === "language" && section !== "content") { protect = "Language applies to Content requirements"; break; }
      const c = checkValue(f as SheetField, v);
      if (!c.ok) { bad = c.message; break; }
      if (f === "language") language = c.value as string | null; else if (c.value !== null) row[LINE_KEY[f]!] = c.value;
    }
    if (protect) { set(a.clientKey, { status: "protected", message: protect }); continue; }
    if (bad) { set(a.clientKey, { status: "invalid", message: bad }); continue; }
    if (typeof row.description !== "string" || row.description.trim() === "") { set(a.clientKey, { status: "invalid", message: "Name the requirement before saving this new row" }); continue; }
    // A language the activation has marked not applicable cannot be set on a requirement. Catch the known choice BEFORE the row is inserted, so nothing is saved untagged and the typed values stay in the Sheet.
    if (language && (await getExtras())?.item_langs.some((x) => x.item_id === a.itemId && x.language === language && !x.applicable)) {
      set(a.clientKey, { status: "invalid", message: `${LANGUAGE_LABELS[language as keyof typeof LANGUAGE_LABELS] ?? language} is marked not applicable for ${item.title}, so "${(row.description as string).trim()}" was not added. Mark ${LANGUAGE_LABELS[language as keyof typeof LANGUAGE_LABELS] ?? language} applicable for this activation first, or clear the language of this row. Your values are kept` });
      continue;
    }
    // The database treats the same name (ignoring case and spaces) in the same activation and section as the same requirement. A new row that matches one is never allowed to
    // change it silently (retag it, drop its quantity or notes): an identical row is a harmless retry; a different one is refused with its values kept, and says how to proceed.
    const norm = (row.description as string).trim().toLowerCase();
    const nk = `${a.itemId}:${section}:${norm}`;
    const same = (have: { qty?: unknown; notes?: unknown; assignee_id?: unknown; needed_by?: unknown; start_date?: unknown; supply_route?: unknown; inv_item_id?: unknown }, haveLang: string | null) =>
      (Object.entries(row) as [string, unknown][]).every(([k, v]) => k === "description" || (k === "qty" ? Number((have as Record<string, unknown>)[k]) === Number(v) : String((have as Record<string, unknown>)[k] ?? "") === String(v))) && (language === null || language === haveLang);
    const clash = (who: string, what: string) => set(a.clientKey, { status: "invalid", message: `${who} "${(row.description as string).trim()}" already exists in ${item.title} (${section}) as ${what}. A new row cannot change it. Give this row a distinct name (for example add "(Arabic)" or "(English)"), or edit the existing requirement. Your values are kept.` });
    const inPlan = item.lines.find((l) => l.section === section && l.description.trim().toLowerCase() === norm);
    if (inPlan) {
      const haveLang = (await languageNow(inPlan.id)).value as string | null;
      if (same(inPlan, haveLang)) set(a.clientKey, { status: "saved", lineId: inPlan.id, existing: true });
      else clash("The requirement", haveLang ? `${LANGUAGE_LABELS[haveLang as keyof typeof LANGUAGE_LABELS] ?? haveLang} (${inPlan.qty ?? "no quantity"}, ${inPlan.notes ? "with notes" : "no notes"})` : "an existing requirement with other values");
      continue;
    }
    const first = batchFirst.get(nk);
    if (first && first.clientKey === a.clientKey) continue;   // the same row sent twice is one row
    if (first) {
      if (same(first.row as never, first.language)) duplicates.push({ clientKey: a.clientKey, of: first.clientKey });
      else clash("An earlier row in this save", `a row you are saving now (${first.language ? LANGUAGE_LABELS[first.language as keyof typeof LANGUAGE_LABELS] ?? first.language : "no language"})`);
      continue;
    }
    batchFirst.set(nk, { clientKey: a.clientKey, row, language });
    const gk = `${a.itemId}:${section}`;
    const g = addGroups.get(gk) ?? { item, section, edits: [] };
    g.edits.push({ e: a, row, language }); addGroups.set(gk, g);
  }
  for (const g of addGroups.values()) {
    for (let at = 0; at < g.edits.length; at += MAX_ADD_ROWS) {
      const chunk = g.edits.slice(at, at + MAX_ADD_ROWS);
      const { data, error } = await supabase.rpc("proj_dp_add_lines", { p_item_id: g.item.id, p_section: g.section, p_rows: chunk.map((c) => c.row) as never, p_chain: false });
      if (error) { const f = failure(error); for (const c of chunk) set(c.e.clientKey, { status: f.status, message: f.message }); continue; }
      const d = (data ?? {}) as { lines?: string[]; created?: number };
      // Every row was checked against the plan above, so each should be new. If a requirement of the same name appeared in the meantime, the database returns it as existing:
      // then no row of this call gets a language from here (we cannot tell which one matched) and the result says so.
      const raced = (d.created ?? chunk.length) !== chunk.length;
      for (const [i, c] of chunk.entries()) {
        const lineId = d.lines?.[i];
        let note: string | undefined;
        if (raced && lineId) {
          // The database returned a requirement that already existed for at least one row of this call: which one cannot be told, so nothing was tagged from here and none of them is reported as a clean success.
          set(c.e.clientKey, { status: "partial", lineId, message: `"${String(c.row.description).trim()}" matched a requirement that already exists in ${g.item.title} (${g.section}), so its other values and language were not applied. Do not add it again: open the saved row and check it` });
          continue;
        }
        if (raced) note = "A requirement with this name appeared while saving, so no language was set from here. Reload and check it";
        else if (lineId && c.language) {
          const { error: le } = await loose.rpc("proj_dp_set_line_language", { p_line_id: lineId, p_language: c.language, p_expected: "" });
          if (le && lineId) {
            const lang = LANGUAGE_LABELS[c.language as keyof typeof LANGUAGE_LABELS] ?? c.language;
            set(c.e.clientKey, { status: "partial", lineId, message: `"${String(c.row.description).trim()}" was saved in ${g.item.title} (${g.section}) WITHOUT its language (${lang} was not set: ${friendlyProjectError(le.message ?? "")}). Do not add it again: find the saved row and set its Language there` });
            continue;
          }
        }
        set(c.e.clientKey, { status: "saved", lineId, existing: raced ? undefined : false, ...(note ? { note } : {}) });
      }
    }
  }

  // Identical rows later in the same save share the first row's outcome (one requirement, one set of fields).
  for (const dup of duplicates) { const f = out.get(dup.of); if (f && f.status === "partial") { set(dup.clientKey, { status: "partial", lineId: f.lineId, message: f.message }); continue; } set(dup.clientKey, f && f.status === "saved" ? { status: "saved", lineId: f.lineId, existing: true } : { status: "error", message: "The first of these identical rows was not saved, so this one was not either" }); }
  if ([...out.values()].some((r) => r.status === "saved" || r.status === "partial")) refreshProjects(projectId);
  return finish();
}

function editId(e: SheetUpdate | SheetAdd): string { return e.kind === "add" ? e.clientKey : e.id; }
