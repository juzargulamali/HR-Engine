import "server-only";
import { createClient } from "@/lib/supabase/server";
import { expenseRpc } from "@/lib/expenses/data";
import type { AdvanceReceipt } from "@/components/budget/advance-receipts";

export type AdvanceReceipts = { receipts: AdvanceReceipt[]; failed: boolean };

/** Receipts paid from an advance on this project. A failed read is `failed`, never "there are none"; before the expense tables are installed there are none. */
export async function loadAdvanceReceipts(projectId: string): Promise<AdvanceReceipts> {
  try {
    const { data, error } = await expenseRpc(await createClient(), "expense_advance_receipts", { p_project: projectId });
    if (error) return { receipts: [], failed: (error as { code?: string }).code !== "PGRST202" };
    return { receipts: (data ?? []) as AdvanceReceipt[], failed: false };
  } catch {
    return { receipts: [], failed: true };
  }
}
