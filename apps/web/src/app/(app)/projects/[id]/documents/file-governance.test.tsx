import { describe, expect, it, vi } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";

const h = vi.hoisted(() => ({ removed: vi.fn(), assignees: vi.fn() }));
vi.mock("@/lib/actions/projectFileGovernance", () => ({ listRemovedFiles: h.removed, restoreProjectFile: vi.fn(), setFileAssignee: vi.fn() }));
vi.mock("@/lib/supabase/server", () => ({ createClient: async () => ({ rpc: h.assignees }) }));
vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh: vi.fn() }) }));
vi.mock("@/components/workspace/states", () => ({ LoadError: ({ what }: { what: string }) => <p>Could not load {what}.</p> }));
import { FileGovernancePanel } from "./file-governance";

const html = async (finished = false) => renderToStaticMarkup(await FileGovernancePanel({ projectId: "p", people: [{ id: "u1", name: "Fictional Ada" }, { id: "u2", name: "Fictional Bo" }], finished }));

describe("Project file governance panel (manager view)", () => {
  it("lists assigned colleagues, offers the others, and lists removed files with Restore", async () => {
    h.assignees.mockResolvedValue({ data: [{ user_id: "u1", name: "Fictional Ada", eligible: true }], error: null });
    h.removed.mockResolvedValue({ error: null, files: [{ fileId: "f1", name: "plan.pdf", kind: "cloud", removedAt: "2027-01-05T10:00:00Z" }] });
    const out = await html();
    expect(out).toContain("Stop Fictional Ada working on files"); expect(out).toContain("Fictional Bo"); expect(out).toContain("Restore plan.pdf");
  });
  it("a failed read says it could not load; it never shows 'no files' or 'no one'", async () => {
    h.assignees.mockResolvedValue({ data: null, error: { message: "x" } }); h.removed.mockResolvedValue({ error: "The removed files could not be loaded. Try again." });
    const out = await html();
    expect(out).toContain("Could not load the people working on files"); expect(out).toContain("Could not load the removed files");
    expect(out).not.toContain("No files have been removed"); expect(out).not.toContain("No one outside");
  });
  it("a finished project offers no Restore and no Add", async () => {
    h.assignees.mockResolvedValue({ data: [], error: null });
    h.removed.mockResolvedValue({ error: null, files: [{ fileId: "f1", name: "plan.pdf", kind: "file", removedAt: "2027-01-05T10:00:00Z" }] });
    const out = await html(true);
    expect(out).not.toContain("Restore plan.pdf"); expect(out).toContain("This project is finished");
  });
});
