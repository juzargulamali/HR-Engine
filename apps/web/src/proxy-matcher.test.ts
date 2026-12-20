import { describe, expect, it } from "vitest";
import { config } from "./proxy";

// next.js anchors the matcher source as a path-to-regexp pattern; the one
// negative-lookahead pattern we use is also a valid RegExp once anchored.
const re = new RegExp(`^${config.matcher[0]}$`);

describe("proxy matcher", () => {
  it("still protects application routes", () => {
    for (const p of ["/", "/leave", "/people-access", "/approvals", "/os-previewer"]) expect(re.test(p)).toBe(true);
  });
  it("does not run the auth proxy for the design preview (it has no database or session)", () => {
    for (const p of ["/os-preview", "/os-preview/sales", "/os-preview/sales/opportunities/OPP-2026-0041"]) expect(re.test(p)).toBe(false);
  });
});

describe("proxy matcher and the office board", () => {
  it("runs for the board and its refresh route, so a display identity is always checked", () => {
    for (const p of ["/tv", "/api/tv/board"]) expect(re.test(p)).toBe(true);
  });
});

describe("proxy matcher and the installable app", () => {
  it("serves the manifest before sign-in, and only the manifest file", () => {
    expect(re.test("/manifest.webmanifest")).toBe(false);
    for (const p of ["/manifest.webmanifest.bak", "/manifest", "/api/manifest.webmanifest"]) expect(re.test(p)).toBe(true);
  });
  it("serves the launcher icons before sign-in (static png) and nothing broader under /pwa", () => {
    for (const p of ["/pwa/icon-192.png", "/pwa/icon-512.png", "/pwa/icon-maskable-512.png", "/apple-icon.png"]) expect(re.test(p)).toBe(false);
    for (const p of ["/pwa", "/pwa/anything.html", "/sw.js", "/service-worker.js"]) expect(re.test(p)).toBe(true);
  });
  it("keeps the app, the API and the office display behind the proxy", () => {
    for (const p of ["/", "/attendance-clock", "/projects/work", "/approvals", "/inventory/scan", "/api/release-capability", "/api/tv/board", "/tv"]) expect(re.test(p)).toBe(true);
  });
});
