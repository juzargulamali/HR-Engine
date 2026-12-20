import { describe, expect, it } from "vitest";
import { detectPlatform, isStandaloneDisplay, INSTALL_GUIDES, GUIDE_ORDER } from "./platform";
import { approvedStaffInstallUrl } from "./config";

const UA = {
  win: "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/130.0 Safari/537.36 Edg/130.0",
  macSafari: "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.5 Safari/605.1.15",
  macChrome: "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/130.0 Safari/537.36",
  iphone: "Mozilla/5.0 (iPhone; CPU iPhone OS 17_5 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.5 Mobile/15E148 Safari/604.1",
  iphoneChrome: "Mozilla/5.0 (iPhone; CPU iPhone OS 17_5 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) CriOS/130.0 Mobile/15E148 Safari/604.1",
  ipad: "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.5 Safari/605.1.15",
  android: "Mozilla/5.0 (Linux; Android 14; Pixel 8) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/130.0 Mobile Safari/537.36",
};

describe("detectPlatform", () => {
  it("recognises each supported device", () => {
    expect(detectPlatform(UA.win, 0)).toBe("windows-chromium");
    expect(detectPlatform(UA.macSafari, 0)).toBe("mac-safari");
    expect(detectPlatform(UA.macChrome, 0)).toBe("mac-chrome");
    expect(detectPlatform(UA.iphone, 5)).toBe("ios-safari");
    expect(detectPlatform(UA.iphoneChrome, 5)).toBe("ios-other");
    expect(detectPlatform(UA.ipad, 5)).toBe("ios-safari"); // iPadOS reports a Mac; touch points tell it apart
    expect(detectPlatform(UA.android, 5)).toBe("android-chrome");
  });
  it("falls back to generic steps for anything else", () => {
    expect(detectPlatform("SomethingElse/1.0", 0)).toBe("other");
  });
  it("has steps for every platform", () => {
    for (const k of GUIDE_ORDER) { expect(INSTALL_GUIDES[k].steps.length).toBeGreaterThan(0); expect(INSTALL_GUIDES[k].title).toBeTruthy(); }
  });
});

describe("isStandaloneDisplay", () => {
  const win = (standalone: boolean, nav?: boolean) => ({
    matchMedia: (q: string) => ({ matches: standalone && q.includes("standalone") }),
    navigator: { standalone: nav },
  }) as never;
  it("is true inside the installed app and false in a tab", () => {
    expect(isStandaloneDisplay(win(true))).toBe(true);
    expect(isStandaloneDisplay(win(false, true))).toBe(true); // iOS Home Screen
    expect(isStandaloneDisplay(win(false))).toBe(false);
  });
});

describe("approvedStaffInstallUrl", () => {
  it("accepts only a plain https address and normalises it", () => {
    expect(approvedStaffInstallUrl("https://os.example.com")).toBe("https://os.example.com/");
    expect(approvedStaffInstallUrl("https://os.example.com/")).toBe("https://os.example.com/");
  });
  it("is unavailable when unset or unsafe (credentials, paths, queries, http)", () => {
    for (const v of [undefined, "", "  ", "http://os.example.com", "https://u:p@os.example.com", "https://os.example.com/a", "https://os.example.com/?x=1", "https://os.example.com/#h", "not a url"]) expect(approvedStaffInstallUrl(v)).toBeNull();
  });
});
