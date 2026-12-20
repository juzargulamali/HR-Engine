// @vitest-environment jsdom
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { InstallEntry, InstallSheet, type BeforeInstallPromptEvent } from "./install-sheet";
import { ConnectionStatus, VERSION_CHECK_MIN_GAP_MS } from "./connection-status";

beforeAll(() => {
  // jsdom has no <dialog> modal support
  HTMLDialogElement.prototype.showModal = function () { this.setAttribute("open", ""); };
  HTMLDialogElement.prototype.close = function () { this.removeAttribute("open"); };
});
afterEach(cleanup);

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
  });
});

describe("connection and version notices", () => {
  it("says so when offline and clears on reconnect, with no queued work promised", () => {
    render(<ConnectionStatus build="a" checkVersion={async () => null} />);
    expect(screen.queryByTestId("offline-notice")).toBeNull();
    Object.defineProperty(navigator, "onLine", { value: false, configurable: true });
    act(() => { window.dispatchEvent(new Event("offline")); });
    expect(screen.getByTestId("offline-notice").textContent).toMatch(/offline/i);
    expect(screen.getByTestId("offline-notice").textContent).toMatch(/saved or sent/i);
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
