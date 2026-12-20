// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, renderHook } from "@testing-library/react";

const prepare = vi.fn(); const finalize = vi.fn(); const uploadToSignedUrl = vi.fn();
vi.mock("@/lib/actions/projectsFiles", () => ({ prepareProjectUpload: (...a: unknown[]) => prepare(...a), finalizeProjectUpload: (...a: unknown[]) => finalize(...a) }));
vi.mock("@/lib/supabase/client", () => ({ createClient: () => ({ storage: { from: () => ({ uploadToSignedUrl }) } }) }));
import { usePrivateUpload } from "./use-private-upload";
import { getWriteState, markWriteFailed, markWritesReconciled, resetWriteStateForTests } from "@/lib/pwa/write-tracker";

afterEach(() => { cleanup(); vi.clearAllMocks(); resetWriteStateForTests(); });
const file = new File(["%PDF-1.4 test"], "plan.pdf", { type: "application/pdf" });
const run = async () => { const { result } = renderHook(() => usePrivateUpload("p1")); let r: unknown; await act(async () => { r = await result.current.upload(file); }); return { r: r as { error: string | null; fileId?: string }, result }; };

describe("an upload interrupted by the connection (local doubles of the three calls)", () => {
  it("lost while the bytes were being sent: nothing exists for anyone, so the message says nothing was added and one new try is safe", async () => {
    prepare.mockResolvedValue({ error: null, path: "x", token: "t", intentId: "i1" });
    uploadToSignedUrl.mockRejectedValue(new TypeError("Failed to fetch"));
    const { r } = await run();
    expect(r.error).toMatch(/nothing was added/i);
    expect(finalize).not.toHaveBeenCalled(); // never finalised, never resent by the app
    expect(uploadToSignedUrl).toHaveBeenCalledTimes(1);
  });
  it("lost during the final check (the file may already exist): says so, tells the person to look in the project's files first, and sends nothing again", async () => {
    prepare.mockResolvedValue({ error: null, path: "x", token: "t", intentId: "i1" });
    uploadToSignedUrl.mockResolvedValue({ error: null });
    finalize.mockRejectedValue(new TypeError("Failed to fetch"));
    const { r } = await run();
    expect(r.error).toMatch(/may already have been added/i);
    expect(r.error).toMatch(/look there before uploading it again/i);
    expect(finalize).toHaveBeenCalledTimes(1);
    expect(prepare).toHaveBeenCalledTimes(1);
  });
  it("is held (busy) while a save of unknown outcome has not been compared with the server", async () => {
    const { result } = renderHook(() => usePrivateUpload("p1"));
    expect(result.current.busy).toBe(false);
    act(() => markWriteFailed(false));
    expect(result.current.busy).toBe(true);
  });
  it("while a save of unknown outcome is held, no new upload starts at all (not a disabled button only); once the fresh page is applied it works, once", async () => {
    prepare.mockResolvedValue({ error: null, path: "x", token: "t", intentId: "i1" });
    uploadToSignedUrl.mockResolvedValue({ error: null });
    finalize.mockResolvedValue({ error: null, id: "f1" });
    act(() => markWriteFailed(false));
    const { r } = await run();
    expect(r.error).toMatch(/uploading stays off/i);
    expect(prepare).not.toHaveBeenCalled(); expect(uploadToSignedUrl).not.toHaveBeenCalled(); expect(finalize).not.toHaveBeenCalled();
    act(() => { markWritesReconciled(getWriteState().holdId); });
    expect((await run()).r).toEqual({ error: null, fileId: "f1" });
    expect(prepare).toHaveBeenCalledTimes(1); expect(finalize).toHaveBeenCalledTimes(1);
  });
  it("the normal path still returns the new file id", async () => {
    prepare.mockResolvedValue({ error: null, path: "x", token: "t", intentId: "i1" });
    uploadToSignedUrl.mockResolvedValue({ error: null });
    finalize.mockResolvedValue({ error: null, id: "f1" });
    const { r } = await run();
    expect(r).toEqual({ error: null, fileId: "f1" });
  });
});
