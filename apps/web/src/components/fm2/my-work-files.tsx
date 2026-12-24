import { loadFm2MyWork } from "@/lib/fm2/data";
import { Fm2ExceptionList } from "./exception-list";

/** Server wrapper for Projects My Work: one read for this person, asked for project items only (the database filters BEFORE counting and paging, so Sales items can never crowd out a project blocker) (their items, plus items routed to a manager when the owner cannot act). */
export async function Fm2MyWorkFiles() {
  return <Fm2ExceptionList list={await loadFm2MyWork(undefined, undefined, { kind: "project" })} />;
}
