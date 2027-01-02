import { describe, expect, it, vi } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";

const h = vi.hoisted(() => ({ allowed: vi.fn(), files: vi.fn(), shares: vi.fn() }));
vi.mock("@/lib/actions/projectFileGovernance", () => ({ listFileShares: h.shares, shareProjectFile: vi.fn(), withdrawFileShare: vi.fn() }));
vi.mock("@/lib/supabase/server", () => ({ createClient: async () => ({ rpc: h.allowed, from: () => { const q: Record<string, unknown> = {}; for (const k of ["select", "eq", "is", "order"]) q[k] = () => q; q.limit = () => h.files(); return q; } }) }));
vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh: vi.fn() }) }));
vi.mock("@/components/workspace/states", () => ({ LoadError: ({ what }: { what: string }) => <p>Could not load {what}.</p> }));
import { FileSharePanel } from "./file-share";
import { ShareFileForm } from "./file-share-client";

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
  it("two live links to one person are each marked, a link waiting for removal says so, and an ended one says others still work", () => {
    const row = (id: string, state: string, revokePending = false) => ({ shareId: id, fileId: "file-1", fileName: "plan.pdf", recipient: "ada@example.test", revision: "r1", expiresAt: "2027-02-01T00:00:00Z", state, revokePending });
    const out = renderToStaticMarkup(<ShareFileForm projectId="p" files={[]} canShare={false} history={[row("a", "active"), row("b", "active"), row("c", "withdrawn", true)]} />);
    expect(out.match(/another link to this person also work/g)).toHaveLength(2);
    expect(out).toContain("link removal waiting"); expect(out).toContain("2 other links to this person still work");
    const solo = renderToStaticMarkup(<ShareFileForm projectId="p" files={[]} canShare={false} history={[row("a", "active")]} />);
    expect(solo).not.toMatch(/also work|still work/);
  });
  it("other links are matched by file identity: identical file names for two files never count for each other; a second live link to the same file still does", () => {
    const row = (id: string, fileId: string, state: string, revision = "r1") => ({ shareId: id, fileId, fileName: "plan.pdf", recipient: "ada@example.test", revision, expiresAt: "2027-02-01T00:00:00Z", state, revokePending: false });
    const apart = renderToStaticMarkup(<ShareFileForm projectId="p" files={[]} canShare={false} history={[row("a", "file-1", "active"), row("b", "file-2", "active")]} />);
    expect(apart).not.toMatch(/another link|other links|also work|still work/);                                  // two different files, same name and person: each has only its own link
    const ended = renderToStaticMarkup(<ShareFileForm projectId="p" files={[]} canShare={false} history={[row("a", "file-1", "withdrawn"), row("b", "file-2", "active")]} />);
    expect(ended).not.toMatch(/still work/);                                                                       // ending file 1's only link does not imply access through file 2
    const same = renderToStaticMarkup(<ShareFileForm projectId="p" files={[]} canShare={false} history={[row("a", "file-1", "active", "r1"), row("b", "file-1", "active", "r2"), row("c", "file-2", "active")]} />);
    expect(same.match(/another link to this person also work/g)).toHaveLength(2);                                  // two live links to file 1 across revisions, file 2 not counted
    const endedWithOther = renderToStaticMarkup(<ShareFileForm projectId="p" files={[]} canShare={false} history={[row("a", "file-1", "withdrawn"), row("b", "file-1", "active", "r2"), row("c", "file-1", "expired", "r3")]} />);
    expect(endedWithOther.match(/another link to this person still work/g)).toHaveLength(2);                       // the ended and the expired entry both say one live link remains
  });
});
