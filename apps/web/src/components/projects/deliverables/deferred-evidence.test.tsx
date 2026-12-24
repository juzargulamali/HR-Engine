// @vitest-environment jsdom
import { cleanup, render, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
afterEach(cleanup);

const view = vi.fn();
vi.mock("@/lib/actions/fileWorkspace", () => ({ getSubmittedCopyAddress: vi.fn(), getEvidenceView: (...a: unknown[]) => view(...a), recheckEvidence: vi.fn() }));
import { DeferredEvidence } from "./deferred-evidence";

describe("DeferredEvidence (evidence of earlier versions)", () => {
  it("makes NO request while the version history is closed, and reads the status once it is opened", async () => {
    view.mockReset(); view.mockResolvedValue({ state: "none" });
    const { container } = render(<details><summary>Version history (50)</summary>{Array.from({ length: 50 }, (_, i) => <DeferredEvidence key={i} projectId="p" versionId={`v${i}`} />)}</details>);
    await new Promise((r) => setTimeout(r, 30));
    expect(view).not.toHaveBeenCalled();                                  // 50 earlier versions, closed: zero evidence requests (before: 50 on page load)
    const d = container.querySelector("details")!; d.open = true; d.dispatchEvent(new Event("toggle"));
    await waitFor(() => expect(view).toHaveBeenCalledTimes(50));
  });
  it("reads at once when it is not inside a disclosure", async () => {
    view.mockReset(); view.mockResolvedValue({ state: "none" });
    render(<DeferredEvidence projectId="p" versionId="v" />);
    await waitFor(() => expect(view).toHaveBeenCalledTimes(1));
  });
});
