/**
 * Which "how to install" instructions fit this device. Detection is by user agent only (a hint, never proof): the person can always open "Other devices". Nothing here claims an app is
 * installed; the only installed signal used is the browser's own standalone display mode.
 */
export type PlatformKey = "windows-chromium" | "mac-safari" | "mac-chrome" | "ios-safari" | "ios-other" | "android-chrome" | "other";

export interface InstallGuide {
  key: PlatformKey;
  title: string;
  steps: string[];
  /** Said when this browser cannot install at all: the ordinary browser tab keeps working. */
  fallback?: string;
}

export const INSTALL_GUIDES: Record<PlatformKey, InstallGuide> = {
  "windows-chromium": { key: "windows-chromium", title: "Edge or Chrome on Windows", steps: ["Open Enginious OS in Edge or Chrome.", "Press the Install button in the address bar, or open the browser menu (three dots) and choose Apps (Edge) or Cast, save and share (Chrome), then Install Enginious OS.", "Confirm Install. Enginious OS then opens in its own window and appears in the Start menu."] },
  "mac-safari": { key: "mac-safari", title: "Safari on Mac", steps: ["Open Enginious OS in Safari (macOS Sonoma 14 or newer).", "Choose File, then Add to Dock.", "Confirm the name Enginious OS and choose Add. It then opens from the Dock in its own window."], fallback: "On an older macOS, Safari cannot install web apps: keep using Enginious OS in a browser tab, or use Chrome or Edge." },
  "mac-chrome": { key: "mac-chrome", title: "Chrome or Edge on Mac", steps: ["Open Enginious OS in Chrome or Edge.", "Press the Install button in the address bar, or open the browser menu (three dots), choose Cast, save and share, then Install Enginious OS.", "Confirm Install. It opens in its own window and appears in Launchpad."] },
  "ios-safari": { key: "ios-safari", title: "Safari on iPhone or iPad", steps: ["Open Enginious OS in Safari.", "Tap the Share button (the square with an arrow).", "Choose Add to Home Screen, then Add.", "Open Enginious OS from the new Home Screen icon."] },
  "ios-other": { key: "ios-other", title: "iPhone or iPad", steps: ["Open this address in Safari (other iPhone browsers may not offer Add to Home Screen).", "Tap Share, then Add to Home Screen, then Add."], fallback: "Until then Enginious OS works normally in your current browser." },
  "android-chrome": { key: "android-chrome", title: "Chrome on Android", steps: ["Open Enginious OS in Chrome.", "Tap the Install button if it is shown, or open the menu (three dots) and choose Install app (or Add to Home screen).", "Confirm. Enginious OS appears with your apps."] },
  other: { key: "other", title: "This browser", steps: ["Look for an Install or Add to Home Screen option in your browser's menu."], fallback: "If there is none, keep using Enginious OS in a browser tab: everything works there." },
};

export const GUIDE_ORDER: PlatformKey[] = ["windows-chromium", "mac-safari", "mac-chrome", "ios-safari", "android-chrome"];

export function detectPlatform(ua: string, maxTouchPoints = 0): PlatformKey {
  const u = ua || "";
  const iPadOs = /Macintosh/.test(u) && maxTouchPoints > 1; // iPadOS reports a Mac user agent
  if (/iPhone|iPad|iPod/.test(u) || iPadOs) {
    return /CriOS|FxiOS|EdgiOS|OPiOS/.test(u) ? "ios-other" : "ios-safari";
  }
  if (/Android/.test(u)) return /Chrome\//.test(u) && !/SamsungBrowser|OPR\//.test(u) ? "android-chrome" : "other";
  if (/Windows/.test(u)) return /Edg\/|Chrome\//.test(u) ? "windows-chromium" : "other";
  if (/Macintosh/.test(u)) {
    if (/Edg\/|Chrome\//.test(u)) return "mac-chrome";
    return /Safari\//.test(u) ? "mac-safari" : "other";
  }
  return "other";
}

/** True only when the browser itself says the page runs as an installed app (the sole signal for "already installed"). */
export function isStandaloneDisplay(win: { matchMedia?: (q: string) => { matches: boolean }; navigator?: { standalone?: boolean } }): boolean {
  try {
    if (win.matchMedia?.("(display-mode: standalone)").matches) return true;
    if (win.matchMedia?.("(display-mode: window-controls-overlay)").matches) return true;
  } catch {
    /* ignore */
  }
  return win.navigator?.standalone === true;
}
