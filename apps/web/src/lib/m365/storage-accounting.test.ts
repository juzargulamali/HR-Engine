import { readdirSync, readFileSync, statSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";

// D1 / row 102: the storage switch is ONE global switch, so before it is ever turned on every place that reads or writes the old store must be accounted for, with what stops it. This test walks the app source
// and fails when a file starts using the old store without being listed here (and when a listed file stops, so the list cannot go stale). It proves the LIST; the behaviour behind each gate is proven by the
// tests named in `proof`. Fictional data only; no I/O other than reading source files.
type Gate =
  | "mode"                // the code asks the tri-state storage mode and refuses (or routes to Microsoft) before touching the old store
  | "db_write_ban"        // the database refuses the write on storage.objects once the switch is on (row 102), so the code cannot write even if it tries
  | "server_token"        // a browser upload with a one-time token that a gated server function issued
  | "reads_follow_refs"   // a read that first looks up the durable Microsoft reference and only then (when legacy reads are allowed) the old object
  | "read_only_seam"
  | "shared_helper";       // removal and upload go through the shared HR helper (hr-upload-server), which consults the mode     // a read through a seam that cannot write
type Site = { file: string; writes: boolean; reads: boolean; gates: Gate[]; proof: string };
const SITES: Site[] = [
  { file: "app/(app)/sales/opportunities/[id]/use-crm-upload.ts", writes: true, reads: false, gates: ["server_token", "db_write_ban"], proof: "crmFiles upload intent tests; microsoft_only_file_storage.rls" },
  { file: "lib/m365/send-prepared.ts", writes: true, reads: false, gates: ["server_token", "db_write_ban"], proof: "uploadAttempt.test; private-store.test" },
  { file: "lib/hr-upload-client.ts", writes: true, reads: false, gates: ["server_token", "db_write_ban"], proof: "hr upload tests; microsoft_only_file_storage.rls" },
  { file: "lib/hr-upload-server.ts", writes: true, reads: true, gates: ["mode", "db_write_ban", "reads_follow_refs"], proof: "hrMicrosoftOnly.test" },
  { file: "lib/m365/orphans.ts", writes: true, reads: false, gates: ["mode", "db_write_ban"], proof: "orphans.test (legacyWriteRefusal)" },
  { file: "lib/crm/upload-cleanup.ts", writes: true, reads: false, gates: ["mode", "db_write_ban"], proof: "crm upload-cleanup tests (legacyWriteRefusal)" },
  { file: "lib/crm/quotations/pin-assets.ts", writes: true, reads: true, gates: ["mode", "db_write_ban", "reads_follow_refs"], proof: "quotation pin tests; microsoft_only_file_storage.rls" },
  { file: "lib/crm/quotations/export/handler.ts", writes: false, reads: true, gates: ["read_only_seam"], proof: "quotation export tests" },
  { file: "lib/crm/quotations/export/images.ts", writes: false, reads: true, gates: ["reads_follow_refs"], proof: "int-quotation-reexport.test" },
  { file: "lib/crm/quotations/data.ts", writes: false, reads: true, gates: ["reads_follow_refs"], proof: "quotation data tests" },
  { file: "lib/actions/employees.ts", writes: true, reads: true, gates: ["shared_helper", "db_write_ban"], proof: "hrMicrosoftOnly.test; employees action tests" },
  { file: "lib/actions/documentLinks.ts", writes: false, reads: true, gates: ["reads_follow_refs"], proof: "documentLinks tests; legacy-resolve.test" },
  { file: "lib/actions/handoverInputs.ts", writes: false, reads: true, gates: ["reads_follow_refs"], proof: "handover input tests" },
  { file: "lib/actions/companies.ts", writes: true, reads: true, gates: ["mode", "db_write_ban"], proof: "company logo tests (microsoft_only)" },
  { file: "lib/actions/projectsFiles.ts", writes: true, reads: true, gates: ["mode", "db_write_ban", "reads_follow_refs", "server_token"], proof: "projectsFiles action tests; m365-file-governance.rls" },
  { file: "lib/actions/letters.ts", writes: true, reads: true, gates: ["mode", "db_write_ban"], proof: "letter tests (microsoft_only)" },
  { file: "lib/actions/expenses.ts", writes: true, reads: true, gates: ["shared_helper", "db_write_ban"], proof: "expense tests; hrMicrosoftOnly.test" },
  { file: "lib/actions/fileWorkspace.ts", writes: true, reads: false, gates: ["mode", "db_write_ban"], proof: "fileWorkspace tests" },
  { file: "lib/actions/reimbursements.ts", writes: true, reads: true, gates: ["shared_helper", "db_write_ban", "reads_follow_refs"], proof: "reimbursement tests" },
  { file: "lib/actions/crmFiles.ts", writes: true, reads: true, gates: ["mode", "db_write_ban", "reads_follow_refs", "server_token"], proof: "crmFiles tests" },
  { file: "lib/actions/projectsMedia.ts", writes: false, reads: true, gates: ["reads_follow_refs"], proof: "projectsMedia tests" },
];
/** The migration tool reads the old store through a guarded, read-only source and never writes it; it is accounted for by its own tests (source.ts, listing.ts, rehearsal.test). */
const TOOL_DIR = "lib/m365/migration/";

const root = path.resolve(__dirname, "../..");
const walk = (d: string): string[] => readdirSync(d).flatMap((n) => { const p = path.join(d, n); return statSync(p).isDirectory() ? walk(p) : [p]; });
const sources = walk(root).filter((p) => /\.(ts|tsx)$/.test(p) && !/\.test\.|\.fixture\./.test(p)).map((p) => path.relative(root, p).split(path.sep).join("/"));
const uses = sources.filter((f) => !f.startsWith(TOOL_DIR) && /\.storage\b/.test(readFileSync(path.join(root, f), "utf8")));
const WRITE = /uploadToSignedUrl|\.upload\(|createSignedUploadUrl|\.remove\(|\.move\(|\.copy\(|deleteRecordWithFile|removeHrFile/;

describe("every use of the old store is accounted for (storage switch accounting)", () => {
  it("lists exactly the files that use it, so a new writer or reader cannot appear unnoticed", () => {
    expect(uses.sort()).toEqual(SITES.map((s) => s.file).sort());
  });
  it("marks every file that writes or removes, names a gate for it, and a file listed as read only does not write", () => {
    for (const s of SITES) {
      const src = readFileSync(path.join(root, s.file), "utf8");
      if (WRITE.test(src)) expect(s.writes, `${s.file} writes but is listed as read only`).toBe(true);
      if (s.writes) expect(s.gates.some((g) => g === "db_write_ban"), `${s.file} has no database write ban named`).toBe(true);
      expect(s.gates.length, s.file).toBeGreaterThan(0);
      expect(s.proof.length, s.file).toBeGreaterThan(5);
    }
  });
  it("a file that says it is gated by the storage mode really consults it", () => {
    for (const s of SITES.filter((x) => x.gates.includes("mode"))) {
      const src = readFileSync(path.join(root, s.file), "utf8");
      expect(/readStorageMode|storageMode|legacyWriteRefusal|microsoft_only|microsoftOnly|storedLookup|storedOpen|privateDeps|\.mode\(/.test(src), `${s.file} names the mode gate but never consults it`).toBe(true);
    }
  });
  it("a file that goes through the shared HR helper imports it", () => {
    for (const s of SITES.filter((x) => x.gates.includes("shared_helper"))) expect(readFileSync(path.join(root, s.file), "utf8"), s.file).toMatch(/hr-upload-server/);
  });
  it("the migration tool reads through the guarded source and lister only; neither has a write", () => {
    const source = readFileSync(path.join(root, TOOL_DIR, "source.ts"), "utf8"), listing = readFileSync(path.join(root, TOOL_DIR, "listing.ts"), "utf8");
    expect(source).toMatch(/SourceWriteDenied/); expect(WRITE.test(listing)).toBe(false);
  });
});
