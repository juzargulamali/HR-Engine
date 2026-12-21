// @vitest-environment jsdom
import { cleanup, render, screen, waitFor } from "@testing-library/react";
import { fireEvent } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
afterEach(cleanup);

const view = vi.fn();
const addr = vi.fn();
vi.mock("@/lib/actions/fileWorkspace", () => ({ getSubmittedCopyAddress: (...a: unknown[]) => addr(...a), getEvidenceView: (...a: unknown[]) => view(...a), recheckEvidence: vi.fn(async () => ({ ok: true, message: "Checked." })) }));
import { EvidencePanel } from "./evidence-panel";

describe("EvidencePanel", () => {
  it("shows nothing for a version that did not come from a cloud working file", async () => {
    view.mockResolvedValue({ state: "none" });
    const { container } = render(<EvidencePanel projectId="p" versionId="v" canRecheck />);
    await waitFor(() => expect(view).toHaveBeenCalled());
    expect(container.textContent).toBe("");
  });
  it.each([["pending", /cannot be approved/], ["changed", /cannot be approved/], ["withdrawn", /no longer available/]])("says plainly that a %s copy blocks approval", async (state, words) => {
    view.mockResolvedValue({ state });
    render(<EvidencePanel projectId="p" versionId="v" canRecheck />);
    expect((await screen.findByTestId(`evidence-${state}`)).textContent).toMatch(words);
  });
  it("shows the verified copy with its hash and offers a recheck only to a reviewer", async () => {
    view.mockResolvedValue({ state: "verified", canAct: true, sha256: "ab".repeat(32), sizeBytes: 91 });
    const { rerender } = render(<EvidencePanel projectId="p" versionId="v" canRecheck={false} />);
    expect((await screen.findByTestId("evidence-verified")).textContent).toMatch(/byte for byte/);
    expect(screen.queryByRole("button", { name: /Check the protected copy again/ })).toBeNull();
    rerender(<EvidencePanel projectId="p" versionId="v2" canRecheck />);
    expect(await screen.findByRole("button", { name: /Check the protected copy again/ })).toBeTruthy();
  });
  it("for an unlisted, removed or disabled record: the protected STATUS stays, no cloud identifier and no re-check are shown, and the stored file stays available", async () => {
    view.mockResolvedValue({ state: "verified", canAct: false });
    render(<EvidencePanel projectId="p" versionId="v" canRecheck />);
    const box = await screen.findByTestId("evidence-verified");
    expect(box.textContent).toMatch(/byte for byte/); expect(box.textContent).toMatch(/not available to you on this record/); expect(box.textContent).toMatch(/stored review file stays available/);
    expect(screen.queryByRole("button", { name: /Check the protected copy again/ })).toBeNull();
    expect(box.textContent).not.toMatch(/item|SHA-256/i);
  });
  it("a failed detail read keeps the protected status and says the details could not be loaded", async () => {
    view.mockResolvedValue({ state: "changed", canAct: false, detailsUnavailable: true });
    render(<EvidencePanel projectId="p" versionId="v" canRecheck />);
    const box = await screen.findByTestId("evidence-changed");
    expect(box.textContent).toMatch(/cannot be approved/); expect(box.textContent).toMatch(/details could not be loaded/);
    expect(screen.queryByRole("button", { name: /Check the protected copy again/ })).toBeNull();
  });
  it("says the evidence could not be loaded rather than showing nothing", async () => {
    view.mockRejectedValue(new Error("down"));
    render(<EvidencePanel projectId="p" versionId="v" canRecheck />);
    expect((await screen.findByTestId("evidence-unknown")).textContent).toMatch(/could not be loaded/);
  });
  it("a Microsoft metadata copy offers Open submitted file and Download to the reviewer, opens the address at once without showing it, and has no digest re-check", async () => {
    view.mockResolvedValue({ state: "verified", canAct: true, kind: "metadata", sizeBytes: 91 });
    addr.mockResolvedValue({ ok: true, address: "https://dl.example/secret", expiresAt: null, name: "cut.mp4", sizeBytes: 91 });
    const open = vi.fn(() => ({ location: { href: "" }, close: vi.fn(), opener: null })); vi.stubGlobal("open", open);
    render(<EvidencePanel projectId="p" versionId="v" canRecheck />);
    expect((await screen.findByTestId("evidence-verified")).textContent).toMatch(/same revision and size/);
    expect(screen.queryByRole("button", { name: /Check the protected copy again/ })).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Open submitted file" }));
    await waitFor(() => expect(addr).toHaveBeenCalledWith("p", "v"));
    expect(document.body.textContent).not.toMatch(/dl\.example/);
    addr.mockResolvedValue({ ok: false, state: "changed", message: "The protected copy is no longer exactly what was recorded, so it was not opened." });
    fireEvent.click(screen.getByRole("button", { name: "Download" }));
    expect(await screen.findByText(/not opened/)).toBeTruthy();
  });
  it("shows no Open for a copy of the old digest kind", async () => {
    view.mockResolvedValue({ state: "verified", canAct: true, kind: "digest", sha256: "ab".repeat(32), sizeBytes: 91 });
    render(<EvidencePanel projectId="p" versionId="v" canRecheck />);
    await screen.findByTestId("evidence-verified");
    expect(screen.queryByRole("button", { name: "Open submitted file" })).toBeNull();
  });
});
