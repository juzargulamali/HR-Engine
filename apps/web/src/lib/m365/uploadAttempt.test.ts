import { describe, expect, it, vi } from "vitest";
vi.mock("server-only", () => ({}));
import { checkUploadAttempt, issueUploadAttempt, type AttemptBinding } from "./uploadAttempt";

const B: AttemptBinding = { actorId: "u-1", recordKey: "task:p:t:en", driveId: "d", folderId: "f", name: "a.mp4", sizeBytes: 10 };
describe("server-issued upload attempt (stateless, HMAC)", () => {
  it("verifies for the exact person, record, library, folder, name and size, and returns the server's start time", () => {
    const t = issueUploadAttempt(B, 1_800_000_000_000)!;
    expect(checkUploadAttempt(t, B, 1_800_000_060_000)).toEqual({ ok: true, startedAtMs: 1_800_000_000_000 });
  });
  it.each([["actor", { actorId: "u-2" }], ["record", { recordKey: "task:p:t:ar" }], ["drive", { driveId: "d2" }], ["folder", { folderId: "f2" }], ["name", { name: "b.mp4" }], ["size", { sizeBytes: 11 }]])("another %s does not verify", (_n, over) => {
    const t = issueUploadAttempt(B, 1_800_000_000_000)!;
    expect(checkUploadAttempt(t, { ...B, ...over }, 1_800_000_060_000)).toMatchObject({ ok: false });
  });
  it("missing, malformed, altered-time and expired tokens do not verify; a start time in the future does not verify", () => {
    const t = issueUploadAttempt(B, 1_800_000_000_000)!; const [s, e, m] = t.split(".");
    for (const bad of [undefined, "", "x", `${s}.${e}`, `${Number(s) + 1}.${e}.${m}`, `${s}.${Number(e) + 1}.${m}`]) expect(checkUploadAttempt(bad, B, 1_800_000_060_000)).toMatchObject({ ok: false });
    expect(checkUploadAttempt(t, B, 1_800_000_000_000 + 49 * 3600 * 1000)).toEqual({ ok: false, reason: "expired" });
    expect(checkUploadAttempt(t, B, 1_799_999_000_000)).toMatchObject({ ok: false });
  });
  it("no actor means no token", () => { expect(issueUploadAttempt({ ...B, actorId: "" })).toBeNull(); });
});
