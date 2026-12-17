import { describe, expect, it } from "vitest";
import { checkUpload, looksLikeSignedUrl, MEDIA_MAX_BYTES, offeredRoles, previewKind, sizeText, typeText } from "./media";

describe("previewKind", () => {
  it("decides from the stored type alone", () => {
    expect(previewKind("image/png")).toBe("image");
    expect(previewKind("IMAGE/JPEG")).toBe("image");
    expect(previewKind("image/webp; charset=x")).toBe("image");
    expect(previewKind("application/pdf")).toBe("pdf");
    expect(previewKind("application/vnd.openxmlformats-officedocument.wordprocessingml.document")).toBe("other");
    expect(previewKind(null)).toBe("other");
    expect(previewKind("image/svg+xml")).toBe("other");      // never rendered inline: svg can carry script
    expect(previewKind("application/pdf", "link")).toBe("link");
  });
});
describe("sizeText and typeText", () => {
  it("reads sizes in plain units and gives nothing for a link", () => {
    expect(sizeText(null)).toBe("");
    expect(sizeText(512)).toBe("512 B");
    expect(sizeText(2048)).toBe("2 KB");
    expect(sizeText(3.4 * 1024 * 1024)).toBe("3.4 MB");
    expect(sizeText(12 * 1024 * 1024)).toBe("12 MB");
    expect(sizeText(-1)).toBe("");
  });
  it("names the type", () => {
    expect(typeText("application/pdf")).toBe("PDF");
    expect(typeText("application/x-unknown")).toBe("File");
    expect(typeText(null, "link")).toBe("Link");
  });
});
describe("checkUpload (the same rule the server applies)", () => {
  it("accepts an allowed file", () => expect(checkUpload({ name: "a.pdf", size: 1000, type: "application/pdf" })).toBeNull());
  it("asks for a file when there is none or it is empty", () => {
    expect(checkUpload(null)).toBe("Choose a file to upload.");
    expect(checkUpload({ name: "a.pdf", size: 0, type: "application/pdf" })).toBe("Choose a file to upload.");
  });
  it("refuses over 20 MB, an executable and a type that does not match", () => {
    expect(checkUpload({ name: "a.pdf", size: MEDIA_MAX_BYTES + 1, type: "application/pdf" })).toMatch(/20 MB/);
    expect(checkUpload({ name: "run.exe", size: 10, type: "application/octet-stream" })).toMatch(/Executable/);
    expect(checkUpload({ name: "a.pdf", size: 10, type: "image/png" })).toMatch(/does not match/);
    expect(checkUpload({ name: "a.zip", size: 10, type: "application/zip" })).toMatch(/not allowed/);
  });
});
describe("offeredRoles", () => {
  it("keeps a fixed order, drops unknowns, falls back to reference", () => {
    expect(offeredRoles(["install_evidence", "reference", "reference"])).toEqual(["reference", "install_evidence"]);
    expect(offeredRoles([])).toEqual(["reference"]);
    expect(offeredRoles(undefined)).toEqual(["reference"]);
    expect(offeredRoles(["bogus" as never])).toEqual(["reference"]);
  });
});
describe("looksLikeSignedUrl", () => {
  it("spots a tokenised storage URL and passes ids and labels", () => {
    expect(looksLikeSignedUrl({ url: "https://x.supabase.co/storage/v1/object/sign/proj-files/a.pdf?token=abc" })).toBe(true);
    expect(looksLikeSignedUrl({ id: "l1", file_id: "f1", label: "Moodboard" })).toBe(false);
  });
});
