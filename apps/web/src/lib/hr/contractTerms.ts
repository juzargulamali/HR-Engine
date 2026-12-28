import { z } from "zod";

const blank = (v: unknown) => (typeof v === "string" && v.trim() === "" ? undefined : v);

export const contractTermSchema = {
  noticePeriodDays: z.preprocess(blank, z.coerce.number().int().min(0, "Notice days cannot be negative.").optional()),
  probationChoice: z.preprocess(blank, z.enum(["none", "3", "4", "5", "6", "custom"]).optional()),
  probationEndDate: z.preprocess(blank, z.string().regex(/^\d{4}-\d{2}-\d{2}$/, "Enter the probation end date.").optional()),
};

/** Only what was actually entered is written, so nothing defaults into looking agreed. */
export function contractTermColumns(d: { noticePeriodDays?: number; probationChoice?: string; probationEndDate?: string }) {
  return {
    ...(d.noticePeriodDays === undefined ? {} : { notice_period_days: d.noticePeriodDays, notice_confirmed: true }),
    ...(d.probationChoice === undefined ? {} : { probation_choice: d.probationChoice, probation_end_date: d.probationChoice === "custom" ? d.probationEndDate ?? null : null }),
  };
}
