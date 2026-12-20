// @vitest-environment jsdom
import { readFileSync } from "node:fs";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, render, screen, waitFor } from "@testing-library/react";

const refresh = vi.fn(); // the guard must never ask for a page read of its own
vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh }) }));
import { SessionGuard, askSession, QUIET_CHECK_GAP_MS } from "./session-guard";

const answer = (status: number, body: unknown = {}, type: ResponseType = "basic") => ({ ok: status >= 200 && status < 300, status, type, json: async () => body }) as unknown as Response;
beforeEach(() => { vi.useFakeTimers({ toFake: ["Date"] }); });
afterEach(() => { vi.useRealTimers(); cleanup(); refresh.mockReset(); vi.restoreAllMocks(); vi.unstubAllGlobals(); delete document.documentElement.dataset.sessionCover; Object.defineProperty(navigator, "onLine", { value: true, configurable: true }); });
const vis = (state: "hidden" | "visible") => act(() => { Object.defineProperty(document, "visibilityState", { value: state, configurable: true }); document.dispatchEvent(new Event("visibilitychange")); });
const hide = () => vis("hidden");
const show = () => vis("visible");
const restore = () => act(() => { window.dispatchEvent(Object.assign(new Event("pageshow"), { persisted: true })); });
const covered = () => document.documentElement.dataset.sessionCover === "1";
/** A request the test answers by hand, later. */
const deferred = () => { let resolve: (r: Response) => void = () => undefined; const promise = new Promise<Response>((r) => { resolve = r; }); return { promise, resolve }; };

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

describe("SessionGuard: ordinary returns are seamless (owner decision after the Production test)", () => {
  const G = (leave: (u: string) => void = () => undefined) => <SessionGuard userId="u1" onLeave={leave} />;
  const later = (ms: number) => act(() => { vi.setSystemTime(Date.now() + ms); });
  it("twenty switches away and back: nothing is covered, shown, refreshed or reloaded, and at most one quiet request is made", async () => {
    const f = vi.fn(async () => answer(200, { userId: "u1" })); vi.stubGlobal("fetch", f);
    render(G());
    for (let i = 0; i < 20; i += 1) {
      hide();
      expect(covered()).toBe(false);
      show();
      expect(covered()).toBe(false);
      expect(screen.queryByTestId("session-cover")).toBeNull();
    }
    await act(async () => { await Promise.resolve(); });
    expect(f.mock.calls.length).toBeLessThanOrEqual(1);
    expect(refresh).not.toHaveBeenCalled();
  });
  it("hiding the page covers nothing, even for a long absence", () => {
    vi.stubGlobal("fetch", vi.fn(async () => answer(200, { userId: "u1" })));
    render(G());
    hide();
    expect(covered()).toBe(false);
    expect(screen.queryByTestId("session-cover")).toBeNull();
  });
  it("a return after the quiet gap makes one silent request; the same account changes nothing on screen", async () => {
    const f = vi.fn(async () => answer(200, { userId: "u1" })); vi.stubGlobal("fetch", f);
    render(G());
    later(QUIET_CHECK_GAP_MS + 1); hide(); show();
    await act(async () => { await Promise.resolve(); });
    expect(f).toHaveBeenCalledTimes(1);
    expect(f).toHaveBeenCalledWith("/api/session", expect.objectContaining({ cache: "no-store" }));
    expect(covered()).toBe(false);
    hide(); show(); // straight back: inside the gap, no second request
    await act(async () => { await Promise.resolve(); });
    expect(f).toHaveBeenCalledTimes(1);
    later(QUIET_CHECK_GAP_MS + 1); hide(); show();
    await act(async () => { await Promise.resolve(); });
    expect(f).toHaveBeenCalledTimes(2);
    expect(refresh).not.toHaveBeenCalled();
  });
  it("only one quiet request at a time", async () => {
    const d = deferred(); const f = vi.fn(() => d.promise); vi.stubGlobal("fetch", f);
    render(G());
    later(QUIET_CHECK_GAP_MS + 1); hide(); show();
    later(QUIET_CHECK_GAP_MS + 1); hide(); show();
    expect(f).toHaveBeenCalledTimes(1);
    await act(async () => { d.resolve(answer(200, { userId: "u1" })); });
  });
  it("a session that ended in another tab takes the person to sign-in on return; a different account takes them to the current account", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => answer(0, {}, "opaqueredirect")));
    const leave = vi.fn();
    render(G(leave));
    later(QUIET_CHECK_GAP_MS + 1); hide(); show();
    await waitFor(() => expect(leave).toHaveBeenCalledWith(expect.stringMatching(/^\/login\?next=/)));
    cleanup();
    vi.stubGlobal("fetch", vi.fn(async () => answer(200, { userId: "other" })));
    const leave2 = vi.fn();
    render(G(leave2));
    later(QUIET_CHECK_GAP_MS + 1); hide(); show();
    await waitFor(() => expect(leave2).toHaveBeenCalledWith("/"));
    expect(refresh).not.toHaveBeenCalled();
  });
  it("a temporary failure or no connection on return says nothing: no cover, no sign-out, no message", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => answer(503)));
    const leave = vi.fn();
    render(G(leave));
    later(QUIET_CHECK_GAP_MS + 1); hide(); show();
    await act(async () => { await Promise.resolve(); });
    expect(covered()).toBe(false); expect(leave).not.toHaveBeenCalled(); expect(screen.queryByTestId("session-cover")).toBeNull();
    cleanup();
    vi.stubGlobal("fetch", vi.fn(async () => { throw new TypeError("offline"); }));
    Object.defineProperty(navigator, "onLine", { value: false, configurable: true });
    render(G(leave));
    later(QUIET_CHECK_GAP_MS + 1); hide(); show();
    await act(async () => { await Promise.resolve(); });
    expect(covered()).toBe(false); expect(leave).not.toHaveBeenCalled(); expect(screen.queryByTestId("session-cover")).toBeNull();
  });
});

describe("SessionGuard: a page restored from the back/forward cache is still protected", () => {
  const G = (leave: (u: string) => void = () => undefined) => <SessionGuard userId="u1" onLeave={leave} />;
  const put = () => act(() => { window.dispatchEvent(Object.assign(new Event("pagehide"), { persisted: true })); });
  it("is covered when put away and on restore, and uncovered only once the same account is confirmed (no page read)", async () => {
    const d = deferred(); vi.stubGlobal("fetch", vi.fn(() => d.promise));
    render(G());
    put();
    expect(covered()).toBe(true);
    restore();
    expect(await screen.findByTestId("session-cover")).toBeTruthy();
    expect(covered()).toBe(true);
    await act(async () => { d.resolve(answer(200, { userId: "u1" })); });
    await waitFor(() => expect(screen.queryByTestId("session-cover")).toBeNull());
    expect(covered()).toBe(false);
    expect(refresh).not.toHaveBeenCalled();
  });
  it("after a sign-out or an account change the previous person's screen is never revealed: the page leaves for sign-in or the current account", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => answer(0, {}, "opaqueredirect")));
    const leave = vi.fn();
    render(G(leave));
    put(); restore();
    await waitFor(() => expect(leave).toHaveBeenCalledWith(expect.stringMatching(/^\/login\?next=/)));
    expect(covered()).toBe(true);
    cleanup();
    vi.stubGlobal("fetch", vi.fn(async () => answer(200, { userId: "other" })));
    const leave2 = vi.fn();
    render(G(leave2));
    put(); restore();
    await waitFor(() => expect(leave2).toHaveBeenCalledWith("/"));
    expect(covered()).toBe(true);
  });
  it("a temporary failure keeps a restored page covered with its own wording (never a sign-out); Try again recovers", async () => {
    vi.stubGlobal("fetch", vi.fn().mockResolvedValueOnce(answer(503)).mockResolvedValueOnce(answer(200, { userId: "u1" })));
    const leave = vi.fn();
    render(G(leave));
    put(); restore();
    const text = await screen.findByText(/could not confirm your session/i);
    expect(text.textContent).not.toMatch(/ended|sign in|no access/i);
    expect(covered()).toBe(true); expect(leave).not.toHaveBeenCalled();
    act(() => { screen.getByRole("button", { name: /^try again$/i }).click(); });
    await waitFor(() => expect(screen.queryByTestId("session-cover")).toBeNull());
  });
  it("offline on a restored page: stays covered, asks nothing, and checks again when the connection returns", async () => {
    const f = vi.fn().mockResolvedValue(answer(200, { userId: "u1" })); vi.stubGlobal("fetch", f);
    Object.defineProperty(navigator, "onLine", { value: false, configurable: true });
    render(G());
    put(); restore();
    await waitFor(() => expect(screen.getByTestId("session-cover").getAttribute("data-state")).toBe("offline"));
    expect(f).not.toHaveBeenCalled();
    Object.defineProperty(navigator, "onLine", { value: true, configurable: true });
    act(() => { window.dispatchEvent(new Event("online")); });
    await waitFor(() => expect(screen.queryByTestId("session-cover")).toBeNull());
    expect(f).toHaveBeenCalledTimes(1);
  });
  it("an answer that belongs to an older restore can never lift the cover of a newer one", async () => {
    const first = deferred(); const second = deferred();
    vi.stubGlobal("fetch", vi.fn().mockReturnValueOnce(first.promise).mockReturnValueOnce(second.promise));
    render(G());
    put(); restore();
    put(); restore();
    await act(async () => { first.resolve(answer(200, { userId: "u1" })); });
    expect(covered()).toBe(true);
    await act(async () => { second.resolve(answer(200, { userId: "u1" })); });
    await waitFor(() => expect(covered()).toBe(false));
  });
});

describe("SessionGuard: source rules", () => {
  it("the cover rule is instant: no easing can leave an element visible or clickable for a moment after the cover is set", () => {
    const css = readFileSync(path.join(__dirname, "../../app/globals.css"), "utf8");
    const rule = css.match(/html\[data-session-cover\] body > \*:not\(\[data-session-cover-ui\]\),[^{]*\{[^}]*\}/)?.[0] ?? "";
    expect(rule).toMatch(/visibility: hidden !important/);
    expect(rule).toMatch(/pointer-events: none !important/);
    expect(rule).toMatch(/transition: none !important/);
    expect(rule).toMatch(/\* \{/);
  });
  it("no polling and no timers, and no page refresh of its own: only events trigger a check", () => {
    const src = readFileSync(path.join(__dirname, "session-guard.tsx"), "utf8").replace(/\/\*[\s\S]*?\*\//g, "");
    expect(src).not.toMatch(/setInterval\(|setTimeout\(/);
    expect(src).not.toMatch(/router\.refresh|startFreshRead|useRouter/);
  });
});
