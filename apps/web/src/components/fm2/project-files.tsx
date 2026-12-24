import { loadFm2Items } from "@/lib/fm2/data";
import type { FileChoice, Person } from "./action-dialog";
import { Fm2MarketingHandoff } from "./marketing-handoff";
import { Fm2Requirements } from "./requirements-panel";

/** Server wrapper for a project page (Tracker, documents): the same panel, project scope. Project readers never receive commercial details from this read. The marketing hand-off shows for the project manager only (the database decides). */
export async function Fm2ProjectFiles({ projectId, people, files }: { projectId: string; people?: Person[]; files?: FileChoice[] }) {
  const list = await loadFm2Items("project", projectId);
  return <><Fm2Requirements scope="project" scopeId={projectId} list={list} people={people} files={files} title="Required project files" />{list.kind === "ok" && list.canManage && people && files ? <Fm2MarketingHandoff projectId={projectId} people={people} files={files} /> : null}</>;
}
