// Restricted evidence: what the owner keeps from a run. Counts by module and company, a short opaque id per row (hash of the old key), the outcome and a fixed-word detail.
// It never carries a file name, a path, a signed address, an exception text or a person.
import type { Report } from "./migrate";
import { rowId } from "./checkpoints";

export function evidenceOf(report: Report, meta: { target: string; inventoryRows: number; simulated: boolean }) {
  return {
    mode: report.mode, target: meta.target, inventoryRows: meta.inventoryRows,
    totals: report.totals, byModule: report.byModule, byCompany: report.byCompany,
    /** A simulated, empty, partial or fixture result NEVER clears real retirement: only the owner's own proof on the real tenant and database can. */
    simulated: meta.simulated, ownerProofRequired: true,
    retirementBlocked: report.retirementBlocked || meta.simulated, engineBlocked: report.retirementBlocked, blockers: report.blockers,
    rows: report.rows.map((r) => ({ id: rowId(r.key), module: r.module, company: r.companyId, outcome: r.outcome, ...(r.detail ? { detail: r.detail } : {}) })),
  };
}
export type Evidence = ReturnType<typeof evidenceOf>;
