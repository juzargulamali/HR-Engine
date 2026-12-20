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

describe("SessionGuard", () => {
  it("covers the page the moment the app is left, before any return event", () => {
    vi.stubGlobal("fetch", vi.fn());
    render(<SessionGuard userId="u1" renderToken="t1" onLeave={() => undefined} />);
    expect(covered()).toBe(false);
    hide();
    expect(covered()).toBe(true); // synchronous: nothing can show on the way back
  });
  it("an ordinary short return: hidden until the identity answer, and STILL hidden until the page has been read again and applied", async () => {
    const d = deferred(); vi.stubGlobal("fetch", vi.fn(() => d.promise));
    const { rerender } = render(<SessionGuard userId="u1" renderToken="t1" onLeave={() => undefined} />);
    hide(); show();
    expect(await screen.findByTestId("session-cover")).toBeTruthy();
    expect(covered()).toBe(true);
    expect(refresh).not.toHaveBeenCalled(); // identity not confirmed yet: no re-read, still covered
    await act(async () => { d.resolve(answer(200, { userId: "u1" })); });
    await waitFor(() => expect(refresh).toHaveBeenCalledTimes(1));
    expect(screen.getByTestId("session-cover").getAttribute("data-state")).toBe("refreshing"); // identity answered, page read not applied: STILL covered
    expect(covered()).toBe(true);
    rerender(<SessionGuard userId="u1" renderToken="t2" onLeave={() => undefined} />); // fresh server data arrives
    await waitFor(() => expect(screen.queryByTestId("session-cover")).toBeNull());
    expect(covered()).toBe(false);
  });
  it("a page read that never completes keeps the cover, offers Try again, and a retry asks again", async () => {
    const f = vi.fn(async () => answer(200, { userId: "u1" })); vi.stubGlobal("fetch", f);
    const { rerender } = render(<SessionGuard userId="u1" renderToken="t1" onLeave={() => undefined} />);
    hide(); show();
    await waitFor(() => expect(refresh).toHaveBeenCalledTimes(1));
    expect(screen.getByTestId("session-cover").getAttribute("data-state")).toBe("refreshing");
    act(() => { screen.getByRole("button", { name: /try again/i }).click(); });
    await waitFor(() => expect(refresh).toHaveBeenCalledTimes(2));
    expect(f).toHaveBeenCalledTimes(2);
    rerender(<SessionGuard userId="u1" renderToken="t2" onLeave={() => undefined} />);
    await waitFor(() => expect(screen.queryByTestId("session-cover")).toBeNull());
  });
  it("a visibility event and a pageshow for the same return ask once", async () => {
    const d = deferred(); const f = vi.fn(() => d.promise); vi.stubGlobal("fetch", f);
    render(<SessionGuard userId="u1" renderToken="t1" onLeave={() => undefined} />);
    hide(); show(); restore();
    await act(async () => { await Promise.resolve(); });
    expect(f).toHaveBeenCalledTimes(1);
  });
  it("a late answer to an older check, or a second suspension, can never lift the cover", async () => {
    const first = deferred(); const second = deferred();
    const f = vi.fn().mockReturnValueOnce(first.promise).mockReturnValueOnce(second.promise); vi.stubGlobal("fetch", f);
    const { rerender } = render(<SessionGuard userId="u1" renderToken="t1" onLeave={() => undefined} />);
    hide(); show();
    await waitFor(() => expect(f).toHaveBeenCalledTimes(1));
    hide(); // the app is left again while the first answer is pending
    await act(async () => { first.resolve(answer(200, { userId: "u1" })); });
    expect(refresh).not.toHaveBeenCalled(); // the old answer is ignored
    expect(covered()).toBe(true);
    rerender(<SessionGuard userId="u1" renderToken="t-unrelated" onLeave={() => undefined} />);
    expect(covered()).toBe(true); // an unrelated re-render does not lift it either
    show();
    await waitFor(() => expect(f).toHaveBeenCalledTimes(2));
    await act(async () => { second.resolve(answer(200, { userId: "u1" })); });
    await waitFor(() => expect(refresh).toHaveBeenCalledTimes(1));
    rerender(<SessionGuard userId="u1" renderToken="t-fresh" onLeave={() => undefined} />);
    await waitFor(() => expect(covered()).toBe(false));
  });
  it("leaves for sign-in when the session ended and for the current account on a switch (even after a short absence with a delayed answer)", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => answer(0, {}, "opaqueredirect")));
    const leave = vi.fn();
    render(<SessionGuard userId="u1" renderToken="t1" onLeave={leave} />);
    hide(); show();
    await waitFor(() => expect(leave).toHaveBeenCalledWith(expect.stringMatching(/^\/login\?next=/)));
    cleanup();
    const d = deferred(); vi.stubGlobal("fetch", vi.fn(() => d.promise));
    const leave2 = vi.fn();
    render(<SessionGuard userId="u1" renderToken="t1" onLeave={leave2} />);
    hide(); show();
    expect(covered()).toBe(true); // while the answer is delayed the first person's page stays hidden
    await act(async () => { d.resolve(answer(200, { userId: "other" })); });
    await waitFor(() => expect(leave2).toHaveBeenCalledWith("/"));
    expect(refresh).not.toHaveBeenCalled();
  });
  it("a temporary failure (503) keeps the page covered with its own wording, never a sign-out; Try again recovers", async () => {
    const f = vi.fn().mockResolvedValueOnce(answer(503)).mockResolvedValueOnce(answer(200, { userId: "u1" }));
    vi.stubGlobal("fetch", f);
    const leave = vi.fn();
    const { rerender } = render(<SessionGuard userId="u1" renderToken="t1" onLeave={leave} />);
    hide(); show();
    const text = await screen.findByText(/could not confirm your session/i);
    expect(text.textContent).not.toMatch(/ended|sign in|no access/i);
    expect(covered()).toBe(true);
    expect(leave).not.toHaveBeenCalled();
    act(() => { screen.getByRole("button", { name: /^try again$/i }).click(); });
    await waitFor(() => expect(refresh).toHaveBeenCalledTimes(1));
    rerender(<SessionGuard userId="u1" renderToken="t2" onLeave={leave} />);
    await waitFor(() => expect(screen.queryByTestId("session-cover")).toBeNull());
  });
  it("offline: stays covered, asks nothing, and checks again when the connection returns", async () => {
    const f = vi.fn().mockResolvedValue(answer(200, { userId: "u1" }));
    vi.stubGlobal("fetch", f);
    Object.defineProperty(navigator, "onLine", { value: false, configurable: true });
    const { rerender } = render(<SessionGuard userId="u1" renderToken="t1" onLeave={() => undefined} />);
    hide(); show();
    await waitFor(() => expect(screen.getByTestId("session-cover").getAttribute("data-state")).toBe("offline"));
    expect(f).not.toHaveBeenCalled();
    expect(covered()).toBe(true);
    Object.defineProperty(navigator, "onLine", { value: true, configurable: true });
    act(() => { window.dispatchEvent(new Event("online")); });
    await waitFor(() => expect(refresh).toHaveBeenCalledTimes(1));
    rerender(<SessionGuard userId="u1" renderToken="t2" onLeave={() => undefined} />);
    await waitFor(() => expect(screen.queryByTestId("session-cover")).toBeNull());
  });
  it("a restored page (back/forward cache) is treated the same way", async () => {
    const d = deferred(); vi.stubGlobal("fetch", vi.fn(() => d.promise));
    render(<SessionGuard userId="u1" renderToken="t1" onLeave={() => undefined} />);
    restore();
    expect(await screen.findByTestId("session-cover")).toBeTruthy();
    expect(covered()).toBe(true);
  });
  it("the cover rule is instant: no easing can leave an element visible or clickable for a moment after the cover is set", () => {
    const css = readFileSync(path.join(__dirname, "../../app/globals.css"), "utf8");
    const rule = css.match(/html\[data-session-cover\] body > \*:not\(\[data-session-cover-ui\]\),[^{]*\{[^}]*\}/)?.[0] ?? "";
    expect(rule).toMatch(/visibility: hidden !important/);
    expect(rule).toMatch(/pointer-events: none !important/);
    expect(rule).toMatch(/transition: none !important/);
    expect(rule).toMatch(/\* \{/); // reaches every descendant, not only the top-level wrappers
  });
  it("no polling and no timers: only events trigger a check", () => {
    const src = readFileSync(path.join(__dirname, "session-guard.tsx"), "utf8").replace(/\/\*[\s\S]*?\*\//g, "");
    expect(src).not.toMatch(/setInterval\(|setTimeout\(/);
  });
});
