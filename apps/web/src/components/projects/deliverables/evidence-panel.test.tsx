// @vitest-environment jsdom
import { cleanup, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
afterEach(cleanup);

const view = vi.fn();
vi.mock("@/lib/actions/fileWorkspace", () => ({ getEvidenceView: (...a: unknown[]) => view(...a), recheckEvidence: vi.fn(async () => ({ ok: true, message: "Checked." })) }));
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
    view.mockResolvedValue({ state: "verified", protectedItemId: "it-1", protectedVersionId: "v-2", sha256: "ab".repeat(32), sizeBytes: 91 });
    const { rerender } = render(<EvidencePanel projectId="p" versionId="v" canRecheck={false} />);
    expect((await screen.findByTestId("evidence-verified")).textContent).toMatch(/byte for byte/);
    expect(screen.queryByRole("button", { name: /Check the protected copy again/ })).toBeNull();
    rerender(<EvidencePanel projectId="p" versionId="v2" canRecheck />);
    expect(await screen.findByRole("button", { name: /Check the protected copy again/ })).toBeTruthy();
  });
  it("says the evidence could not be loaded rather than showing nothing", async () => {
    view.mockRejectedValue(new Error("down"));
    render(<EvidencePanel projectId="p" versionId="v" canRecheck />);
    expect((await screen.findByTestId("evidence-unknown")).textContent).toMatch(/could not be loaded/);
  });
});
