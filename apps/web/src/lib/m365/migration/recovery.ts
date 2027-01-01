import { sha256Hex } from "../hash";
import type { RefStore } from "../private-store";
import type { MigrationRow, SourcePort } from "./migrate";
// D10: recovery, decided per item from what has actually happened to it. Three different situations need three different answers, and none of them deletes an original:
//   copied      the verified copy exists in Microsoft 365 but no reference was recorded: nothing in the OS points at it. Re-run the transition, or set the copy aside for the owner.
//   switched    the OS reference now points at the Microsoft copy: point the record back at the old original (still held) by an owner-run reversal, then re-verify.
//   new_only    a file uploaded AFTER cutover exists only in Microsoft 365: it has no old original, so it is NEVER reversed to the old store; it is recovered from Microsoft 365 itself.
export type ItemState = { copied: boolean; registered: boolean; originalStillHeld: boolean; createdAfterCutover: boolean };
export type RecoveryCase = "none" | "copied" | "switched" | "new_only" | "blocked";
export type Recovery = { case: RecoveryCase; steps: string[]; forbidden: string[] };
const FORBID = ["delete an original from the old store", "delete the Microsoft copy without the owner", "overwrite a reference that is not this item's own"];
export function recoveryFor(s: ItemState): Recovery {
  if (s.createdAfterCutover) return { case: "new_only", steps: ["recover from Microsoft 365 (recycle bin or version history) by an administrator", "record the outcome"], forbidden: [...FORBID, "reverse this file to the old store (it has no old original)"] };
  if (s.registered && !s.originalStillHeld) return { case: "blocked", steps: ["stop: the old original is no longer held, so a reversal is not possible", "recover the file from Microsoft 365 by an administrator"], forbidden: FORBID };
  if (s.registered) return { case: "switched", steps: ["owner-run reversal points the record back at the held original", "re-verify the record opens", "keep the Microsoft copy until the owner decides"], forbidden: FORBID };
  if (s.copied) return { case: "copied", steps: ["re-run the transition to record the reference, or", "set the copy aside and record why"], forbidden: FORBID };
  return { case: "none", steps: [], forbidden: FORBID };
}

export type RestoreOutcome = "restored_to_original" | "nothing_to_restore_copy_only" | "kept_new_in_microsoft" | "blocked_original_changed" | "blocked_original_missing" | "not_switched";
export type RestoreReport = { rows: { key: string; outcome: RestoreOutcome }[]; totals: Record<string, number>; deletes: 0 };
/**
 * The owner-run reversal for ONE manifest's rows: a record whose reference was SWITCHED to the Microsoft copy is pointed back at the old original by marking that reference removed (it stays in the history),
 * but only when the old original is still held and is byte-identical to what was copied. It never deletes the original or the Microsoft copy, and it never touches:
 *  - an item that was only COPIED (no reference was recorded: there is nothing to restore),
 *  - a file that exists only in Microsoft 365 (`newOnly`): it has no old original, it is recovered from Microsoft 365 itself,
 *  - an item whose original changed or is gone (it stops and says so).
 * `newOnly` keys are supplied by the caller from the references created after the accepted cutover. Running it again changes nothing more.
 */
export async function restoreOriginals(d: { refs: Pick<RefStore, "bySource" | "remove">; source: SourcePort; actor: string }, rows: MigrationRow[], newOnly: ReadonlySet<string> = new Set()): Promise<RestoreReport> {
  const out: RestoreReport["rows"] = [];
  for (const r of rows) {
    if (newOnly.has(r.key)) { out.push({ key: r.key, outcome: "kept_new_in_microsoft" }); continue; }
    const ref = d.refs.bySource ? await d.refs.bySource(r.key) : null;
    if (!ref) { out.push({ key: r.key, outcome: "nothing_to_restore_copy_only" }); continue; }
    const bytes = await d.source.read(r.bucket, r.path);
    if (!bytes) { out.push({ key: r.key, outcome: "blocked_original_missing" }); continue; }
    if (sha256Hex(bytes) !== ref.sha256 || bytes.length !== ref.size_bytes) { out.push({ key: r.key, outcome: "blocked_original_changed" }); continue; }
    out.push({ key: r.key, outcome: (await d.refs.remove(d.actor, ref.id)) ? "restored_to_original" : "not_switched" });
  }
  const totals: Record<string, number> = {}; for (const x of out) totals[x.outcome] = (totals[x.outcome] ?? 0) + 1;
  return { rows: out, totals, deletes: 0 };
}
