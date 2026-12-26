import { describe, expect, it } from "vitest";
import { assertLegacyStorageWritable, legacyWriteRefusal, readStorageMode, StorageWriteRefused } from "./storage-mode";

// The three-way mode: a failed read is NEVER "legacy" (it would let a Supabase Storage write through while the switch is on).
const client = (r: { data: unknown; error: unknown } | "throw") => ({ rpc: async () => { if (r === "throw") throw new Error("down"); return r; } }) as never;
describe("storage mode", () => {
  it("reads legacy only from an explicit false, microsoft_only only from an explicit true", async () => {
    expect(await readStorageMode(client({ data: false, error: null }))).toBe("legacy");
    expect(await readStorageMode(client({ data: true, error: null }))).toBe("microsoft_only");
  });
  it.each([[{ data: null, error: null }], [{ data: "false", error: null }], [{ data: 0, error: null }], [{ data: false, error: { message: "x" } }], ["throw" as const], [null]])("anything else (%j) is unreadable", async (r) => {
    expect(await readStorageMode(r === null ? null : client(r))).toBe("unreadable");
  });
  it("the guard passes in legacy and refuses in both other states with a fixed sentence", async () => {
    await expect(assertLegacyStorageWritable(client({ data: false, error: null }))).resolves.toBeUndefined();
    await expect(assertLegacyStorageWritable(client({ data: true, error: null }))).rejects.toBeInstanceOf(StorageWriteRefused);
    await expect(assertLegacyStorageWritable(client({ data: null, error: { message: "boom secret" } }))).rejects.toBeInstanceOf(StorageWriteRefused);
    expect(await legacyWriteRefusal(client({ data: false, error: null }))).toBeNull();
    const a = await legacyWriteRefusal(client({ data: true, error: null })), b = await legacyWriteRefusal(client({ data: null, error: { message: "boom secret" } }));
    expect(a).toBeTruthy(); expect(b).toBeTruthy(); expect(a).not.toBe(b); expect(b).not.toMatch(/boom|secret/);
  });
});
