import { describe, expect, it, vi } from "vitest";
vi.mock("server-only", () => ({}));
vi.mock("@/lib/supabase/server", () => ({ createClient: async () => ({}) }));
import type { SupabaseClient } from "@supabase/supabase-js";
import { loadHandoverInputs, loadOfferableFiles } from "./handover-inputs-data";

const client = (res: { data?: unknown; error?: { code?: string; message: string } | null }) => ({ rpc: async () => ({ data: res.data ?? null, error: res.error ?? null }) }) as unknown as SupabaseClient;

describe("reading handover inputs", () => {
  it("separates none chosen, denied and failed (a failed read is never 'none chosen' or 'no access')", async () => {
    expect(await loadHandoverInputs("h", client({ data: [] }))).toEqual({ kind: "ok", inputs: [] });
    expect(await loadHandoverInputs("h", client({ error: { code: "42501", message: "Not allowed" } }))).toEqual({ kind: "denied" });
    expect(await loadHandoverInputs("h", client({ error: { message: "connection reset" } }))).toEqual({ kind: "failed" });
  });
  it("maps rows and never exposes a storage path", async () => {
    const r = await loadHandoverInputs("h", client({ data: [{ id: "i", file_id: "f", label: "Plan", name: "plan.pdf", mime_type: "application/pdf", size_bytes: 10, selected_at: "2027-03-01", received_at: null, state: "available", storage_path: "secret" }] }));
    expect(r.kind === "ok" && JSON.stringify(r.inputs)).not.toMatch(/secret|storage/);
  });
  const rpcClient = (res: unknown) => ({ rpc: vi.fn(async () => res) }) as unknown as SupabaseClient;
  it("a failed offer read reads as failed", async () => {
    expect(await loadOfferableFiles("o", rpcClient({ data: null, error: { message: "down" } }))).toEqual({ kind: "failed" });
  });
  it("offers exactly what the database's single eligibility rule returns, as display fields only", async () => {
    const c = rpcClient({ data: [{ id: "a", label: "Brief", name: "brief.pdf", size_bytes: 5, purpose: "brief" }], error: null });
    const r = await loadOfferableFiles("o", c);
    expect(r).toEqual({ kind: "ok", files: [{ id: "a", label: "Brief", name: "brief.pdf", sizeBytes: 5, purpose: "brief" }] });
    expect((c as unknown as { rpc: ReturnType<typeof vi.fn> }).rpc).toHaveBeenCalledWith("crm_handover_offerable_files", { p_opportunity: "o" });
  });
});
