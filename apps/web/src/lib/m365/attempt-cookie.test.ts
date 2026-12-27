import { beforeEach, describe, expect, it, vi } from "vitest";

// attempt-cookie.ts: the proof that THIS person started THIS upload travels in an httpOnly, same-site cookie (never in the page or the form). It is only ever a cookie: no Supabase Storage, no
// Microsoft call. The name is derived from the record key, so it carries no person, file or record name. Fictional data only.
vi.mock("server-only", () => ({}));
type Set = { name: string; value: string; opts: Record<string, unknown> };
const store = vi.hoisted(() => ({ jar: new Map<string, string>(), sets: [] as unknown[], deleteThrows: false }));
vi.mock("next/headers", () => ({
  cookies: async () => ({
    get: (n: string) => (store.jar.has(n) ? { value: store.jar.get(n) } : undefined),
    set: (name: string, value: string, opts: Record<string, unknown>) => { store.sets.push({ name, value, opts } satisfies Set); store.jar.set(name, value); },
    delete: (n: string) => { if (store.deleteThrows) throw new Error("headers already sent"); store.jar.delete(n); },
  }),
}));
import { forgetAttempt, recallAttempt, rememberAttempt } from "./attempt-cookie";

beforeEach(() => { store.jar.clear(); store.sets.length = 0; store.deleteThrows = false; });
const KEY = "hr_employee_document:a1a1a1a1-a1a1-4a1a-8a1a-a1a1a1a1a1a1";

describe("attempt cookie", () => {
  it("remembers a token httpOnly, same-site strict, site-wide, for 48 hours, and recalls exactly it", async () => {
    await rememberAttempt(KEY, "tok-1");
    expect(store.sets).toHaveLength(1);
    expect((store.sets[0] as Set).opts).toMatchObject({ httpOnly: true, sameSite: "strict", path: "/", maxAge: 48 * 60 * 60 });
    expect((await recallAttempt(KEY)).token).toBe("tok-1");
  });
  it("keeps the digest the browser declared next to the token as a HINT only (a malformed one is dropped)", async () => {
    const h = "ab".repeat(32);
    await rememberAttempt(KEY, "tok-2", h); expect(await recallAttempt(KEY)).toEqual({ token: "tok-2", sha: h });
    await rememberAttempt(KEY, "tok-3", "not-a-digest"); expect(await recallAttempt(KEY)).toEqual({ token: "tok-3" });
  });
  it("is secure in production only", async () => {
    const was = process.env.NODE_ENV;
    try { (process.env as Record<string, string>).NODE_ENV = "production"; await rememberAttempt(KEY, "t"); expect((store.sets[0] as Set).opts.secure).toBe(true); } finally { (process.env as Record<string, string>).NODE_ENV = was!; }
    await rememberAttempt(KEY, "t"); expect((store.sets[1] as Set).opts.secure).toBe(false);
  });
  it("the cookie name is derived from the key: stable, one per record, and it contains no part of the key", async () => {
    await rememberAttempt(KEY, "a"); await rememberAttempt(`${KEY}x`, "b"); await rememberAttempt(KEY, "c");
    const names = (store.sets as Set[]).map((s) => s.name);
    expect(names[0]).toBe(names[2]); expect(names[0]).not.toBe(names[1]);
    expect(names[0]).toMatch(/^m365a_[0-9a-f]{24}$/); expect(names[0]).not.toMatch(/hr_|a1a1/);
    expect((await recallAttempt(KEY)).token).toBe("c");
  });
  it("a missing token (null, or the proof could not be issued) sets nothing; an unknown key recalls null", async () => {
    await rememberAttempt(KEY, null); expect(store.sets).toHaveLength(0);
    expect((await recallAttempt(KEY)).token).toBeNull();
  });
  it("forget removes it; and a response that has already started (delete throws) is tolerated", async () => {
    await rememberAttempt(KEY, "tok"); await forgetAttempt(KEY); expect((await recallAttempt(KEY)).token).toBeNull();
    await rememberAttempt(KEY, "tok"); store.deleteThrows = true;
    await expect(forgetAttempt(KEY)).resolves.toBeUndefined(); expect((await recallAttempt(KEY)).token).toBe("tok");      // it simply expires by itself
  });
  it("a token for one record is never returned for another", async () => {
    await rememberAttempt(KEY, "mine"); expect((await recallAttempt("hr_receipt:other")).token).toBeNull();
  });
});
