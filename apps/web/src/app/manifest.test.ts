import { describe, expect, it } from "vitest";
import manifest from "./manifest";
import { PWA_SHORTCUTS } from "@/lib/pwa/config";

describe("web app manifest", () => {
  const m = manifest();
  it("names the app and opens My Day at the root in its own window", () => {
    expect(m.name).toBe("Enginious OS");
    expect(m.short_name).toBeTruthy();
    expect(m.id).toBe("/");
    expect(m.start_url).toBe("/");
    expect(m.scope).toBe("/");
    expect(m.display).toBe("standalone");
    expect(m.theme_color).toMatch(/^#[0-9a-f]{6}$/i);
    expect(m.background_color).toMatch(/^#[0-9a-f]{6}$/i);
  });
  it("has crisp 192 and 512 icons and a separate maskable one", () => {
    const icons = m.icons ?? [];
    expect(icons.find((i) => i.sizes === "192x192" && i.purpose === "any")).toBeTruthy();
    expect(icons.find((i) => i.sizes === "512x512" && i.purpose === "any")).toBeTruthy();
    expect(icons.find((i) => i.sizes === "512x512" && i.purpose === "maskable")).toBeTruthy();
    expect(icons.every((i) => i.type === "image/png" && i.src.startsWith("/pwa/"))).toBe(true);
  });
  it("has the four quick actions, each only a relative path to an existing screen", () => {
    const sc = m.shortcuts ?? [];
    expect(sc.map((s) => s.url)).toEqual(["/attendance-clock", "/projects/work", "/approvals", "/inventory/scan"]);
    expect(sc.length).toBe(PWA_SHORTCUTS.length);
    for (const s of sc) { expect(s.url.startsWith("/")).toBe(true); expect(s.name).not.toMatch(/\d/); }
  });
  it("carries no credentials, user or tenant data and no absolute or preview address", () => {
    const text = JSON.stringify(m);
    expect(text).not.toMatch(/https?:\/\//i);
    expect(text).not.toMatch(/vercel\.app|supabase|token|secret|key|@/i);
  });
});
