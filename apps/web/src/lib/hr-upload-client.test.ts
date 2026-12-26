import { describe, expect, it, vi } from "vitest";
import { uploadChosenFile } from "./hr-upload-client";

vi.mock("@/lib/supabase/client", () => ({ createClient: () => ({}) }));
const pdf = (n = 64) => { const b = new Uint8Array(n).fill(0x20); b.set(new TextEncoder().encode("%PDF-1.7\n")); return new File([b], "a.pdf", { type: "application/pdf" }); };

describe("uploadChosenFile: the chosen file's digest is part of every upload", () => {
  it("asks ONCE and always with the file's SHA-256 (the server ties the attempt to exactly this content)", async () => {
    const prepare = vi.fn(async (_d: { name: string; sha256?: string }) => ({ error: null, provider: "microsoft" as const, session: null, attemptId: "a".repeat(32) }));
    expect(await uploadChosenFile(pdf(), prepare)).toBeNull();
    expect(prepare).toHaveBeenCalledTimes(1); expect(prepare.mock.calls[0]![0].sha256).toMatch(/^[0-9a-f]{64}$/);
  });
  it("two different files of the same size and name carry different digests", async () => {
    const seen: string[] = []; const prepare = vi.fn(async (d: { sha256?: string }) => { seen.push(d.sha256 ?? ""); return { error: null, provider: "microsoft" as const, session: null, attemptId: "a".repeat(32) }; });
    const a = pdf(); const bb = new Uint8Array(64).fill(0x20); bb.set(new TextEncoder().encode("%PDF-1.7\nother")); const b = new File([bb], "a.pdf", { type: "application/pdf" });
    await uploadChosenFile(a, prepare); await uploadChosenFile(b, prepare);
    expect(seen[0]).not.toBe(seen[1]);
  });
  it("a refusal that needs a new submission gives the person the next step beside the file and starts the new submission (nothing is sent)", async () => {
    const prepare = vi.fn(async () => ({ error: "A different file is already waiting here.", startAgain: true as const }));
    const again = vi.fn();
    const text = await uploadChosenFile(pdf(), prepare, again);
    expect(text).toMatch(/A different file is already waiting here\. Your other details are still here\. Press Save to try again\./);
    expect(again).toHaveBeenCalledTimes(1); expect(prepare).toHaveBeenCalledTimes(1);
  });
  it("any other refusal is shown as the server wrote it and does NOT start a new submission (an exact retry must keep its submission)", async () => {
    const prepare = vi.fn(async () => ({ error: "Microsoft could not be reached just now." }));
    const again = vi.fn();
    expect(await uploadChosenFile(pdf(), prepare, again)).toBe("Microsoft could not be reached just now."); expect(again).not.toHaveBeenCalled();
  });
});

describe("QA2-A. the final form carries its own selection", () => {
  it("reports the prepared selection's id and the file's digest to the form, once, after the server has accepted the file", async () => {
    const seen: { attemptId: string | null; sha256: string }[] = [];
    const prepare = vi.fn(async () => ({ error: null, provider: "microsoft" as const, session: null, attemptId: "b".repeat(32) }));
    expect(await uploadChosenFile(pdf(), prepare, undefined, (p) => seen.push(p))).toBeNull();
    expect(seen).toHaveLength(1); expect(seen[0]!.attemptId).toBe("b".repeat(32)); expect(seen[0]!.sha256).toMatch(/^[0-9a-f]{64}$/);
  });
  it("reports nothing when the server refuses the file", async () => {
    const seen: unknown[] = []; const prepare = vi.fn(async () => ({ error: "No." }));
    expect(await uploadChosenFile(pdf(), prepare, undefined, (p) => seen.push(p))).toBe("No."); expect(seen).toEqual([]);
  });
});
