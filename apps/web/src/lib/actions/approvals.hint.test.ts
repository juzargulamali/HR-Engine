import { describe, expect, it, vi } from "vitest";

// Row 97: approving Annual Leave whose balance is provisional is refused by the ledger guard with hint advance_confirmation_needed.
// The reviewer reads the plain message, never a shortfall. Fictional ids only.
vi.mock("server-only", () => ({}));
vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));
vi.mock("@/lib/email/leave-notifications", () => ({ notifyAfterLeaveDecision: vi.fn() }));
const rpcError = { message: "This Annual Leave balance is provisional and HR must confirm it before this can be approved.", hint: "advance_confirmation_needed" };
vi.mock("@/lib/supabase/server", () => ({
  createClient: async () => ({ from: () => ({ select: () => ({ eq: () => ({ maybeSingle: async () => ({ data: { entity_type: "leave_request", entity_id: "r1", approver_id: "u1", decision: "pending" } }) }) }) }), rpc: async () => ({ error: rpcError }) }),
}));
import { decideApproval } from "./approvals";

describe("decideApproval", () => {
  it("maps advance_confirmation_needed to the plain HR-confirms message", async () => {
    const r = await decideApproval({ approvalId: "11111111-1111-4111-8111-111111111111", decision: "approved" });
    expect(r.error).toBe("Next: HR confirms this Annual Leave balance, then you can approve. The balance on record is provisional. Nothing was approved or taken off.");
    expect(r.error).not.toMatch(/shortfall|advance Annual/i);
  });
});
