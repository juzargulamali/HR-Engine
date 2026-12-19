import type { JobKey } from "@/lib/cron/automationJob";

/** TEST FIXTURES (fictional aggregate figures) shaped exactly like the database answers documented in NOTES-g-wA.md. */
export const jobReadiness = (o: Partial<{ enabled: boolean; state_version: number; ready: boolean; reasons: string[] }> = {}) => ({ enabled: false, state_version: 3, ready: true, reasons: [] as string[], ...o });
export const readinessJson = (o: Record<string, unknown> = {}) => ({
  eligible: 8,
  confirmed_both: 6,
  left: 2,
  pending_annual: 2,
  pending_recovery: 2,
  needs_review: 0,
  companies: 2,
  excluded: [{ reason: "future_hire", count: 1 }, { reason: "not_active", count: 3 }],
  posting_outside_reviewed: { annual: 0, recovery: 0, recovery_lots: 0, recovery_days: 0, held_for_review: 0 },
  intentionally_undated_days_excluded: 0,
  anomalies: 0,
  first_activation: true,
  jobs: { leave_accrual: jobReadiness(), comp_day_expiry: jobReadiness() },
  fingerprint: "fp-1",
  ...o,
});
export const stateJob = (job: JobKey, o: Record<string, unknown> = {}) => ({ job, enabled: false, state: "disabled", state_version: 3, enabled_at: null, last_change: null, last_run: null, ...o });
export const stateJson = (a: Record<string, unknown> = {}, b: Record<string, unknown> = {}) => ({ operator: true, jobs: [stateJob("leave_accrual", a), stateJob("comp_day_expiry", b)] });

export type RpcAnswer = { data: unknown; error: { message: string; code?: string } | null };
export const ok = (data: unknown): RpcAnswer => ({ data, error: null });
export const denied = (): RpcAnswer => ({ data: null, error: { message: "Only the system owner may do this.", code: "42501" } });
export const broken = (message = "the data service did not answer"): RpcAnswer => ({ data: null, error: { message } });

/** A fake signed-in user client: answers each rpc by name (or by function of its args) and records every call. */
export const OWNER_ID = "99999999-0000-4000-8000-000000000001";
export function fakeClient(answers: Record<string, RpcAnswer | ((args: Record<string, unknown> | undefined) => RpcAnswer)>, user: { id: string } | null = { id: OWNER_ID }) {
  const calls: Array<{ fn: string; args: Record<string, unknown> | undefined }> = [];
  return {
    calls,
    client: {
      /** The verified session (the real supabase client answers auth.getUser() from the signed-in cookie). */
      auth: { getUser: () => Promise.resolve({ data: { user }, error: null }) },
      rpc(fn: string, args?: Record<string, unknown>) {
        calls.push({ fn, args });
        const a = answers[fn];
        if (a === undefined) return Promise.resolve({ data: null, error: { message: `unexpected rpc ${fn}` } });
        return Promise.resolve(typeof a === "function" ? a(args) : a);
      },
    },
  };
}
