import { NextResponse } from "next/server";
import { canDownloadPayrollReconciliation } from "@enginious-hr/domain";
import { getCurrentSession } from "@/lib/auth/session";
import { createClient } from "@/lib/supabase/server";
import { buildReconciliationCsv, isReconciliationExport, reconciliationFileName } from "@/lib/payroll/reconciliation-csv";

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const plain = (message: string, status: number) => new NextResponse(message, { status, headers: { "Content-Type": "text/plain; charset=utf-8", "Cache-Control": "no-store" } });

/**
 * The reconciliation file of one approved (or sent) payroll run. POST, because every download is recorded as a new version against the
 * person who took it. The access checks are the screen's own: the run is read as the signed-in person (row level security), the download rule
 * (Finance of the run's company, or the CEO or CTO for all companies and all countries, row 97) is applied, and the database function checks the role, the company and the run's
 * status again before it records the version and returns the rows. Another company's run reads as not found. No admin client.
 */
export async function POST(_request: Request, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  if (!UUID.test(id)) return plain("This payroll run was not found.", 404);
  const session = await getCurrentSession();
  if (!session) return plain("You are signed out. Sign in and try again.", 401);
  if (session.loadFailed) return plain("Your access could not be checked, so no file was made. Try again.", 503);

  const supabase = await createClient();
  const { data: run, error: runError } = await supabase.from("payroll_export_runs").select("id, company_id, status").eq("id", id).maybeSingle();
  if (runError) return plain("The payroll run could not be loaded, so no file was made. Try again.", 503);
  if (!run) return plain("This payroll run was not found.", 404);
  // Founders are the all-companies, all-countries CEO and CTO only, so no company country is read (row 97 QA correction).
  if (!canDownloadPayrollReconciliation(session.grants, run.company_id)) return plain("This payroll run was not found.", 404);
  if (run.status !== "approved") return plain("A reconciliation file is available only once the run is approved.", 409);

  const { data, error } = await supabase.rpc("payroll_reconciliation_export", { p_run_id: id });
  if (error) {
    if (error.code === "42501") return plain("This payroll run was not found.", 404);
    // The run is approved (checked above), so this is a hold, and the database's own sentence says which one and where to settle it.
    if (error.code === "23514") return plain(error.message || "The reconciliation file for this run is on hold. Nothing was downloaded.", 409);
    return plain("The reconciliation file could not be made. Nothing was downloaded. Try again.", 503);
  }
  if (!isReconciliationExport(data)) return plain("The reconciliation file could not be made. Nothing was downloaded. Try again.", 503);

  return new NextResponse(buildReconciliationCsv(data), {
    headers: {
      "Content-Type": "text/csv; charset=utf-8",
      "Content-Disposition": `attachment; filename="${reconciliationFileName(data)}"`,
      "Cache-Control": "no-store",
    },
  });
}
