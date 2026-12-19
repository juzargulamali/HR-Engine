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
  it("a failed offer read reads as failed", async () => {
    const bad = { from: () => ({ select: () => ({ eq: () => ({ eq: () => ({ is: () => ({ not: () => ({ in: () => ({ order: async () => ({ data: null, error: { message: "down" } }) }) }) }) }) }) }) }) } as unknown as SupabaseClient;
    expect(await loadOfferableFiles("o", bad)).toEqual({ kind: "failed" });
  });
});
