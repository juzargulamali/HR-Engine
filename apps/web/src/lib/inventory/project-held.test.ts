import { describe, expect, it, vi } from "vitest";

// Batch 4 / R3 (P3): zero held is said only on a complete read; a failed or part read stays unknown.
vi.mock("server-only", () => ({}));
let read: { rows: unknown[]; complete: boolean } | Error = { rows: [], complete: true };
vi.mock("./stock", () => ({ loadHeldRead: async () => { if (read instanceof Error) throw read; return read; } }));
vi.mock("./planning-data", () => ({ loadRequestModels: vi.fn() }));
vi.mock("@/lib/supabase/server", () => ({ createClient: vi.fn() }));

import { resolveProjectHeld } from "./project-returns";
import { requestItemTotals } from "./workspace";
import type { RequestModel } from "./planning-data";

const model = { request: { id: "r" }, lines: [{ id: "l", itemId: "i", itemName: "Sensor", tracking: "quantity", status: "active", reservations: [{ status: "consumed", dispatched_qty: 6, returned_qty: 6 }] }] } as unknown as RequestModel;
const ctx = { grants: [{ companyId: "c", capabilities: ["warehouse"] }] } as never;
const totals = async () => { const { held, unclear } = await resolveProjectHeld(ctx, { companyId: "c", projectId: "p", equipment: null, models: [model] }); return requestItemTotals(model, [model], held, unclear)[0]!; };

describe("what the project holds after a full counted return", () => {
  it("complete and empty: zero still out", async () => { read = { rows: [], complete: true }; expect(await totals()).toMatchObject({ stillOut: 0, returned: 6, note: null }); });
  it("part read: unknown, never zero", async () => { read = { rows: [], complete: false }; expect(await totals()).toMatchObject({ stillOut: null, returned: null }); });
  it("failed read: unknown, never zero", async () => { read = new Error("down"); vi.spyOn(console, "error").mockImplementation(() => undefined); expect(await totals()).toMatchObject({ stillOut: null, returned: null }); });
  it("partial return: what is still held", async () => { read = { rows: [{ itemId: "i", type: "balance", qty: 2 }], complete: true }; expect((await totals()).stillOut).toBe(2); });
});
