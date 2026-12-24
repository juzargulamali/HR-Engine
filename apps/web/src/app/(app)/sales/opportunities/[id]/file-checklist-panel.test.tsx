import { describe, expect, it, vi } from "vitest";

// The panel hands the checklist the database's per-file Microsoft state. A failed or malformed read is reported as failed (never empty, never "current").
const rpc = vi.fn();
vi.mock("@/lib/supabase/server", () => ({ createClient: async () => ({ rpc: (f: string, a: object) => rpc(f, a) }) }));
vi.mock("@/lib/actions/fileWorkspace", () => ({ getWorkspaceView: async () => ({ mode: "ready", canOpen: true }) }));
vi.mock("@/lib/crm/file-requests-data", () => ({ loadFileRequests: async () => ({ kind: "ok", requests: [] }) }));
vi.mock("./parts", () => ({ Panel: (p: { children: unknown }) => p.children }));
vi.mock("@/components/workspace/states", () => ({ LoadError: () => null }));
vi.mock("@/components/files/workspace-controls", () => ({ WorkspaceControls: () => null }));
vi.mock("@/components/fm1/job-folder-slot", () => ({ Fm1JobFolderSlot: () => null }));
vi.mock("@/components/fm2/sales-files", () => ({ Fm2SalesFiles: () => null }));
vi.mock("./file-checklist-list", () => ({ FileChecklistList: () => null }));
import { FileChecklistPanel } from "./file-checklist-panel";

const view = { opp: { id: "o" }, detail: { files: [] }, ctx: { userId: "u" }, canEdit: true, isLost: false, failed: new Set(), people: [] } as never;
async function props() {
  const el = (await FileChecklistPanel({ view })) as { props: { children: unknown } };
  const kids = ([] as unknown[]).concat(el.props.children as never);
  const list = kids.find((k) => k && typeof k === "object" && (k as { props?: { cloud?: unknown } }).props && "cloud" in (k as { props: object }).props) as { props: { cloud: Record<string, string>; cloudFailed: boolean } };
  return list.props;
}
describe("FileChecklistPanel cloud states", () => {
  it("passes states (including unknown) through", async () => {
    rpc.mockResolvedValue({ data: [{ file_id: "a", state: "unknown" }, { file_id: "b", state: "changed" }], error: null });
    expect(await props()).toMatchObject({ cloud: { a: "unknown", b: "changed" }, cloudFailed: false });
  });
  it("an error, a thrown call or a malformed answer is cloudFailed", async () => {
    rpc.mockResolvedValue({ data: null, error: { message: "boom" } }); expect(await props()).toMatchObject({ cloud: {}, cloudFailed: true });
    rpc.mockRejectedValue(new Error("x")); expect(await props()).toMatchObject({ cloudFailed: true });
    rpc.mockResolvedValue({ data: "nope", error: null }); expect(await props()).toMatchObject({ cloudFailed: true });
    rpc.mockResolvedValue({ data: [null, { file_id: 1, state: "changed" }, { file_id: "c", state: "current" }], error: null }); expect(await props()).toMatchObject({ cloud: { c: "current" }, cloudFailed: false });
  });
});
