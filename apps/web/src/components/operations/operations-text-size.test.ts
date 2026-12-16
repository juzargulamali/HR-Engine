import { readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

const root = join(__dirname, "../..");
const walk = (d: string): string[] => readdirSync(d).flatMap((f) => { const p = join(d, f); return statSync(p).isDirectory() ? walk(p) : /\.tsx$/.test(f) && !/\.test\./.test(f) ? [p] : []; });
const files = [...walk(join(root, "components/operations")), ...walk(join(root, "app/(app)/operations"))];

describe("Operations text size (12px floor at the 0.9 desktop root scale)", () => {
  it("finds the Operations sources", () => expect(files.length).toBeGreaterThan(5));
  it("sets no literal font size and uses only the floored scale: text-xs (max 12px), text-os-fine/ui-sm/ui, text-sm and larger", () => {
    for (const f of files) {
      const src = readFileSync(f, "utf8");
      expect(src, f).not.toMatch(/text-\[\d/);
      expect(src, f).not.toMatch(/font-?[sS]ize/);
    }
  });
});
