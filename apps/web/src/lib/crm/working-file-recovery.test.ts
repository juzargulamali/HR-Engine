import { describe, expect, it } from "vitest";
import { attentionFiles, type AttentionClient } from "./working-file-attention";
import { fileUseOf, workingFileStatus } from "./working-file-status";

// INT-4 / FC-2 recovery rule: the rule for WHICH revision opens (server, workingPolicy.ts) is separate from the evidence that a row and a control exist (this file). Add latest file is named only
// for a file that a Received row holds and only to a person who has the control; every other state gets truthful guidance that names no row, no control and no replacement workflow.
const NO_ROW_CONTROL = /Add latest file|Attach file|checklist row|on its row|Use Add/;

describe("changed standalone client brief (no row), with an unrelated row on the page", () => {
  it("never names a row or an Add latest file control, for an editor, a read-only person or a closed enquiry", () => {
    for (const a of ["edit", "readonly", "closed"] as const) {
      const s = workingFileStatus("changed", fileUseOf("brief", "none"), a)!;
      expect(s.text, a).toMatch(/^The client brief changed in Microsoft\. The recorded brief hasn't changed\./); expect(s.text, a).not.toMatch(NO_ROW_CONTROL);
    }
  });
  it("the shortest valid next step depends on the person: the owner or a founder reviews it in Microsoft and is told this screen has no replace step; a reader is told who to ask; a closed enquiry says so", () => {
    expect(workingFileStatus("changed", "brief", "edit")!.text).toMatch(/Review the new version in Microsoft\./);
    expect(workingFileStatus("changed", "brief", "readonly")!.text).toMatch(/Ask the enquiry owner or a founder to review the new version\./);
    expect(workingFileStatus("changed", "brief", "closed")!.text).not.toMatch(/Ask|owner|founder|Review/);
  });
});

describe("unreadable or incomplete checklist", () => {
  it("a brief says the link could not be confirmed, offers a working retry, and neither infers a row nor no row", () => {
    expect(fileUseOf("brief", "unconfirmed")).toBe("brief_unconfirmed");
    const s = workingFileStatus("changed", "brief_unconfirmed", "edit")!;
    expect(s.testId).toBe("file-status-unconfirmed"); expect(s.text).toMatch(/couldn't check how this file is used/); expect(s.text).toMatch(/Reload the page to try again/);
    expect(s.text).not.toMatch(/Add latest file|no document row|on its row/);
  });
  it("a read-only person gets the same neutral recovery; it names the owner or a founder, not 'someone who can edit'", () => {
    expect(workingFileStatus("changed", "brief_unconfirmed", "readonly")!.text).toMatch(/enquiry owner or a founder/); expect(workingFileStatus("changed", "unconfirmed", "readonly")!.text).not.toMatch(/Add latest file|someone who can edit/);
  });
});

describe("a genuine linked document", () => {
  it("an editor on a Received row is told to use Add latest file on that row; a peer is told to ask the enquiry owner or a founder; a closed enquiry says so", () => {
    expect(workingFileStatus("changed", fileUseOf("other", "linked"), "edit")!.text).toMatch(/Use Add latest file on its row/);
    const r = workingFileStatus("changed", "checklist", "readonly")!.text; expect(r).toMatch(/Ask the enquiry owner or a founder to review the change/); expect(r).not.toMatch(/Add latest file/);
    expect(workingFileStatus("changed", "checklist", "closed")!.text).not.toMatch(/Ask|Add latest file|update/);
  });
  it("a brief that a row holds is a linked document too (a confirmed row), not a standalone brief", () => {
    expect(fileUseOf("brief", "linked")).toBe("checklist"); expect(workingFileStatus("changed", fileUseOf("brief", "linked"), "edit")!.text).toMatch(/Use Add latest file on its row/);
  });
  it("a row that is not Received does not offer Add latest file; the guidance is truthful and names no control", () => {
    expect(fileUseOf("other", "linked_other")).toBe("checklist_other");
    for (const a of ["edit", "readonly"] as const) { const t = workingFileStatus("changed", "checklist_other", a)!.text; expect(t).toMatch(/opens only as recorded/); expect(t).not.toMatch(/Add latest file|Received/); }
  });
});

describe("ordinary Other file keeps its rule", () => {
  it("a positive match still opens the latest saved content and says so; no row or control is named", () => {
    expect(fileUseOf("other", "none")).toBe("ordinary"); const t = workingFileStatus("changed", "ordinary", "readonly")!.text; expect(t).toMatch(/Open and Download use the latest saved version/); expect(t).not.toMatch(NO_ROW_CONTROL);
  });
});

describe("Check now is neutral (the server does not know the person's controls)", () => {
  const client = (reqs: unknown, reqsError = false): AttentionClient => ({
    rpc: async () => ({ data: [{ file_id: "b", state: "changed" }, { file_id: "c", state: "changed" }, { file_id: "o", state: "changed" }], error: null }),
    from: (t: string) => ({ select: () => { const rows = t === "crm_files" ? [{ id: "b", label: "Client brief", original_name: "b.pdf", purpose: "brief" }, { id: "c", label: "Linked drawing", original_name: "c.pdf", purpose: "other" }, { id: "o", label: null, original_name: "note.pdf", purpose: "other" }] : reqs;
      const p: any = Promise.resolve({ data: rows, error: t !== "crm_files" && reqsError ? { message: "x" } : null }); p.in = () => p; p.eq = () => p; return p; } }),
  });
  it("a changed brief with no row and a changed linked document get the same neutral line that points to the note beside the file; the ordinary file keeps its own", async () => {
    const r = await attentionFiles(client([{ file_id: "c" }]), "opp"); if (r === "failed") throw new Error("failed");
    const by = Object.fromEntries(r.map((x) => [x.name, x.what]));
    for (const n of ["Client brief", "Linked drawing"]) { expect(by[n]).toMatch(/changed in Microsoft since it was recorded/); expect(by[n]).toMatch(/opens only as recorded/); expect(by[n]).toMatch(/note beside the file/); expect(by[n]).not.toMatch(NO_ROW_CONTROL); }
    expect(by["note.pdf"]).toBe("a newer version was saved. Open and Download use it");
  });
  it("a failed checklist read lists the brief as unconfirmed with the retry, never as 'no row' or 'a row'", async () => {
    const r = await attentionFiles(client([], true), "opp"); if (r === "failed") throw new Error("failed");
    for (const x of r) { expect(x.what).toMatch(/couldn't check how this file is used/); expect(x.what).toMatch(/Reload the page to try again/); expect(x.what).not.toMatch(/Add latest file|on its row/); }
  });
});
