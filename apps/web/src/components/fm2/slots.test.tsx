// @vitest-environment jsdom
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

const d = vi.hoisted(() => ({ items: vi.fn(), mine: vi.fn(), view: vi.fn(), notices: vi.fn() }));
vi.mock("server-only", () => ({}));
vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh: vi.fn() }) }));
vi.mock("@/lib/fm2/data", () => ({ loadFm2Items: d.items, loadFm2MyWork: d.mine, loadFm2Delivery: vi.fn(async () => ({ kind: "off" })), loadFm2Gate: vi.fn(async () => ({ kind: "off" })), loadFm2ReviewNotices: d.notices }));
vi.mock("@/lib/supabase/server", () => ({ createClient: async () => ({ from: () => { throw new Error("not used"); } }) }));
vi.mock("@/lib/actions/fileWorkspace", () => ({ checkWorkspaceNow: vi.fn() }));
vi.mock("@/lib/actions/fm1Container", () => ({ prepareActivationFolders: vi.fn(), getJobFolderView: d.view, openJobFolder: vi.fn(), retryJobContainer: vi.fn(), retryProjectFolder: vi.fn(), planMove: vi.fn(), confirmAndRunMove: vi.fn(), retryMove: vi.fn(), reconcileContainer: vi.fn() }));
vi.mock("@/lib/actions/fm2Accountability", () => ({ seedRequirements: vi.fn(), assignItem: vi.fn(), setItemOutcome: vi.fn(), attachItemFile: vi.fn(), requestException: vi.fn(), decideException: vi.fn(), getReviewerNotice: vi.fn() }));
import { Fm2SalesFiles } from "./sales-files";
import { Fm2ProjectFiles } from "./project-files";
import { Fm2MyWorkFiles } from "./my-work-files";
import { Fm1JobFolderSlot } from "../fm1/job-folder-slot";
import { Fm1CompletionSlot } from "../fm1/readiness-slot";
afterEach(() => { cleanup(); vi.clearAllMocks(); });

describe("mount wrappers", () => {
  it("feature off: every wrapper renders nothing (the host page is unchanged)", async () => {
    d.items.mockResolvedValue({ kind: "off" }); d.mine.mockResolvedValue({ kind: "off" }); d.view.mockResolvedValue({ mode: "off" });
    for (const el of [await Fm2SalesFiles({ opportunityId: "o" }), await Fm2ProjectFiles({ projectId: "p" }), await Fm2MyWorkFiles(), await Fm1JobFolderSlot({ kind: "project", scopeId: "p" }), await Fm1CompletionSlot({ projectId: "p" })]) {
      const { container, unmount } = render(<>{el}</>); expect(container.textContent).toBe(""); unmount();
    }
  });
  it("one read each, and a failed read is shown as could not load", async () => {
    d.items.mockResolvedValue({ kind: "failed" }); d.mine.mockResolvedValue({ kind: "failed" }); d.view.mockResolvedValue({ mode: "failed" });
    render(<>{await Fm2SalesFiles({ opportunityId: "o" })}{await Fm2MyWorkFiles()}{await Fm1JobFolderSlot({ kind: "enquiry", scopeId: "o" })}</>);
    expect(screen.getByTestId("fm2-failed")).toBeTruthy(); expect(screen.getByTestId("fm2-mywork-failed")).toBeTruthy(); expect(screen.getByTestId("fm1-failed")).toBeTruthy();
    expect(d.items).toHaveBeenCalledTimes(1); expect(d.mine).toHaveBeenCalledTimes(1); expect(d.view).toHaveBeenCalledTimes(1);
  });
  it("My Work asks for PROJECT items only, so a Sales flood can never crowd out a project blocker", async () => {
    d.mine.mockResolvedValue({ kind: "off" }); await Fm2MyWorkFiles();
    expect(d.mine).toHaveBeenCalledWith(undefined, undefined, { kind: "project" });
  });
  it("review notices: only a Protected version (present in the one batched answer) shows a notice; ordinary and disabled render nothing; ONE read serves every version", async () => {
    d.notices.mockResolvedValue({ kind: "ok", byVersion: { v1: { state: "newer_observed", submittedRevision: 1, observedRevision: 2, observedAt: null } } });
    const { Fm2ReviewerNoticeSlot } = await import("./reviewer-notice-slot");
    const one = render(<>{await Fm2ReviewerNoticeSlot({ projectId: "p", versionId: "v1" })}</>); expect(screen.getByTestId("fm2-notice")).toBeTruthy(); one.unmount();
    expect(render(<>{await Fm2ReviewerNoticeSlot({ projectId: "p", versionId: "v2" })}</>).container.textContent).toBe("");   // ordinary output
    d.notices.mockResolvedValue({ kind: "off" });
    expect(render(<>{await Fm2ReviewerNoticeSlot({ projectId: "p", versionId: "v1" })}</>).container.textContent).toBe("");   // disabled
  });
  it("a thrown job-folder read becomes a failed notice, never a crash or an empty box", async () => {
    d.view.mockRejectedValue(new Error("db down")); render(<>{await Fm1JobFolderSlot({ kind: "project", scopeId: "p" })}</>); expect(screen.getByTestId("fm1-failed")).toBeTruthy();
  });
});
