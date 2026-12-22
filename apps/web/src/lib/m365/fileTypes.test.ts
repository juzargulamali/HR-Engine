import { describe, expect, it } from "vitest";
import { MICROSOFT_ALLOWED_EXTENSIONS, MICROSOFT_FILE_TYPE_GROUPS, MICROSOFT_REFUSED_EXTENSIONS, suggestAlternativeName, validateMicrosoftFileName } from "./fileTypes";

describe("validateMicrosoftFileName", () => {
  it("accepts every allowed extension in every group, in any case", () => {
    for (const [group, exts] of Object.entries(MICROSOFT_FILE_TYPE_GROUPS)) for (const e of exts) {
      expect(validateMicrosoftFileName(`file.${e}`), `${group}/${e}`).toEqual({ ok: true, extension: e });
      expect(validateMicrosoftFileName(`File.${e.toUpperCase()}`).ok).toBe(true);
    }
    expect(MICROSOFT_ALLOWED_EXTENSIONS.length).toBe(new Set(MICROSOFT_ALLOWED_EXTENSIONS).size);
  });
  it("has the exact group sizes from the brief", () => {
    const n = Object.fromEntries(Object.entries(MICROSOFT_FILE_TYPE_GROUPS).map(([k, v]) => [k, v.length]));
    expect(n).toEqual({ video: 10, audio: 7, images: 13, adobeDesign: 18, animationShow: 12, unityUnreal: 6, threeD: 12, cad: 14, documents: 18, archives: 5 });
  });
  it("refuses every refused type, even in capitals", () => {
    for (const e of MICROSOFT_REFUSED_EXTENSIONS) {
      const r = validateMicrosoftFileName(`x.${e.toUpperCase()}`);
      expect(r.ok).toBe(false); if (!r.ok) expect(r.error).toMatch(/not allowed/);
    }
    expect(MICROSOFT_REFUSED_EXTENSIONS.some((e) => MICROSOFT_ALLOWED_EXTENSIONS.includes(e))).toBe(false);
  });
  it("judges a double extension by the last", () => {
    expect(validateMicrosoftFileName("invoice.pdf.exe").ok).toBe(false);
    expect(validateMicrosoftFileName("setup.exe.pdf").ok).toBe(true);
    expect(validateMicrosoftFileName("a.tar.gz").ok).toBe(true);
  });
  it("refuses an unknown extension with the owner hint", () => {
    const r = validateMicrosoftFileName("a.qqq"); expect(r.ok).toBe(false); if (!r.ok) expect(r.error).toMatch(/Ask the owner to add this type/);
  });
  it("refuses tricky names", () => {
    for (const bad of ["", "noext", ".pdf", "a/b.pdf", "a\\b.pdf", "../a.pdf", "a\u0000.pdf", "a\n.pdf", "a\u007f.pdf", 'a"b.pdf', "a*b.pdf", "a:b.pdf", "a<b.pdf", "a>b.pdf", "a?b.pdf", "a|b.pdf", "a.pdf.", "a.pdf ", " a.pdf", "x".repeat(197) + ".pdf"])
      expect(validateMicrosoftFileName(bad).ok, JSON.stringify(bad)).toBe(false);
    expect(validateMicrosoftFileName("x".repeat(196) + ".pdf").ok).toBe(true);        // 200 characters exactly
    expect(validateMicrosoftFileName("Brief v2 (final) - عربي.pdf").ok).toBe(true);
  });
});

describe("suggestAlternativeName", () => {
  it("gives name (2).ext and counts up past taken names, case-insensitively", () => {
    expect(suggestAlternativeName("a.pdf", ["a.pdf"])).toBe("a (2).pdf");
    expect(suggestAlternativeName("a.pdf", ["a.pdf", "A (2).PDF", "a (3).pdf"])).toBe("a (4).pdf");
    expect(suggestAlternativeName("a (2).pdf", ["a (2).pdf"])).toBe("a (3).pdf");
    expect(suggestAlternativeName("a.tar.gz", [])).toBe("a.tar (2).gz");
  });
});
