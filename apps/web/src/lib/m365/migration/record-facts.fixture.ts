// TEST SUPPORT ONLY (never imported by the tool): a stand-in for the owner's independent record export, built from a list of fixture rows. A real run uses --record-facts with the database's own export.
import type { MigrationRow } from "./migrate";
import { GROUP_OF } from "../private-store";
import { pathParent, rowProblem, type RecordFact, type RecordFacts } from "./validity";
/** One fixture row as the owner's export of the old tables would state it (the row is the truth in a fixture; a real export comes from the old tables). */
export const factOf = (r: MigrationRow): RecordFact => ({ companyId: r.companyId, parentId: rowProblem(r) ? r.path.split("/")[1] : pathParent(r), sourceKey: r.key, purpose: r.purpose, slot: r.slot ?? "file", restricted: GROUP_OF[r.family] !== "shared" });
export const factsFromRows = (all: () => MigrationRow[]): RecordFacts => async (family, id) => {
  const r = all().find((x) => x.family === family && x.recordId.toLowerCase() === id.toLowerCase());
  return r ? factOf(r) : null;
};
