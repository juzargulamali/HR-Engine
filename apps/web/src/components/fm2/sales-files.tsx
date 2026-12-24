import { loadFm2Items } from "@/lib/fm2/data";
import type { FileChoice, Person } from "./action-dialog";
import { Fm2Requirements } from "./requirements-panel";

/** Server wrapper for a Sales record: one read, then the shared requirements panel. The only line a page needs. Renders nothing when the feature is off. */
export async function Fm2SalesFiles({ opportunityId, people, files }: { opportunityId: string; people?: Person[]; files?: FileChoice[] }) {
  return <Fm2Requirements scope="enquiry" scopeId={opportunityId} list={await loadFm2Items("enquiry", opportunityId)} people={people} files={files} title="Required files" />;
}
