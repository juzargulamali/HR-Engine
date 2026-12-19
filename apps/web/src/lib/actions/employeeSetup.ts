"use server";

import { z } from "zod";
import type { ActionState } from "./companies";
import { confirmLeaveBalances, loadLeaveBalanceFacts, previewLeaveBalanceConfirmation } from "./leaveBalanceConfirmation";

const blankToUndefined = (v: unknown) => (v === "" || v == null ? undefined : v);
const openingSchema = z.object({
  employeeId: z.string().uuid(),
  openingAnnualLeaveDays: z.preprocess(blankToUndefined, z.coerce.number().min(0, "Days cannot be negative.").optional()),
  openingCompDays: z.preprocess(blankToUndefined, z.coerce.number().min(0, "Days cannot be negative.").optional()),
});

const LEGACY_REASON = "Entered through the earlier opening balances form.";

/**
 * Retired entry point, kept under its old name for existing importers. It no longer writes to the ledgers: it is a thin wrapper onto the one "Confirm leave balances"
 * action (hr_confirm_leave_balances), so there is a single source of truth. What changes for a caller:
 *   - a figure is now the days REMAINING through today (the employee-local date), not an amount added on top; blank means "leave unconfirmed", 0 is a confirmed zero;
 *   - Annual is confirmed as an imported balance (the figure already includes any grant); a fresh starter uses the form's fresh-start choice instead;
 *   - a Recovery figure above the spendable balance is kept as an unclassified credit for HR review (no dates are invented);
 *   - the database refuses a stale or unauthorised save, and nothing is posted twice.
 * The people form uses the preview and confirm actions directly; this wrapper has no preview step, so it reads the current figures itself and confirms against them.
 */
export async function recordOpeningBalances(_prev: ActionState, formData: FormData): Promise<ActionState> {
  const p = openingSchema.safeParse(Object.fromEntries(formData));
  if (!p.success) return { error: p.error.issues[0]?.message ?? "Check the form and try again." };
  const d = p.data;
  if (d.openingAnnualLeaveDays === undefined && d.openingCompDays === undefined) return { error: "Enter the remaining annual leave days and/or recovery days. A blank field stays unconfirmed." };

  const read = await loadLeaveBalanceFacts({ employeeId: d.employeeId });
  if (read.error || !read.facts) return { error: read.error ?? "Could not load the leave balances. Nothing was saved." };
  const f = read.facts;
  // No human review step here: preview first (the database issues the entitlement basis), then save exactly that preview.
  const pv = await previewLeaveBalanceConfirmation({
    employeeId: d.employeeId,
    confirmedThrough: f.confirmed_through,
    annual: d.openingAnnualLeaveDays === undefined ? null : { figure: d.openingAnnualLeaveDays, mode: "imported_balance" },
    recovery: d.openingCompDays === undefined ? null : { figure: d.openingCompDays, breakdown: [], acknowledgeUnclassified: d.openingCompDays > f.recovery.spendable },
  });
  if (pv.error || !pv.preview) return { error: pv.error ?? "Could not prepare the confirmation. Nothing was saved." };
  const out = await confirmLeaveBalances({
    ...pv.preview.payload,
    reason: LEGACY_REASON,
    evidenceToken: pv.preview.evidenceToken,
    basisId: pv.preview.basis?.id ?? null,
    reviewed: pv.preview.reviewed,
    idempotencyKey: crypto.randomUUID(),
    understood: true,
  });
  if (out.error || !out.result) return { error: out.error ?? "Could not save. Nothing was changed that you can rely on." };
  return { error: null, warning: out.result.replayed ? "These balances were already confirmed; nothing was posted again." : null };
}
