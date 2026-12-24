import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import path from "node:path";

// Pinned, immutable test inputs (no Git history, no remote branch, no fetching). A missing file or a changed body THROWS (the tests fail; nothing is skipped).
// The files are NOT migrations: they live in packages/rls-tests/fixtures, outside supabase/migrations.
const DIR = path.join(path.dirname(new URL(import.meta.url).pathname), "../fixtures");
export const PINNED = {
  /** Session C approval decision identity migration, C head 00f9e0f94aca33dc831f39d85982f2bf42b4ffbe */
  c: { file: "20270126000200_approval_decision_identity.sql", sha256: "5fc8af8099f87a1e7e964ab418b5d23c620f2138855ec524111833540037307f", name: "20270126000200_approval_decision_identity.sql" },
  /** Session B's earlier follow-up revision as it stood at 294990e5 (version 20270126000200) */
  oldB: { file: "old_b_20270126000200_microsoft_file_management_followup.sql", sha256: "12619b050527bc9c4aa8ec449af8bae7437e14276d4173e5375627182c006028", name: "20270126000200_microsoft_file_management_followup.sql" },
} as const;
const END = "-- END FIXTURE HEADER\n";
export function pinnedSql(which: keyof typeof PINNED): string {
  const p = PINNED[which];
  const raw = readFileSync(path.join(DIR, p.file), "utf8");                 // throws when the fixture is missing
  const at = raw.indexOf(END);
  if (at < 0) throw new Error(`fixture ${p.file}: header end marker missing`);
  const body = raw.slice(at + END.length);
  const got = createHash("sha256").update(body).digest("hex");
  if (got !== p.sha256) throw new Error(`fixture ${p.file}: sha256 ${got} does not match the pinned ${p.sha256}`);
  return body;
}
