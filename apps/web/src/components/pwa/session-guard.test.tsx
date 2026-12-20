// @vitest-environment jsdom
import { readFileSync } from "node:fs";
import path from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, render, screen, waitFor } from "@testing-library/react";

const refresh = vi.fn();
vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh }) }));
import { SessionGuard, askSession } from "./session-guard";

const answer = (status: number, body: unknown = {}, type: ResponseType = "basic") => ({ ok: status >= 200 && status < 300, status, type, json: async () => body }) as unknown as Response;
afterEach(() => { cleanup(); refresh.mockReset(); vi.restoreAllMocks(); delete document.documentElement.dataset.sessionCover; Object.defineProperty(navigator, "onLine", { value: true, configurable: true }); });
const resume = (persisted = false) => act(() => { if (persisted) window.dispatchEvent(Object.assign(new Event("pageshow"), { persisted: true })); else document.dispatchEvent(new Event("visibilitychange")); });

describe("askSession", () => {
  it("separates same user, another user, ended session and a temporary failure", async () => {
    expect(await askSession("u1", async () => answer(200, { userId: "u1" }))).toEqual({ kind: "same" });
    expect(await askSession("u1", async () => answer(200, { userId: "u2" }))).toEqual({ kind: "other" });
    expect(await askSession("u1", async () => answer(0, {}, "opaqueredirect"))).toEqual({ kind: "ended" });
    expect(await askSession("u1", async () => answer(401))).toEqual({ kind: "ended" });
    expect(await askSession("u1", async () => answer(503))).toEqual({ kind: "unavailable" }); // not a refusal
    expect(await askSession("u1", async () => { throw new TypeError("network"); })).toEqual({ kind: "unavailable" });
  });
});

describe("SessionGuard", () => {
  it("covers a restored page until the same user is confirmed, then re-reads it (no reload)", async () => {
    let release: (r: Response) => void = () => undefined;
    vi.stubGlobal("fetch", vi.fn(() => new Promise<Response>((r) => { release = r; })));
    const leave = vi.fn();
    render(<SessionGuard userId="u1" onLeave={leave} />);
    resume(true);
    expect(await screen.findByTestId("session-cover")).toBeTruthy();
    expect(document.documentElement.dataset.sessionCover).toBe("1");
    release(answer(200, { userId: "u1" }));
    await waitFor(() => expect(screen.queryByTestId("session-cover")).toBeNull());
    expect(document.documentElement.dataset.sessionCover).toBeUndefined();
    expect(refresh).toHaveBeenCalledTimes(1);
    expect(leave).not.toHaveBeenCalled();
  });
  it("leaves for sign-in when the session ended and for the current account on a switch", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => answer(0, {}, "opaqueredirect")));
    const leave = vi.fn();
    render(<SessionGuard userId="u1" onLeave={leave} />);
    resume(true);
    await waitFor(() => expect(leave).toHaveBeenCalledWith(expect.stringMatching(/^\/login\?next=/)));
    cleanup();
    vi.stubGlobal("fetch", vi.fn(async () => answer(200, { userId: "other" })));
    const leave2 = vi.fn();
    render(<SessionGuard userId="u1" onLeave={leave2} />);
    resume(true);
    await waitFor(() => expect(leave2).toHaveBeenCalledWith("/"));
  });
  it("a temporary failure keeps the page covered with its own wording, never a sign-out, and Try again recovers", async () => {
    const f = vi.fn().mockResolvedValueOnce(answer(503)).mockResolvedValueOnce(answer(200, { userId: "u1" }));
    vi.stubGlobal("fetch", f);
    const leave = vi.fn();
    render(<SessionGuard userId="u1" onLeave={leave} />);
    resume(true);
    const cover = await screen.findByText(/could not confirm your session/i);
    expect(cover.textContent).not.toMatch(/ended|sign in/i);
    expect(leave).not.toHaveBeenCalled();
    act(() => { screen.getByRole("button", { name: /try again/i }).click(); });
    await waitFor(() => expect(screen.queryByTestId("session-cover")).toBeNull());
  });
  it("offline: stays covered, asks nothing, and checks when the connection returns", async () => {
    const f = vi.fn().mockResolvedValue(answer(200, { userId: "u1" }));
    vi.stubGlobal("fetch", f);
    Object.defineProperty(navigator, "onLine", { value: false, configurable: true });
    render(<SessionGuard userId="u1" onLeave={() => undefined} />);
    resume(true);
    expect((await screen.findByTestId("session-cover")).getAttribute("data-state")).toBe("offline");
    expect(f).not.toHaveBeenCalled();
    Object.defineProperty(navigator, "onLine", { value: true, configurable: true });
    act(() => { window.dispatchEvent(new Event("online")); });
    await waitFor(() => expect(screen.queryByTestId("session-cover")).toBeNull());
  });
  it("a short absence checks quietly without covering the page; no timer is ever set", async () => {
    const f = vi.fn().mockResolvedValue(answer(200, { userId: "u1" }));
    vi.stubGlobal("fetch", f);
    render(<SessionGuard userId="u1" onLeave={() => undefined} />);
    Object.defineProperty(document, "visibilityState", { value: "hidden", configurable: true });
    act(() => { document.dispatchEvent(new Event("visibilitychange")); });
    Object.defineProperty(document, "visibilityState", { value: "visible", configurable: true });
    resume(false);
    expect(screen.queryByTestId("session-cover")).toBeNull();
    await waitFor(() => expect(f).toHaveBeenCalledTimes(1));
    expect(refresh).not.toHaveBeenCalled();
    // No polling: the component sets no timer of any kind (only events trigger a check).
    const src = readFileSync(path.join(__dirname, "session-guard.tsx"), "utf8").replace(/\/\*[\s\S]*?\*\//g, "");
    expect(src).not.toMatch(/setInterval\(|setTimeout\(/);
  });
});
