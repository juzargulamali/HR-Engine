import { describe, expect, it } from "vitest";
import { attentionLine, fileUseOf, workingFileStatus } from "./working-file-status";

// INT-4 / FC-2 version guidance: what the page says must never contradict the version that actually opens. The server decides which version opens (workingPolicy.ts); when the PAGE could not classify a file, it
// says nothing about the version and keeps only the facts it knows. Controls the person cannot use are never named, not even to explain their absence.
const NOT_VERSION_CLAIM = /only as (it was )?recorded|only the recorded|recorded version|latest saved version is not offered|opens only/i;
const NO_CONTROL = /Add latest file|Attach file|checklist row|on its row|document row|replace|upload again|another upload|Documents to collect/i;

describe("an unknown classification makes no claim about the version that will open", () => {
  it.each(["changed", "unknown"] as const)("state %s: only known facts plus 'We couldn't check how this file is used. Reload the page to try again.'", (state) => {
    for (const a of ["edit", "readonly", "closed"] as const) {
      const t = workingFileStatus(state, "unconfirmed", a)!.text;
      expect(t, `${state}/${a}`).toMatch(/We couldn't check how this file is used\. Reload the page to try again\./);
      expect(t, `${state}/${a}`).not.toMatch(NOT_VERSION_CLAIM); expect(t, `${state}/${a}`).not.toMatch(NO_CONTROL);
      expect(t).toMatch(state === "changed" ? /^Changed in Microsoft\./ : /^Not checked in Microsoft yet\./);
    }
  });
  it("the page lookup failed for an ordinary Other file that the server will open at v2: the guidance does not say the recorded version opens", () => {
    const use = fileUseOf("other", "unconfirmed"); expect(use).toBe("unconfirmed");
    const t = workingFileStatus("changed", use, "edit")!.text; expect(t).not.toMatch(NOT_VERSION_CLAIM); expect(t).toMatch(/Changed in Microsoft/);
    expect(attentionLine("changed", use)).not.toMatch(NOT_VERSION_CLAIM); expect(attentionLine("changed", use)).toMatch(/changed in Microsoft/i); expect(attentionLine("changed", use)).toMatch(/Reload the page to try again/);
  });
  it("Check now's line for an unconfirmed file keeps the known change, says how to retry, and makes no version claim", () => {
    for (const u of ["unconfirmed", "brief_unconfirmed"] as const) { const l = attentionLine("changed", u)!; expect(l, u).toMatch(/changed in Microsoft/); expect(l, u).toMatch(/couldn't check how this file is used.*Reload the page to try again/); expect(l, u).not.toMatch(NOT_VERSION_CLAIM); expect(l, u).not.toMatch(NO_CONTROL); }
  });
  it("a missing file keeps its known fact whatever the classification", () => { expect(workingFileStatus("missing", "unconfirmed")!.text).toMatch(/Missing in Microsoft/); expect(attentionLine("missing", "unconfirmed")).toMatch(/missing in Microsoft/); });
});

describe("a changed client brief: short, role-specific, no control, no row, no replacement flow", () => {
  it("owner or founder", () => { for (const u of ["brief", "brief_unconfirmed"] as const) expect(workingFileStatus("changed", u, "edit")!.text, u).toMatch(/^The client brief changed in Microsoft\. The recorded brief hasn't changed\. Review the new version in Microsoft\./); });
  it("reader is told whom to ask; a closed enquiry gets the facts only", () => {
    for (const u of ["brief", "brief_unconfirmed"] as const) {
      expect(workingFileStatus("changed", u, "readonly")!.text, u).toMatch(/^The client brief changed in Microsoft\. The recorded brief hasn't changed\. Ask the enquiry owner or a founder to review the new version\./);
      expect(workingFileStatus("changed", u, "closed")!.text, u).toBe("The client brief changed in Microsoft. The recorded brief hasn't changed." + (u === "brief_unconfirmed" ? " We couldn't check how this file is used. Reload the page to try again." : ""));
    }
  });
  it("no variant names a control, a row, an upload or a replacement", () => {
    for (const u of ["brief", "brief_unconfirmed"] as const) for (const a of ["edit", "readonly", "closed"] as const) { const t = workingFileStatus("changed", u, a)!.text; expect(t, `${u}/${a}`).not.toMatch(NO_CONTROL); expect(t, `${u}/${a}`).not.toMatch(/upload|no step|no row|not used automatically/i); }
  });
});

describe("Add latest file is named only on an eligible Received row, to a person who can act", () => {
  it("editor on a Received row", () => { const t = workingFileStatus("changed", "checklist", "edit")!.text; expect(t).toMatch(/Use Add latest file on its row in Documents to collect/); });
  it("reader, closed enquiry and a row that is not Received never see the label or a way to update", () => {
    for (const [u, a] of [["checklist", "readonly"], ["checklist", "closed"], ["checklist_other", "edit"], ["checklist_other", "readonly"], ["checklist_other", "closed"]] as const) {
      const t = workingFileStatus("changed", u, a)!.text; expect(t, `${u}/${a}`).not.toMatch(/Add latest file|Attach file|updated|update /); expect(t, `${u}/${a}`).toMatch(/opens only as recorded/);
    }
    expect(workingFileStatus("changed", "checklist", "readonly")!.text).toMatch(/Ask the enquiry owner or a founder to review the change\./);
    expect(workingFileStatus("changed", "checklist", "closed")!.text).not.toMatch(/Ask|owner|founder/);
  });
});
