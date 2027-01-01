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
