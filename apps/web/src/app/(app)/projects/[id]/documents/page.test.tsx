// @vitest-environment jsdom
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));
vi.mock("next/navigation", () => ({ redirect: vi.fn(), useRouter: () => ({ refresh: vi.fn() }), usePathname: () => "/", useSearchParams: () => new URLSearchParams() }));
const state = vi.hoisted(() => ({ filesError: false, plansError: false }));
type Res = { data: unknown; error: unknown };
vi.mock("@/lib/supabase/server", () => ({
  createClient: async () => {
    const chain = (res: Res) => { const c: Record<string, unknown> = {}; for (const k of ["select", "eq", "is", "order", "neq", "limit"]) c[k] = () => c; c.then = (ok: (r: Res) => unknown) => Promise.resolve(res).then(ok); return c; };
    return {
      from: (t: string) => chain(t === "proj_files" ? { data: state.filesError ? null : [], error: state.filesError ? { message: "x" } : null } : t === "proj_issued_plans" ? { data: state.plansError ? null : [], error: state.plansError ? { message: "x" } : null } : { data: [], error: null }),
      rpc: async () => ({ data: null, error: null }),
    };
  },
}));
vi.mock("./file-share", () => ({ FileSharePanel: () => null }));
vi.mock("@/lib/projects/context", () => ({ getProjectsContext: async () => ({ userId: "u1" }) }));
vi.mock("@/lib/projects/data", () => ({ loadProjectView: async () => ({ level: "details", canManage: true, isFounder: false, standing: { isMember: true }, details: { site_timezone: "UTC" }, people: [], nameOf: () => "Fictional PM", project: { id: "p1", kind: "client", status: "active", reference: "PRJ-1", pm_user_id: "u1" } }) }));
vi.mock("@/components/projects/sales-inputs-panel", () => ({ SalesInputsPanel: () => null }));
vi.mock("@/components/fm1/job-folder-slot", () => ({ Fm1JobFolderSlot: () => null }));
vi.mock("@/components/fm2/project-files", () => ({ Fm2ProjectFiles: () => null }));
vi.mock("./file-governance", () => ({ FileGovernancePanel: () => <span>ACTION:file-governance</span> }));
vi.mock("./file-forms", () => ({ AddFileForms: () => <span>ACTION:add-file</span>, OpenFileButton: () => null, RemoveFileButton: () => null }));
vi.mock("./plan-forms", () => ({ IssueTimelineForm: () => <span>ACTION:issue</span>, RecordAcceptedForm: () => null, RecordSentForm: () => null }));
vi.mock("./client-timeline-picker", () => ({ ClientTimelinePicker: () => null }));
vi.mock("./client-timeline-task-picker", () => ({ ClientTimelineTaskPicker: () => null }));
vi.mock("./plan-table", () => ({ PlanTable: () => null }));
import DocumentsPage from "./page";

const html = async () => renderToStaticMarkup(await DocumentsPage({ params: Promise.resolve({ id: "p1" }) }));

describe("Project documents: a failed read is not an empty list (PROJ-03)", () => {
  it("working reads show the honest empty states and the add action", async () => {
    state.filesError = false; state.plansError = false;
    const h = await html();
    expect(h).toContain("No files or links yet");
    expect(h).toContain("No version has been issued");
    expect(h).toContain("ACTION:add-file");
  });
  it("a failed files read says it could not load, shows no empty state and offers no add", async () => {
    state.filesError = true; state.plansError = false;
    const h = await html();
    expect(h).toContain("Could not load the project files");
    expect(h).not.toContain("No files or links yet");
    expect(h).not.toContain("ACTION:add-file");
  });
  it("a failed issued-versions read says it could not load and never claims none was issued", async () => {
    state.filesError = false; state.plansError = true;
    const h = await html();
    expect(h).toContain("Could not load the issued versions");
    expect(h).not.toContain("No version has been issued");
    expect(h).toContain("No files or links yet");        // the independent files list is unaffected
  });
});
