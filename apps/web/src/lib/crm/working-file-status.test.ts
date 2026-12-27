import { describe, expect, it } from "vitest";
import { fileUseOf, workingFileStatus } from "./working-file-status";

describe("INT-4: status and recovery wording beside a file", () => {
  it("a current file shows nothing; a failed read keeps the last known status and never says current", () => {
    expect(workingFileStatus("current", "ordinary")).toBeNull();
    const u = workingFileStatus("unreadable", "ordinary")!; expect(u.text).toMatch(/could not be loaded/); expect(u.text).toMatch(/last known status is kept/); expect(u.text).not.toMatch(/current version|up to date/i);
  });
  it("a standalone file with a newer version says Open uses it; it never points at a checklist or asks for a second upload", () => {
    const s = workingFileStatus("changed", "ordinary")!; expect(s.text).toMatch(/Open and Download use the latest saved version/); expect(s.text).not.toMatch(/checklist|Add latest file|upload again/i); expect(s.tone).toBe("info");
  });
  it("a checklist document names its next step at that row; a brief on no row never does (see working-file-recovery.test.ts)", () => {
    const c = workingFileStatus("changed", "checklist")!; expect(c.text).toMatch(/Add latest file on its row/); expect(c.tone).toBe("warn");
    const b = workingFileStatus("changed", "brief")!; expect(b.text).not.toMatch(/Add latest file/); expect(b.tone).toBe("warn");
  });
  it("missing, a different same-name file and unknown are told apart", () => {
    expect(workingFileStatus("missing", "ordinary")!.text).toMatch(/Missing in Microsoft.*same name is a different file/);
    expect(workingFileStatus("unknown", "checklist")!.text).toMatch(/Not checked/);
    expect(new Set(["changed", "missing", "unknown", "unreadable"].map((x) => workingFileStatus(x as never, "ordinary")!.testId)).size).toBe(4);
  });
  it("the use of a file follows the server rule: brief; a confirmed link; ordinary ONLY on a positive match (purpose other and a successful read with no row); everything else is unconfirmed", () => {
    expect(fileUseOf("brief", "linked")).toBe("checklist"); expect(fileUseOf("brief", "none")).toBe("brief"); expect(fileUseOf("brief", "unconfirmed")).toBe("brief_unconfirmed");
    expect(fileUseOf("other", "linked")).toBe("checklist"); expect(fileUseOf("other", "none")).toBe("ordinary");
    expect(fileUseOf("other", "unconfirmed")).toBe("unconfirmed");                      // a failed or incomplete checklist read is never a confirmed link and never a confirmed standalone file
    for (const p of [null, undefined, "", "something"]) expect(fileUseOf(p, "none")).toBe("unconfirmed");   // an unavailable or unknown purpose is never ordinary
  });
  it("an unconfirmed file makes no claim about the version, promises no latest version and invents no row, in every known state, cleared by a confirmed read", () => {
    for (const st of ["current", "changed", "unknown"] as const) { const s = workingFileStatus(st, "unconfirmed")!; expect(s.testId).toBe("file-status-unconfirmed"); expect(s.text).toMatch(/couldn't check how this file is used.*Reload the page to try again/); expect(s.text).not.toMatch(/Open and Download use the latest|Add latest file|only as (it was )?recorded/); }
    expect(workingFileStatus("changed", "unconfirmed")!.text).toMatch(/^Changed in Microsoft\./);        // the known fact is kept
    expect(workingFileStatus("missing", "unconfirmed")!.testId).toBe("file-status-missing");             // a known missing file stays missing
    expect(workingFileStatus("current", "ordinary")).toBeNull();                                          // recovery: the obsolete feedback is gone once the link read succeeds
  });
  it("Add latest file is offered only to a person who can use it; a read-only person is told who can act, and no row is named", () => {
    const e = workingFileStatus("changed", "checklist", true)!.text, r = workingFileStatus("changed", "checklist", false)!.text;
    expect(e).toMatch(/Use Add latest file on its row/); expect(r).not.toMatch(/Add latest file/); expect(r).toMatch(/Ask the enquiry owner or a founder to review the change/);
  });
});
