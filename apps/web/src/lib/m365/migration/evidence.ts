// Restricted evidence: what the owner keeps from a run. Counts by module and company, a short opaque id per row (hash of the old key), the outcome and a fixed-word detail.
// It never carries a file name, a path, a signed address, an exception text or a person.
import type { Report } from "./migrate";
import { rowId } from "./checkpoints";
import { sha256Hex } from "../hash";

/** The fingerprint of an evidence file's own content: an evidence file edited after it was written (for example to say a simulated run was live) no longer matches it. */
export const integrityOf = (body: object): string => sha256Hex(new TextEncoder().encode(JSON.stringify(body)));
export function evidenceOf(report: Report, meta: { target: string; inventoryRows: number; simulated: boolean; manifestHash?: string; generatedAt?: string; phase?: string; binds?: Record<string, string> }) {
  const body = {
    mode: report.mode, phase: meta.phase ?? null, target: meta.target, manifestHash: meta.manifestHash ?? null, generatedAt: meta.generatedAt ?? null, inventoryRows: meta.inventoryRows,
    totals: report.totals, byModule: report.byModule, byCompany: report.byCompany,
    /** A simulated, empty, partial or fixture result NEVER clears real retirement: only the owner's own proof on the real tenant and database can. */
    simulated: meta.simulated, ownerProofRequired: true,
    retirementBlocked: report.retirementBlocked || meta.simulated, engineBlocked: report.retirementBlocked, blockers: report.blockers,
    rows: report.rows.map((r) => ({ id: rowId(r.key), module: r.module, company: r.companyId, outcome: r.outcome, ...(meta.binds?.[rowId(r.key)] ? { bind: meta.binds[rowId(r.key)] } : {}), ...(r.detail ? { detail: r.detail } : {}) })),
  };
  return { ...body, integrity: integrityOf(body) };
}
export type Evidence = ReturnType<typeof evidenceOf>;
