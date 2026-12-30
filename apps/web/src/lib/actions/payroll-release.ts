"use server";

import { revalidatePath } from "next/cache";
import { z } from "zod";
import { createClient } from "@/lib/supabase/server";
import { plainError } from "@/lib/hr/lifecycle";

export interface ReleaseState { error: string | null; ok?: string | null }

/** The database checks who may release, that the run is approved and unchanged since the page was read, and leaves out the releaser's own statement. A repeat releases nothing twice. */
export async function releaseStatements(_prev: ReleaseState, formData: FormData): Promise<ReleaseState> {
  const parsed = z.object({ runId: z.string().uuid(), version: z.string().min(1) }).safeParse(Object.fromEntries(formData));
  if (!parsed.success) return { error: "Reload the page and try again." };
  const supabase = await createClient();
  const { data, error } = await supabase.rpc("payroll_release_statements" as never, { p_run_id: parsed.data.runId, p_expected_version: parsed.data.version } as never);
  if (error) return { error: plainError(error, "The release could not be confirmed. Reload the page to see what is released before trying again.") };
  revalidatePath(`/payroll/${parsed.data.runId}`);
  const r = data as unknown as { released: number; already: number; own_excluded: string[]; held?: string[] };
  const held = r.held ?? [];
  return { error: null, ok: `${r.released} released${r.already ? `, ${r.already} already released` : ""}.${r.own_excluded.length ? " Your own statement was left out: another authorised person releases it." : ""}${held.length ? ` ${held.length} held and not released (${held.join(", ")}): Finance has not checked the first salary against the approved terms. Another Finance person records that check under First salary on this page, then release again.` : ""}` };
}
