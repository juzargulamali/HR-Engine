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
  const chain = (res: unknown): unknown => new Proxy(() => undefined, { get: (_t, k) => (k === "then" ? (f: (v: unknown) => unknown) => Promise.resolve(res).then(f) : () => chain(res)) });
  const fake = (files: unknown, proposals: unknown) => ({ from: (t: string) => chain(t === "crm_files" ? files : proposals) }) as unknown as SupabaseClient;
  it("a failed offer read reads as failed", async () => {
    expect(await loadOfferableFiles("o", fake({ data: null, error: { message: "down" } }, { data: [], error: null }))).toEqual({ kind: "failed" });
    expect(await loadOfferableFiles("o", fake({ data: [], error: null }, { data: null, error: { message: "down" } }))).toEqual({ kind: "failed" });
  });
  it("never offers a file linked to a proposal, even when it is labelled brief", async () => {
    const f = (id: string) => ({ id, label: id, original_name: `${id}.pdf`, size_bytes: 1, purpose: "brief" });
    const r = await loadOfferableFiles("o", fake({ data: [f("a"), f("b")], error: null }, { data: [{ file_id: "b" }], error: null }));
    expect(r).toMatchObject({ kind: "ok" });
    expect(r.kind === "ok" && r.files.map((x) => x.id)).toEqual(["a"]);
  });
});
