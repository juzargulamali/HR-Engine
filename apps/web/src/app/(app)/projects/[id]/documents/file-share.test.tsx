import { describe, expect, it, vi } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";

const h = vi.hoisted(() => ({ allowed: vi.fn(), files: vi.fn(), shares: vi.fn() }));
vi.mock("@/lib/actions/projectFileGovernance", () => ({ listFileShares: h.shares, shareProjectFile: vi.fn(), withdrawFileShare: vi.fn() }));
vi.mock("@/lib/supabase/server", () => ({ createClient: async () => ({ rpc: h.allowed, from: () => { const q: Record<string, unknown> = {}; for (const k of ["select", "eq", "is", "order"]) q[k] = () => q; q.limit = () => h.files(); return q; } }) }));
vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh: vi.fn() }) }));
vi.mock("@/components/workspace/states", () => ({ LoadError: ({ what }: { what: string }) => <p>Could not load {what}.</p> }));
import { FileSharePanel } from "./file-share";

const html = async (finished = false) => { const el = await FileSharePanel({ projectId: "p", finished }); return el ? renderToStaticMarkup(el) : ""; };

describe("Share a file outside the company (panel)", () => {
  it("draws nothing for a person who is not allowed to share, or when sharing is off", async () => {
    h.allowed.mockResolvedValue({ data: false, error: null });
    expect(await html()).toBe("");
    h.allowed.mockResolvedValue({ data: null, error: { message: "x" } });
    expect(await html()).toBe("");
  });
  it("shows the form, the seven-day promise and the history with End sharing for an allowed person", async () => {
    h.allowed.mockResolvedValue({ data: true, error: null });
    h.files.mockResolvedValue({ data: [{ id: "f1", original_name: "plan.pdf" }], error: null });
    h.shares.mockResolvedValue({ error: null, shares: [{ shareId: "s1", recipient: "ada@example.test", revision: "r1", expiresAt: "2027-02-01T00:00:00Z", state: "active", revokePending: false }] });
    const out = await html();
    expect(out).toContain("Share a file outside the company"); expect(out).toContain("for 7 days"); expect(out).toContain("plan.pdf");
    expect(out).toContain("End sharing of plan.pdf with ada@example.test");
  });
  it("a failed read of the history says so and never shows 'nothing shared'; a finished project offers no new share", async () => {
    h.allowed.mockResolvedValue({ data: true, error: null }); h.files.mockResolvedValue({ data: [{ id: "f1", original_name: "plan.pdf" }], error: null });
    h.shares.mockResolvedValue({ error: "The sharing history could not be loaded." });
    const out = await html(true);
    expect(out).toContain("Could not load the sharing history"); expect(out).not.toContain("Nothing has been shared"); expect(out).toContain("nothing new can be shared"); expect(out).not.toContain("Recipient e-mail");
  });
});
