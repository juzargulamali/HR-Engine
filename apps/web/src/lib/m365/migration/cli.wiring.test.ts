import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";
import { describe, expect, it } from "vitest";

// INT-5. The migration CLI loads the `pg` client at run time (cli.ts, the disposable-database target). It must come from a DECLARED dependency of THIS package, not from a sibling package's install that happens to be hoisted.
describe("migration runner wiring", () => {
  const pkg = JSON.parse(readFileSync(path.resolve(__dirname, "../../../../package.json"), "utf8")) as { dependencies?: Record<string, string>; devDependencies?: Record<string, string> };
  it("declares the pg client (and its types) in the web package, at the version the database test package already uses", () => {
    const rls = JSON.parse(readFileSync(path.resolve(__dirname, "../../../../../../packages/rls-tests/package.json"), "utf8")) as { dependencies?: Record<string, string>; devDependencies?: Record<string, string> };
    const declared = { ...pkg.dependencies, ...pkg.devDependencies };
    expect(declared.pg).toBeTruthy(); expect(declared["@types/pg"]).toBeTruthy();
    expect(declared.pg).toBe({ ...rls.dependencies, ...rls.devDependencies }.pg);
  });
  it("resolves from this package, and the CLI source loads it by that name", () => {
    expect(() => createRequire(path.resolve(__dirname, "../../../../package.json")).resolve("pg")).not.toThrow();
    expect(readFileSync(path.resolve(__dirname, "cli.ts"), "utf8")).toMatch(/await import\("pg"\)/);
  });
});
