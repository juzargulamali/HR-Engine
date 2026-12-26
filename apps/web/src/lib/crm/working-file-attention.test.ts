import { describe, expect, it } from "vitest";
import { attentionFiles, type AttentionClient } from "./working-file-attention";

const client = (o: { states?: unknown; statesError?: boolean; filesError?: boolean; reqsError?: boolean; throws?: boolean }): AttentionClient => ({
  rpc: async () => { if (o.throws) throw new Error("x"); return o.statesError ? { data: null, error: { message: "x" } } : { data: o.states ?? [], error: null }; },
  from: (t: string) => ({ select: () => { const rows = t === "crm_files" ? [{ id: "a", label: null, original_name: "site plan.pdf", purpose: "other" }, { id: "b", label: "Client brief", original_name: "b.pdf", purpose: "brief" }, { id: "c", label: null, original_name: "linked.pdf", purpose: "other" }] : [{ file_id: "c" }];
    const res = { data: rows, error: (t === "crm_files" ? o.filesError : o.reqsError) ? { message: "x" } : null }; const p: any = Promise.resolve(res);
    p.in = () => p; p.eq = () => p; return p; } }),
});
describe("INT-4: Check now names the files that need attention, each with its next step", () => {
  it("changed standalone, changed brief, changed checklist document and missing file: three different notes; current and unknown are not listed", async () => {
    const r = await attentionFiles(client({ states: [{ file_id: "a", state: "changed" }, { file_id: "b", state: "changed" }, { file_id: "c", state: "changed" }, { file_id: "x", state: "current" }, { file_id: "y", state: "unknown" }] }), "opp");
    expect(r).toEqual([{ name: "site plan.pdf", what: "a newer version was saved. Open and Download use it" }, { name: "Client brief", what: expect.stringMatching(/changed in Microsoft since it was recorded.*note beside the file/) }, { name: "linked.pdf", what: expect.stringMatching(/changed in Microsoft since it was recorded.*note beside the file/) }]);
    expect(await attentionFiles(client({ states: [{ file_id: "a", state: "missing" }] }), "opp")).toEqual([{ name: "site plan.pdf", what: expect.stringMatching(/missing in Microsoft/) }]);
  });
  it("nothing to do is an empty list; an unreadable status list is 'failed' (never an empty list that reads as all clear)", async () => {
    expect(await attentionFiles(client({ states: [{ file_id: "a", state: "current" }] }), "opp")).toEqual([]);
    for (const o of [{ statesError: true }, { throws: true }]) expect(await attentionFiles(client(o), "opp")).toBe("failed");
  });
  it("an incomplete lookup keeps every changed or missing file listed, with its use UNCONFIRMED: a failed checklist read is never 'not linked', a missing file row is never dropped", async () => {
    const r1 = await attentionFiles(client({ states: [{ file_id: "a", state: "changed" }], reqsError: true }), "opp");
    expect(r1).toEqual([{ name: "site plan.pdf", what: expect.stringMatching(/changed in Microsoft.*couldn't check how this file is used.*Reload the page to try again/) }]); expect(JSON.stringify(r1)).not.toMatch(/Open and Download use it/);
    const r2 = await attentionFiles(client({ states: [{ file_id: "a", state: "changed" }, { file_id: "z", state: "missing" }], filesError: true }), "opp");
    expect(r2).toEqual([{ name: "A file", what: expect.stringMatching(/couldn't check how this file is used/) }, { name: "A file", what: expect.stringMatching(/missing in Microsoft/) }]);
    const r3 = await attentionFiles(client({ states: [{ file_id: "ghost", state: "changed" }] }), "opp");                      // the file row was not returned (removed or not readable): listed generically
    expect(r3).toEqual([{ name: "A file", what: expect.stringMatching(/couldn't check how this file is used/) }]);
  });
});
