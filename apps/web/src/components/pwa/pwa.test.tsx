// @vitest-environment jsdom
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
const refresh = vi.fn();
/** The number each page read carried (written into the cookie just before router.refresh); the layout echoing it is that read being applied. */
const sent: string[] = [];
const cookie = () => document.cookie.match(/os_read=([^;]+)/)?.[1] ?? "";
vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh }) }));
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { InstallEntry, InstallSheet, type BeforeInstallPromptEvent } from "./install-sheet";
import { ConnectionStatus, VERSION_CHECK_MIN_GAP_MS } from "./connection-status";
import { getWriteState, markWriteFailed, resetWriteStateForTests } from "@/lib/pwa/write-tracker";
import { resetInstallPromptForTests } from "@/lib/pwa/install-prompt";
import jsQR from "jsqr";
import { PNG } from "pngjs";

beforeAll(() => {
  // jsdom has no <dialog> modal support
  HTMLDialogElement.prototype.showModal = function () { this.setAttribute("open", ""); };
  HTMLDialogElement.prototype.close = function () { this.removeAttribute("open"); };
});
afterEach(() => { cleanup(); resetInstallPromptForTests(); });

const IPHONE = "Mozilla/5.0 (iPhone; CPU iPhone OS 17_5 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.5 Mobile/15E148 Safari/604.1";

describe("Install Enginious OS entry", () => {
  it("is one menu item that opens a sheet with the steps for this device and other devices", () => {
    render(<InstallEntry qrUrl={null} userAgent={IPHONE} maxTouchPoints={5} standalone={false} />);
    fireEvent.click(screen.getByTestId("install-entry"));
    expect(screen.getByTestId("install-sheet").textContent).toMatch(/Add to Home Screen/i);
    expect(screen.queryByTestId("install-native")).toBeNull(); // no browser prompt available
    fireEvent.click(screen.getByTestId("install-others-toggle"));
    expect(screen.getByTestId("install-others").textContent).toMatch(/Edge|Chrome/);
  });
  it("is hidden inside the installed app", () => {
    render(<InstallEntry qrUrl={null} userAgent={IPHONE} maxTouchPoints={5} standalone />);
    expect(screen.queryByTestId("install-entry")).toBeNull();
  });
  it("offers the browser's own install action only once the browser says it can, and only after the person opens the sheet", async () => {
    render(<InstallEntry qrUrl={null} userAgent="Mozilla/5.0 (Windows NT 10.0) Chrome/130 Safari/537.36" maxTouchPoints={0} standalone={false} />);
    const prompt = vi.fn().mockResolvedValue(undefined);
    const ev = Object.assign(new Event("beforeinstallprompt", { cancelable: true }), { prompt, userChoice: Promise.resolve({ outcome: "accepted" as const }) });
    act(() => { window.dispatchEvent(ev); });
    expect(prompt).not.toHaveBeenCalled(); // never installs by itself
    fireEvent.click(screen.getByTestId("install-entry"));
    fireEvent.click(screen.getByTestId("install-native"));
    await waitFor(() => expect(prompt).toHaveBeenCalledTimes(1));
    await waitFor(() => expect(screen.getByTestId("install-message").textContent).toMatch(/Installing/));
  });
  it("hides after the browser reports the app installed", () => {
    render(<InstallEntry qrUrl={null} userAgent={IPHONE} maxTouchPoints={5} standalone={false} />);
    act(() => { window.dispatchEvent(new Event("appinstalled")); });
    expect(screen.queryByTestId("install-entry")).toBeNull();
  });
});

describe("two mounted account menus (sidebar and drawer)", () => {
  const UA = "Mozilla/5.0 (Windows NT 10.0) Chrome/130 Safari/537.36";
  function twoMenus() {
    return render(
      <>
        <div><div role="menu" id="m1"><InstallEntry qrUrl={null} userAgent={UA} maxTouchPoints={0} standalone={false} /></div></div>
        <div><div role="menu" id="m2"><InstallEntry qrUrl={null} userAgent={UA} maxTouchPoints={0} standalone={false} /></div></div>
      </>,
    );
  }
  it("a spent install prompt is gone from BOTH menus, so it cannot be used twice (for example after resizing)", async () => {
    twoMenus();
    const prompt = vi.fn().mockResolvedValue(undefined);
    act(() => { window.dispatchEvent(Object.assign(new Event("beforeinstallprompt", { cancelable: true }), { prompt, userChoice: Promise.resolve({ outcome: "accepted" as const }) })); });
    const [first, second] = screen.getAllByTestId("install-entry");
    fireEvent.click(first!);
    fireEvent.click(screen.getByTestId("install-native"));
    await waitFor(() => expect(prompt).toHaveBeenCalledTimes(1));
    fireEvent.click(screen.getAllByRole("button", { name: /close/i })[0]!);
    await waitFor(() => expect(screen.queryByTestId("install-sheet")).toBeNull());
    fireEvent.click(second!);
    expect(screen.getByTestId("install-sheet")).toBeTruthy();
    expect(screen.queryByTestId("install-native")).toBeNull(); // not offered again
    expect(prompt).toHaveBeenCalledTimes(1);
  });
  it("closing the sheet returns the keyboard to the account button of the menu that opened it", async () => {
    render(
      <div>
        <button aria-expanded="false" data-testid="trigger-1">Account</button>
        <div role="menu"><InstallEntry qrUrl={null} userAgent={UA} maxTouchPoints={0} standalone={false} /></div>
      </div>,
    );
    fireEvent.click(screen.getByTestId("install-entry"));
    fireEvent.click(screen.getAllByRole("button", { name: /close/i })[0]!);
    await waitFor(() => expect(document.activeElement).toBe(screen.getByTestId("trigger-1")));
  });
});

describe("phone QR", () => {
  const noop = () => undefined;
  it("is not drawn without an owner-approved address", () => {
    render(<InstallSheet open onClose={noop} platform="windows-chromium" nativePrompt={null as BeforeInstallPromptEvent | null} onNativeDone={noop} qrUrl={null} />);
    expect(screen.queryByTestId("install-qr-section")).toBeNull();
  });
  it("draws a code for exactly the approved address when one is supplied (local test address)", async () => {
    render(<InstallSheet open onClose={noop} platform="windows-chromium" nativePrompt={null} onNativeDone={noop} qrUrl="https://qr-test.invalid/" />);
    const img = await screen.findByTestId("install-qr");
    expect(img.getAttribute("src")).toMatch(/^data:image\/png;base64,/);
    expect(img.getAttribute("alt")).toContain("https://qr-test.invalid/");
    // Decode the code that is actually rendered in the sheet: it must carry exactly the approved address and nothing else.
    const png = PNG.sync.read(Buffer.from(String(img.getAttribute("src")).split(",")[1]!, "base64"));
    const decoded = jsQR(new Uint8ClampedArray(png.data), png.width, png.height);
    expect(decoded?.data).toBe("https://qr-test.invalid/");
  });
});

describe("a save of uncertain outcome stays locked until the page has been read again", () => {
  const same = { kind: "same" } as const;
  const held = () => getWriteState().held;
  const defer = <T,>() => { let resolve: (v: T) => void = () => undefined; const promise = new Promise<T>((r) => { resolve = r; }); return { promise, resolve }; };
  beforeEach(() => { refresh.mockImplementation(() => { sent.push(cookie()); }); });
  afterEach(() => { resetWriteStateForTests(); refresh.mockReset(); sent.length = 0; });
  it("the identity answer alone does not release it; only the fresh page applied does, and Check again changes nothing while waiting", async () => {
    const a = defer<{ kind: "same" }>();
    const ask = vi.fn(() => a.promise);
    const { rerender } = render(<ConnectionStatus build={null} userId="u1" readMark="" ask={ask} />);
    act(() => markWriteFailed(false));
    expect(held()).toBe(true);
    await waitFor(() => expect(ask).toHaveBeenCalledTimes(1));
    expect(screen.getByTestId("reconcile-notice").textContent).toMatch(/We’re checking whether your last action was saved/);
    expect(screen.getByTestId("reconcile-notice").textContent).not.toMatch(/now shows what is saved|You’re clocked|clocked in\./);
    await act(async () => { a.resolve(same); });
    expect(refresh).toHaveBeenCalledTimes(1);
    expect(held()).toBe(true); // asked for the page, not yet applied
    expect(screen.queryByTestId("reconciled-notice")).toBeNull();
    act(() => { screen.getByRole("button", { name: "Check again" }).click(); });
    await waitFor(() => expect(ask).toHaveBeenCalledTimes(2));
    expect(held()).toBe(true);
    rerender(<ConnectionStatus build={null} userId="u1" readMark="" ask={ask} />); // same token: nothing fresh
    expect(held()).toBe(true);
  });
  it("a failed read keeps it locked, says so, and Check again then releases it once the fresh page is applied", async () => {
    const ask = vi.fn().mockResolvedValueOnce({ kind: "unavailable" }).mockResolvedValueOnce(same);
    const { rerender } = render(<ConnectionStatus build={null} userId="u1" readMark="" ask={ask} />);
    act(() => markWriteFailed(false));
    await waitFor(() => expect(screen.getByTestId("reconcile-notice").textContent).toMatch(/couldn’t check whether/));
    expect(held()).toBe(true);
    act(() => { screen.getByRole("button", { name: "Check again" }).click(); });
    await waitFor(() => expect(refresh).toHaveBeenCalledTimes(1));
    expect(held()).toBe(true);
    rerender(<ConnectionStatus build={null} userId="u1" readMark={sent[0]} ask={ask} />);
    await waitFor(() => expect(held()).toBe(false));
    expect(getWriteState().reconciled).toBe(true);
    expect(screen.getByTestId("reconciled-notice").textContent).toMatch(/now shows what is saved/);
  });
  it("a read that belongs to an older loss can never release a newer one", async () => {
    const ask = vi.fn().mockResolvedValue(same);
    const { rerender } = render(<ConnectionStatus build={null} userId="u1" readMark="" ask={ask} />);
    act(() => markWriteFailed(false));
    await waitFor(() => expect(refresh).toHaveBeenCalledTimes(1)); // read asked for loss number 1
    act(() => markWriteFailed(false)); // a newer loss happens before that read arrives
    expect(getWriteState().holdId).toBe(2);
    rerender(<ConnectionStatus build={null} userId="u1" readMark={sent[0]} ask={ask} />); // the OLD read arrives
    expect(held()).toBe(true); // still locked: it was not a read for the newer loss
    await waitFor(() => expect(refresh).toHaveBeenCalledTimes(2)); // a new read was asked for
    rerender(<ConnectionStatus build={null} userId="u1" readMark={sent[1]} ask={ask} />);
    await waitFor(() => expect(held()).toBe(false));
  });
});

describe("connection and version notices", () => {
  it("catches the browser's install prompt from the moment the shell loads, before any menu is opened", async () => {
    resetInstallPromptForTests();
    render(<ConnectionStatus build="a" checkVersion={async () => null} />);
    const prompt = vi.fn(async () => undefined);
    act(() => { window.dispatchEvent(Object.assign(new Event("beforeinstallprompt", { cancelable: true }), { prompt, userChoice: Promise.resolve({ outcome: "accepted" as const }) })); });
    // the account menu is mounted only afterwards (it is built when the menu is first opened)
    render(<div><div role="menu"><InstallEntry qrUrl={null} userAgent="Mozilla/5.0 (Windows NT 10.0) Chrome/130 Safari/537.36" maxTouchPoints={0} standalone={false} /></div></div>);
    fireEvent.click(screen.getByTestId("install-entry"));
    expect(await screen.findByTestId("install-native")).toBeTruthy();
  });
  it("says so when offline, clears on reconnect, and promises nothing queued", () => {
    render(<ConnectionStatus build="a" checkVersion={async () => null} />);
    expect(screen.queryByTestId("offline-notice")).toBeNull();
    Object.defineProperty(navigator, "onLine", { value: false, configurable: true });
    act(() => { window.dispatchEvent(new Event("offline")); });
    expect(screen.getByTestId("offline-notice").textContent).toMatch(/offline/i);
    expect(screen.getByTestId("offline-notice").textContent).toMatch(/cannot be saved/i);
    Object.defineProperty(navigator, "onLine", { value: true, configurable: true });
    act(() => { window.dispatchEvent(new Event("online")); });
    expect(screen.queryByTestId("offline-notice")).toBeNull();
  });
  it("shows a never-forcing notice when the server runs a different build, checked only on return to the app", async () => {
    const reload = vi.fn();
    Object.defineProperty(window, "location", { value: { ...window.location, reload }, configurable: true });
    const check = vi.fn().mockResolvedValue("b");
    let t = 1_000_000;
    render(<ConnectionStatus build="a" checkVersion={check} now={() => t} />);
    expect(check).not.toHaveBeenCalled(); // no check at load and no timer
    act(() => { document.dispatchEvent(new Event("visibilitychange")); });
    await waitFor(() => expect(screen.getByTestId("new-version-notice")).toBeTruthy());
    expect(reload).not.toHaveBeenCalled();
    // not asked again within the minimum gap
    act(() => { document.dispatchEvent(new Event("visibilitychange")); });
    expect(check).toHaveBeenCalledTimes(1);
    t += VERSION_CHECK_MIN_GAP_MS + 1;
    act(() => { document.dispatchEvent(new Event("visibilitychange")); });
    await waitFor(() => expect(check).toHaveBeenCalledTimes(2));
  });
  it("stays quiet when the build matches, the check fails, or the build is unknown", async () => {
    const same = vi.fn().mockResolvedValue("a");
    const { unmount } = render(<ConnectionStatus build="a" checkVersion={same} now={() => 1} />);
    act(() => { document.dispatchEvent(new Event("visibilitychange")); });
    await waitFor(() => expect(same).toHaveBeenCalled());
    expect(screen.queryByTestId("new-version-notice")).toBeNull();
    unmount();
    const bad = vi.fn().mockRejectedValue(new Error("x"));
    render(<ConnectionStatus build="a" checkVersion={bad} now={() => 1} />);
    act(() => { document.dispatchEvent(new Event("visibilitychange")); });
    await waitFor(() => expect(bad).toHaveBeenCalled());
    expect(screen.queryByTestId("new-version-notice")).toBeNull();
  });
});
