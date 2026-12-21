import { afterEach, describe, expect, it, vi } from "vitest";

// The layout refuses the preview with notFound(), but the response head has already been sent (the root loading boundary streams first), so the
// metadata is what a closed preview would still say about itself. Closed means silent: no title, no description.
vi.mock("./_components/shell", () => ({ PreviewShell: () => null }));
vi.mock("./os-preview.css", () => ({}));

afterEach(() => vi.unstubAllEnvs());

async function metadataFor(env: Record<string, string>) {
  vi.unstubAllEnvs();
  vi.resetModules();
  for (const [k, v] of Object.entries(env)) vi.stubEnv(k, v);
  const { generateMetadata } = await import("./layout");
  return generateMetadata();
}

describe("os-preview metadata", () => {
  it("says nothing about the preview in Production, even when opted in", async () => {
    for (const env of <Record<string, string>[]>[{ VERCEL_ENV: "production" }, { VERCEL_ENV: "production", OS_PREVIEW_ENABLED: "1" }, { VERCEL_ENV: "", NODE_ENV: "production" }]) {
      const m = await metadataFor(env);
      expect(m.title).toBeUndefined();
      expect(m.description).toBeUndefined();
      expect(m.robots).toMatchObject({ index: false, follow: false });
    }
  });
  it("names the design preview on Vercel Preview and in permitted development", async () => {
    for (const env of <Record<string, string>[]>[{ VERCEL_ENV: "preview", NODE_ENV: "production" }, { VERCEL_ENV: "", NODE_ENV: "development" }]) {
      const m = await metadataFor(env);
      expect(m.title).toBe("ENGINIOUS OS design preview");
      expect(String(m.description)).toMatch(/fictional sample data/);
    }
  });
});
