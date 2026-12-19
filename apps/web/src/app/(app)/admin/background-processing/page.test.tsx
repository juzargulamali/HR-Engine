/**
 * @vitest-environment jsdom
 */
import { renderToStaticMarkup } from "react-dom/server";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { failing, fakeSupabase, row, type FakeResult } from "@/test/fake-supabase";
import { jobReadiness, readinessJson, stateJob } from "@/lib/leaveAutomation/fixtures";

vi.mock("server-only", () => ({}));
vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));
vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh: vi.fn(), push: vi.fn() }), usePathname: () => "/admin/background-processing", useSearchParams: () => new URLSearchParams() }));
vi.mock("@/lib/actions/leaveAutomation", () => ({ reviewLeaveAutomation: vi.fn(), enableLeaveAutomation: vi.fn(), pauseLeaveAutomation: vi.fn() }));
let rpcs: Record<string, FakeResult | (() => FakeResult)> = {};
vi.mock("@/lib/supabase/server", () => ({ createClient: async () => fakeSupabase({}, rpcs) }));

import BackgroundProcessingPage from "./page";

/**
 * The Background processing page has two INDEPENDENT sections (the five-minute Recovery processor and the owner's Leave automation). Each reads only its own data and shows its own
 * "could not load": the old page returned early on a processor error, which would have hidden the owner's Pause. FICTIONAL figures. Layout at 390 px is checked in the browser pass.
 */
const html = async () => renderToStaticMarkup((await BackgroundProcessingPage()) as React.ReactElement);
const processor = { stale: false, open_failures: 0, windows_policy_active: false, scheduler_ready: { ready: true, reasons: [] }, last_success_at: null, work_remaining: { open_periods: 0, open_windowed_sessions: 0, unresolved_failures: 0, unrouted_window_requests: 0 }, database_fingerprint: "fict-fp" };
const owner = (over: Record<string, FakeResult> = {}) => ({
  recovery_scheduler_status: row(processor),
  leave_automation_is_operator: row(true),
  owner_leave_automation_state: row({ operator: true, jobs: [stateJob("leave_accrual"), stateJob("comp_day_expiry", { enabled: true, state: "last_ok", enabled_at: "2026-12-01T09:00:00Z", last_change: { action: "enable", actor_label: "Fictional Owner", at: "2026-12-01T09:00:00Z" }, last_run: { status: "success", reason_code: null, counts: { posted: 12, held: 2 }, at: "2026-12-19T01:20:00Z" } })] }),
  leave_automation_readiness: row(readinessJson({ jobs: { leave_accrual: jobReadiness({ ready: false, reasons: ["2 left"] }), comp_day_expiry: jobReadiness({ enabled: true }) } })),
  ...over,
});
beforeEach(() => {
  rpcs = owner();
});

describe("Background processing: Leave automation section (owner)", () => {
  it("shows both jobs by name with dynamic counts and truthful states, clearly separate from the five-minute processor card", async () => {
    const out = await html();
    expect(out).toContain('data-testid="leave-automation"');
    expect(out).toContain("Annual accrual (monthly)");
    expect(out).toContain("Recovery expiry (daily)");
    expect(out).toContain("6 of 8 checked · 2 left");
    expect(out).toContain("Last run: 19 Dec, posted 12 · 2 held");
    expect(out).toContain('data-testid="leave-automation-review-leave_accrual"');
    expect(out).toContain('data-testid="leave-automation-pause-comp_day_expiry"');
    expect(out).not.toContain('data-testid="leave-automation-enable-'); // Enable appears only inside an opened review
    expect(out).toContain("5-minute processor: verified running.");
    expect(out.indexOf("leave-automation")).toBeLessThan(out.indexOf("Recovery Leave background processing"));
    expect(out).not.toMatch(/Run now|manual sync|next run/i);
  });

  it("a failed Recovery processor read does not hide the Leave automation section or its Pause", async () => {
    rpcs = owner({ recovery_scheduler_status: failing("processor status unavailable") });
    const out = await html();
    expect(out).toContain("Could not load the background processing status");
    expect(out).not.toContain("verified running");
    expect(out).toContain('data-testid="leave-automation-row-comp_day_expiry"');
    expect(out).toContain('data-testid="leave-automation-pause-comp_day_expiry"');
  });

  it("a failed leave read does not hide the Recovery processor card; it says it could not load and shows no zeros", async () => {
    rpcs = owner({ leave_automation_is_operator: failing("down") });
    const out = await html();
    expect(out).toContain('data-testid="leave-automation-load-failed"');
    expect(out).toContain("Could not load the leave automation controls");
    expect(out).not.toContain("0 of 0");
    expect(out).toContain("5-minute processor: verified running.");
  });

  it("when the status or the readiness read fails the owner still sees both jobs, 'Could not load', and Pause (never Enable, never zero counts)", async () => {
    rpcs = owner({ owner_leave_automation_state: failing("state down"), leave_automation_readiness: failing("readiness down") });
    const out = await html();
    expect(out).toContain("Could not load the current status");
    expect(out).toContain("Could not load how many employees are checked");
    expect(out).toContain('data-testid="leave-automation-pause-leave_accrual"');
    expect(out).toContain('data-testid="leave-automation-pause-comp_day_expiry"');
    expect(out).not.toContain('data-testid="leave-automation-review-');
    expect(out).not.toMatch(/0 of 0|checked · 0/);
  });
});

describe("Background processing: anyone who is not the owner", () => {
  it("sees a short plain note and nothing actionable: no counts, no buttons, no job state", async () => {
    rpcs = owner({ leave_automation_is_operator: row(false) });
    const out = await html();
    expect(out).toContain("Only the system owner can switch leave automation on or off.");
    expect(out).not.toMatch(/leave-automation-(review|enable|pause|checks)|checked|Posted|held/i);
    expect(out).toContain("5-minute processor: verified running."); // the processor card is unchanged
  });
  it("a database refusal on the owner check is treated as 'not the owner', never as a failed load with details", async () => {
    rpcs = owner({ leave_automation_is_operator: { data: null, error: { message: "Only the system owner may do this.", code: "42501" } } });
    expect(await html()).toContain("Only the system owner can switch leave automation on or off.");
  });
});
