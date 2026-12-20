// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from "vitest";
import { announceSession, listenForSession } from "./session-channel";

/** A minimal same-origin BroadcastChannel: a message reaches the OTHER open channels of the same name, never the sender. */
const open: FakeChannel[] = []; const posted: unknown[] = [];
class FakeChannel {
  onmessage: ((e: MessageEvent) => void) | null = null; closed = false;
  constructor(public name: string) { open.push(this); }
  postMessage(data: unknown) { posted.push(data); for (const c of open) if (c !== this && !c.closed && c.name === this.name) c.onmessage?.({ data } as MessageEvent); }
  close() { this.closed = true; }
}
afterEach(() => { open.length = 0; posted.length = 0; vi.unstubAllGlobals(); });

describe("session channel", () => {
  it("one tab announces, another hears; the sender does not hear itself", () => {
    vi.stubGlobal("BroadcastChannel", FakeChannel);
    const other = vi.fn(); const stop = listenForSession(other);
    announceSession("login-page");
    announceSession("shell-loaded");
    expect(other.mock.calls).toEqual([["login-page"], ["shell-loaded"]]);
    stop(); announceSession("login-page");
    expect(other).toHaveBeenCalledTimes(2);
  });
  it("the message is one of two fixed words and carries nothing else (no id, email, token or page)", () => {
    vi.stubGlobal("BroadcastChannel", FakeChannel);
    announceSession("login-page"); announceSession("shell-loaded");
    expect(posted).toEqual(["login-page", "shell-loaded"]);
  });
  it("anything else sent on the channel is ignored", () => {
    vi.stubGlobal("BroadcastChannel", FakeChannel);
    const heard = vi.fn(); listenForSession(heard);
    const sender = new FakeChannel("enginious-os-session");
    sender.postMessage({ userId: "u1" }); sender.postMessage("sign-out-everyone"); sender.postMessage(42);
    expect(heard).not.toHaveBeenCalled();
  });
  it("a browser without BroadcastChannel is a no-op, not an error", () => {
    vi.stubGlobal("BroadcastChannel", undefined);
    expect(() => announceSession("login-page")).not.toThrow();
    expect(() => listenForSession(() => undefined)()).not.toThrow();
  });
  it("it stores nothing", () => {
    vi.stubGlobal("BroadcastChannel", FakeChannel);
    const before = [localStorage.length, sessionStorage.length, document.cookie];
    announceSession("login-page"); announceSession("shell-loaded");
    expect([localStorage.length, sessionStorage.length, document.cookie]).toEqual(before);
  });
});
