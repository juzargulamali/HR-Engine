// Inventory export (JSON) -> MigrationRow[]. Strict: an unknown field, a bad family or state, a path that climbs out of its bucket, or anything that looks like a signed address is a refusal,
// so a careless export cannot smuggle a secret or an address into the tool, its logs or its checkpoint file. Pure: no I/O.
import { GROUP_OF } from "../private-store";
import { ambiguousMappings, pathOwnerConflict, type MigrationRow, type RowState } from "./migrate";
import { keyFingerprint, type RecordFact, type RecordFacts } from "./validity";

const FIELDS = ["key", "module", "family", "companyId", "recordId", "slot", "purpose", "mime", "bucket", "path", "state"] as const;
const STATES: RowState[] = ["live", "removed", "orphan", "in_progress"];
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
export class InventoryError extends Error {}

/** Independent listing of every object key in the old store ({ version: 1, keys: ["bucket/path", ...] }): plain keys only, no addresses. */
export function parseListing(text: string): string[] {
  let doc: unknown; try { doc = JSON.parse(text); } catch { throw new InventoryError("The source listing is not valid JSON."); }
  const d = doc as { version?: unknown; keys?: unknown } | null;
  if (!d || d.version !== 1 || !Array.isArray(d.keys) || d.keys.some((k) => typeof k !== "string" || !k || /[?#]|https?:|token=|\.\./i.test(k))) throw new InventoryError("The source listing must be { version: 1, keys: [plain bucket/path keys] }.");
  return d.keys as string[];
}

export function parseInventory(text: string): MigrationRow[] {
  let doc: unknown;
  try { doc = JSON.parse(text); } catch { throw new InventoryError("The inventory is not valid JSON."); }
  const list = (doc as { version?: unknown; rows?: unknown } | null);
  if (!list || list.version !== 1 || !Array.isArray(list.rows)) throw new InventoryError("The inventory must be { version: 1, rows: [...] }.");
  const seen = new Set<string>();
  const rows = list.rows.map((raw, i): MigrationRow => {
    const at = `row ${i + 1}`;
    if (!raw || typeof raw !== "object") throw new InventoryError(`${at}: not an object.`);
    const o = raw as Record<string, unknown>;
    for (const k of Object.keys(o)) if (!(FIELDS as readonly string[]).includes(k)) throw new InventoryError(`${at}: unknown field "${k}" (signed addresses and extra data are refused).`);
    for (const k of ["key", "module", "family", "companyId", "recordId", "purpose", "mime", "bucket", "path", "state"] as const) if (typeof o[k] !== "string" || o[k] === "") throw new InventoryError(`${at}: "${k}" is required.`);
    if (o.slot !== undefined && (typeof o.slot !== "string" || o.slot === "")) throw new InventoryError(`${at}: "slot" must be a non-empty string.`);
    if (!(String(o.family) in GROUP_OF)) throw new InventoryError(`${at}: unknown family.`);
    if (!STATES.includes(o.state as RowState)) throw new InventoryError(`${at}: unknown state.`);
    const path = String(o.path), bucket = String(o.bucket);
    if (!UUID.test(String(o.companyId)) || !UUID.test(String(o.recordId))) throw new InventoryError(`${at}: companyId and recordId must be ids.`);
    if (path.startsWith("/") || path.split("/").some((s) => s === ".." || s === ".") || /[?#]|https?:|token=/i.test(path) || /[/?#]|\.\./.test(bucket)) throw new InventoryError(`${at}: the path must be a plain object path inside its bucket.`);
    if (o.key !== `${bucket}/${path}`) throw new InventoryError(`${at}: key must be bucket/path.`);
    const dup = `${o.key}#${o.recordId}#${o.slot ?? "file"}`;
    if (seen.has(dup)) throw new InventoryError(`${at}: duplicate row for the same record.`);
    seen.add(dup);
    if (pathOwnerConflict({ bucket, path, companyId: String(o.companyId) })) throw new InventoryError(`${at}: the path belongs to a different company than the one declared.`);
    return o as unknown as MigrationRow;
  });
  const amb = ambiguousMappings(rows);
  if (amb.size > 0) throw new InventoryError(`${amb.size} live rows from different old files claim the same record and slot; decide which one is the record's file before migrating.`);
  return rows;
}

/**
 * The AUTHORITATIVE record list, exported separately from the inventory FROM THE OLD TABLES (see the inventory guide): { version: 1, records: [{ family, recordId, companyId, parentId, sourceKey | sourceKeySha256,
 * purpose, slot, restricted? }] }. Ids, keys and fixed words only; no names or addresses. Each record is bound to the original bucket/key it is stored at; two records naming one original, a record listed twice,
 * a missing field or an unknown field are refused here, before anything runs.
 */
export function parseRecordFacts(text: string): RecordFacts {
  let doc: unknown; try { doc = JSON.parse(text); } catch { throw new InventoryError("The record list is not valid JSON."); }
  const d = doc as { version?: unknown; records?: unknown } | null;
  if (!d || d.version !== 1 || !Array.isArray(d.records)) throw new InventoryError("The record list must be { version: 1, records: [{ family, recordId, companyId, parentId, sourceKey or sourceKeySha256, purpose, slot, restricted? }] }.");
  const map = new Map<string, RecordFact>(); const owners = new Map<string, string>();
  d.records.forEach((raw, i) => {
    const at = `record ${i + 1}`;
    const o = (raw && typeof raw === "object" ? raw : {}) as Record<string, unknown>;
    for (const k of Object.keys(o)) if (!["family", "recordId", "companyId", "parentId", "sourceKey", "sourceKeySha256", "purpose", "slot", "restricted"].includes(k)) throw new InventoryError(`${at}: unknown field "${k}".`);
    if (typeof o.family !== "string" || !(o.family in GROUP_OF) || typeof o.recordId !== "string" || typeof o.companyId !== "string" || !UUID.test(o.recordId) || !UUID.test(o.companyId) || (o.parentId !== undefined && (typeof o.parentId !== "string" || o.parentId === "")))
      throw new InventoryError(`${at}: family, recordId and companyId are required ids.`);
    if (typeof o.purpose !== "string" || o.purpose === "" || typeof o.slot !== "string" || o.slot === "") throw new InventoryError(`${at}: purpose and slot are required.`);
    if ((o.sourceKey === undefined) === (o.sourceKeySha256 === undefined)) throw new InventoryError(`${at}: give exactly one of sourceKey (the full old bucket/path) or sourceKeySha256.`);
    if (o.sourceKey !== undefined && (typeof o.sourceKey !== "string" || o.sourceKey === "" || /[?#]|https?:|token=|\.\./i.test(o.sourceKey))) throw new InventoryError(`${at}: sourceKey must be a plain old bucket/path.`);
    if (o.sourceKeySha256 !== undefined && (typeof o.sourceKeySha256 !== "string" || !/^[0-9a-f]{64}$/i.test(o.sourceKeySha256))) throw new InventoryError(`${at}: sourceKeySha256 must be 64 hex characters.`);
    if (o.restricted !== undefined && typeof o.restricted !== "boolean") throw new InventoryError(`${at}: restricted must be true or false.`);
    const k = `${o.family}:${o.recordId.toLowerCase()}`;
    if (map.has(k)) throw new InventoryError(`${at}: the same record is listed twice.`);
    const fp = (typeof o.sourceKeySha256 === "string" ? o.sourceKeySha256 : keyFingerprint(String(o.sourceKey))).toLowerCase();
    const other = owners.get(`${fp}:${o.slot}`); if (other && other !== k) throw new InventoryError(`${at}: another record already claims this original file (ambiguous).`);
    owners.set(`${fp}:${o.slot}`, k);
    map.set(k, { companyId: o.companyId, ...(o.parentId ? { parentId: o.parentId as string } : {}), ...(o.sourceKey !== undefined ? { sourceKey: o.sourceKey as string } : { sourceKeySha256: String(o.sourceKeySha256).toLowerCase() }), purpose: o.purpose, slot: o.slot, ...(o.restricted !== undefined ? { restricted: o.restricted } : {}) });
  });
  return async (family, recordId) => map.get(`${family}:${recordId.toLowerCase()}`) ?? null;
}
