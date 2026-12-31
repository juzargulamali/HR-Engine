"use server";

import { revalidatePath } from "next/cache";
import { z } from "zod";
import { createClient } from "@/lib/supabase/server";
import type { ActionState } from "./companies";
import { plainMessage } from "@/lib/messages/plain";

const createAssetSchema = z.object({
  companyId: z.string().uuid(),
  assetTag: z.string().min(1),
  category: z.string().min(1),
  description: z.string().optional(),
  purchaseDate: z.string().optional(),
  value: z.preprocess((v) => (v === "" ? undefined : v), z.coerce.number().nonnegative().optional()),
});

/** Adds a new item to the company's inventory — assets_write is HR Admin only. */
export async function createAsset(_prevState: ActionState, formData: FormData): Promise<ActionState> {
  const parsed = createAssetSchema.safeParse(Object.fromEntries(formData));
  if (!parsed.success) {
    return { error: parsed.error.issues[0]?.message ?? "Invalid input." };
  }
  const d = parsed.data;

  const supabase = await createClient();
  const { error } = await supabase.from("assets").insert({
    company_id: d.companyId,
    asset_tag: d.assetTag,
    category: d.category,
    description: d.description || null,
    purchase_date: d.purchaseDate || null,
    value: d.value ?? null,
  });

  if (error) {
    return {
      error: error.message.includes("duplicate key") ? `Asset tag "${d.assetTag}" is already in use.` : plainMessage(error.message),
    };
  }

  revalidatePath("/assets");
  return { error: null };
}

/** Retires an item. An item someone still holds is refused: it must come back first (return it from that person's Assets tab and choose "Retired"). */
export async function retireAsset(assetId: string): Promise<{ error: string | null }> {
  const supabase = await createClient();
  const { data: open, error: openError } = await supabase.from("asset_assignments").select("id").eq("asset_id", assetId).is("returned_date", null);
  if (openError) return { error: "Could not check whether someone still holds this item, so it was not retired. Try again." };
  if ((open ?? []).length > 0) return { error: "Somebody still holds this item. Return it first from that person's Assets tab (choose Retired there), then it is retired." };
  const { data: retired, error } = await supabase.from("assets").update({ status: "retired" }).eq("id", assetId).select("id");
  if (error) return { error: plainMessage(error.message) };
  if ((retired ?? []).length !== 1) return { error: "This item was not retired: it was not found, or you do not have access to it. Reload and check." };
  revalidatePath("/assets");
  return { error: null };
}

const assignAssetSchema = z.object({
  assetId: z.string().uuid(),
  employeeId: z.string().uuid(),
  issuedDate: z.string().min(1),
  conditionOnIssue: z.string().optional(),
});

/**
 * Issues an available asset to an employee — two sequential writes (not
 * one atomic transaction, same tradeoff as createEmployee's
 * employee+contract insert), both independently RLS-checked against the
 * same HR Admin grant: the assignment row, then flipping the asset's own
 * status to 'issued' so it drops out of the "available to assign" list.
 */
export async function assignAsset(_prevState: ActionState, formData: FormData): Promise<ActionState> {
  const parsed = assignAssetSchema.safeParse(Object.fromEntries(formData));
  if (!parsed.success) {
    return { error: parsed.error.issues[0]?.message ?? "Invalid input." };
  }
  const d = parsed.data;

  const supabase = await createClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();
  if (!user) return { error: "Not signed in." };

  // Guards (the database also allows only one open assignment per asset; a race surfaces as a refusal): the item must be in stock and the person must be in the item's company.
  const { data: asset, error: assetError } = await supabase.from("assets").select("status, company_id").eq("id", d.assetId).maybeSingle();
  if (assetError || !asset) return { error: "Could not read this asset, so nothing was assigned. Try again." };
  if (asset.status !== "in_stock") return { error: "This asset is not in stock, so it cannot be assigned. Return it first if someone holds it." };
  const { data: person, error: personError } = await supabase.from("employees").select("company_id").eq("id", d.employeeId).maybeSingle();
  if (personError || !person) return { error: "Could not read this employee, so nothing was assigned. Try again." };
  if (person.company_id !== asset.company_id) return { error: "This asset belongs to a different company from this employee." };

  const { error: assignError } = await supabase.from("asset_assignments").insert({
    asset_id: d.assetId,
    employee_id: d.employeeId,
    issued_date: d.issuedDate,
    condition_on_issue: d.conditionOnIssue || null,
    issued_by: user.id,
  });
  if (assignError) return { error: plainMessage(assignError.message) };

  const { data: issuedRows, error: statusError } = await supabase.from("assets").update({ status: "issued" }).eq("id", d.assetId).select("id");
  if (statusError) {
    return { error: "The asset was assigned, but its status wasn’t updated. Reload and check it." };
  }
  if ((issuedRows ?? []).length !== 1) return { error: "Assigned, but the asset's status could not be updated (no row changed). Reload and check the asset before trying again." };

  revalidatePath(`/employees/${d.employeeId}`);
  revalidatePath("/assets");
  return { error: null };
}

const returnAssetSchema = z.object({
  assignmentId: z.string().uuid(),
  assetId: z.string().uuid(),
  employeeId: z.string().uuid(),
  conditionOnReturn: z.string().optional(),
  newStatus: z.enum(["in_stock", "under_repair", "retired"]),
});

/** Closes out an assignment and puts the asset back into circulation (or out of it, if it's damaged/retired). */
export async function returnAsset(_prevState: ActionState, formData: FormData): Promise<ActionState> {
  const parsed = returnAssetSchema.safeParse(Object.fromEntries(formData));
  if (!parsed.success) {
    return { error: parsed.error.issues[0]?.message ?? "Invalid input." };
  }
  const d = parsed.data;

  const supabase = await createClient();
  // Closes only an assignment that is still open and really is this person's and this asset's: a second return must not overwrite the first
  // return date (history) or flip the status of an item that has since gone to someone else.
  const { data: closed, error: returnError } = await supabase
    .from("asset_assignments")
    .update({ returned_date: new Date().toISOString().slice(0, 10), condition_on_return: d.conditionOnReturn || null })
    .eq("id", d.assignmentId)
    .eq("asset_id", d.assetId)
    .eq("employee_id", d.employeeId)
    .is("returned_date", null)
    .select("id");
  if (returnError) return { error: plainMessage(returnError.message) };
  if ((closed ?? []).length === 0) return { error: "This item was already returned, or is no longer held by this person. Refresh the page." };

  const { data: statusRows, error: statusError } = await supabase.from("assets").update({ status: d.newStatus }).eq("id", d.assetId).select("id");
  if (statusError) {
    return { error: "The return was recorded, but the asset’s status wasn’t updated. Reload and check it." };
  }
  if ((statusRows ?? []).length !== 1) return { error: "Returned, but the asset's status could not be updated (no row changed). Reload and check the asset." };

  revalidatePath(`/employees/${d.employeeId}`);
  revalidatePath("/assets");
  return { error: null };
}
