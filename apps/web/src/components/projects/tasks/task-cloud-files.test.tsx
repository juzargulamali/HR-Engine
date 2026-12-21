// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
afterEach(cleanup);

const a = vi.hoisted(() => ({
  listFiles: vi.fn(), listSubs: vi.fn(), start: vi.fn(), register: vi.fn(), submit: vi.fn(), check: vi.fn(), address: vi.fn(),
  ctx: vi.fn(), view: vi.fn(), folder: vi.fn(), upload: vi.fn(),
}));
vi.mock("@/lib/actions/fileWorkspace", () => ({
  listTaskWorkingFiles: a.listFiles, listTaskSubmissions: a.listSubs, startTaskFileUpload: a.start, registerTaskFileUpload: a.register, submitCloudExport: a.submit, checkCloudSubmission: a.check, getCloudFileAddress: a.address,
  getTaskFileContext: a.ctx, getWorkspaceView: a.view, openTaskFolder: a.folder, openWorkspace: vi.fn(),
}));
vi.mock("@/lib/m365/upload-client", async (orig) => ({ ...(await orig<typeof import("@/lib/m365/upload-client")>()), uploadFileToSession: a.upload }));
import { TaskWorkingFiles } from "./task-working-files";
import { UploadError } from "@/lib/m365/upload-client";

const P = "p", T = "t";
const file = (o: Record<string, unknown> = {}) => ({ id: "i1", name: "cut.mp4", sizeBytes: 5_000_000, versionId: "v1", modifiedAt: null, fileId: "f1", submitted: null, earlierSubmissions: 0, ...o });
const listOk = (files: unknown[], extra: Record<string, unknown> = {}) => ({ ok: true, message: "", path: "Projects/P-1/Work/t/en", webUrl: "https://tenant.example/folder", files, latestVersionNo: null, ...extra });
const mk = (cloud: "on" | "off" | "unreadable") => {
  a.view.mockResolvedValue({ mode: "ready", label: "Microsoft", test: false, path: "x", observed: null, lastChecked: null, canOpen: true, canSubmit: false });
  a.ctx.mockResolvedValue({ ok: true, languages: ["en"], hasOutput: true, outputLabel: "Final cut", inputs: [], cloud });
};
beforeEach(() => {
  Object.values(a).forEach((f) => f.mockReset());
  a.listSubs.mockResolvedValue({ ok: true, message: "", versions: [] });
  a.listFiles.mockResolvedValue(listOk([file()]));
  a.folder.mockResolvedValue({ ok: true, message: "", path: "x", items: [] });
  vi.stubGlobal("open", vi.fn(() => ({ location: { href: "" }, close: vi.fn(), opener: {} })));
});
const render_ = () => render(<TaskWorkingFiles projectId={P} taskId={T} canSubmit />);

describe("TaskWorkingFiles with Microsoft cloud files", () => {
  it("cloud OFF keeps the existing UI (Open working folder, Submit for review) and offers no upload zone", async () => {
    mk("off"); render_();
    expect(await screen.findByTestId("open-folder-en")).toBeTruthy();
    expect(screen.queryByTestId("upload-dropzone")).toBeNull(); expect(a.listFiles).not.toHaveBeenCalled();
  });
  it("an unreadable switch says so and offers neither path", async () => {
    mk("unreadable"); render_();
    expect((await screen.findByTestId("cloud-unreadable")).textContent).toMatch(/could not be checked/);
    expect(screen.queryByTestId("upload-dropzone")).toBeNull(); expect(screen.queryByTestId("open-folder-en")).toBeNull();
  });
  it("cloud ON shows the drop zone, Upload file, the supported-types and large-mobile hints, the list, Refresh and Open folder", async () => {
    mk("on"); render_();
    expect(await screen.findByRole("button", { name: "Upload file" })).toBeTruthy();
    expect(screen.getByTestId("upload-types-hint").textContent).toMatch(/video.*3D.*CAD/);
    expect(screen.getByTestId("upload-mobile-hint").textContent).toMatch(/OneDrive app/);
    expect(await screen.findByTestId("working-file-cut.mp4")).toBeTruthy();
    expect(screen.getByRole("button", { name: "Refresh" })).toBeTruthy();
    expect(screen.getByRole("link", { name: "Open folder" }).getAttribute("href")).toBe("https://tenant.example/folder");
    expect(screen.getByTestId("upload-input").hasAttribute("multiple")).toBe(true);
  });
  it("uploads direct to Microsoft in the order chosen: start, browser upload, register, then reloads the list; nothing else is called", async () => {
    mk("on");
    a.start.mockResolvedValue({ ok: true, state: "ready", message: "", address: "https://up.example/s", expiresAt: null, fileName: "a.mp4" });
    a.upload.mockResolvedValue({ id: "x", name: "a.mp4", size: 3 });
    a.register.mockResolvedValue({ ok: true, state: "recorded", message: "", fileId: "f", item: { id: "x", name: "a.mp4", sizeBytes: 3, versionId: "v" } });
    render_();
    const input = await screen.findByTestId("upload-input");
    fireEvent.change(input, { target: { files: [new File(["abc"], "a.mp4"), new File(["abc"], "b.mp4")] } });
    await waitFor(() => expect(a.register).toHaveBeenCalledTimes(2));
    expect(a.start.mock.calls.map((c) => c[0].fileName)).toEqual(["a.mp4", "b.mp4"]);
    expect(a.upload).toHaveBeenCalledTimes(2);
    expect(a.upload.mock.calls[0]![1]).toEqual({ address: "https://up.example/s", expiresAt: null });
    expect(screen.queryByText(/up\.example/)).toBeNull();                          // the address is never shown
    await waitFor(() => expect(a.listFiles.mock.calls.length).toBeGreaterThan(1));
  });
  it("a name that is already there offers the suggested name and never replaces", async () => {
    mk("on");
    a.start.mockResolvedValueOnce({ ok: false, state: "exists", code: "exists", message: "A file with this name is already in the folder.", suggestedName: "a (2).mp4" });
    a.start.mockResolvedValueOnce({ ok: true, state: "ready", message: "", address: "https://up.example/s", expiresAt: null, fileName: "a (2).mp4" });
    a.upload.mockResolvedValue({ id: "x", name: "a (2).mp4", size: 3 }); a.register.mockResolvedValue({ ok: true, state: "recorded", message: "", fileId: "f", item: {} });
    render_();
    fireEvent.change(await screen.findByTestId("upload-input"), { target: { files: [new File(["abc"], "a.mp4")] } });
    fireEvent.click(await screen.findByRole("button", { name: "Upload as a (2).mp4" }));
    await waitFor(() => expect(a.start.mock.calls[1]![0].fileName).toBe("a (2).mp4"));
    expect(a.upload).toHaveBeenCalledTimes(1);
  });
  it("an unconfirmed final reply re-checks the folder; if the file is not found it says to check the folder and offers no blind retry", async () => {
    mk("on");
    a.start.mockResolvedValue({ ok: true, state: "ready", message: "", address: "https://up.example/s", expiresAt: null, fileName: "a.mp4" });
    a.upload.mockRejectedValue(new UploadError("unconfirmed", "lost"));
    a.register.mockResolvedValue({ ok: false, state: "not_found", code: "not_found", message: "not there" });
    render_();
    fireEvent.change(await screen.findByTestId("upload-input"), { target: { files: [new File(["abc"], "a.mp4")] } });
    expect((await screen.findByTestId("upload-unconfirmed")).textContent).toMatch(/check/i);
    expect(a.register).toHaveBeenCalledTimes(1); expect(screen.queryByRole("button", { name: "Try again" })).toBeNull();
  });
  it("an interrupted upload first looks in the folder: if everything arrived it is recorded, otherwise the message and Try again are shown", async () => {
    mk("on");
    a.start.mockResolvedValue({ ok: true, state: "ready", message: "", address: "https://up.example/s", expiresAt: null, fileName: "a.mp4" });
    a.upload.mockRejectedValue(new UploadError("network", "The upload was interrupted and could not be continued. Check the connection and try again."));
    a.register.mockResolvedValue({ ok: false, state: "not_found", code: "not_found", message: "n" });
    render_();
    fireEvent.change(await screen.findByTestId("upload-input"), { target: { files: [new File(["abc"], "a.mp4")] } });
    expect(await screen.findByText(/interrupted/)).toBeTruthy(); expect(screen.getByRole("button", { name: "Try again" })).toBeTruthy();
    expect(a.register).toHaveBeenCalledTimes(1);
  });
  it("a refused file type is stopped in the browser before any server call", async () => {
    mk("on"); render_();
    fireEvent.change(await screen.findByTestId("upload-input"), { target: { files: [new File(["x"], "setup.exe")] } });
    expect(await screen.findByRole("alert")).toBeTruthy(); expect(a.start).not.toHaveBeenCalled();
  });
  it("Submit for approval sends the exact revision; Copying… shows Check again, which never submits again", async () => {
    mk("on");
    a.submit.mockResolvedValue({ ok: true, state: "pending", message: "The copy is still running.", cloud: { ok: true, state: "copying", code: "copying", message: "x", outputVersionId: "ov1", canCheckAgain: true } });
    a.check.mockResolvedValue({ ok: true, state: "verified", message: "Submitted for approval.", versionNo: 1, cloud: { ok: true, state: "ready", code: "ready", message: "x", outputVersionId: "ov1" } });
    render_();
    fireEvent.click(await screen.findByRole("button", { name: "Submit for approval" }));
    expect(a.submit).toHaveBeenCalledWith({ projectId: P, taskId: T, language: "en", itemId: "i1", versionId: "v1", expectedCurrent: null });
    expect(await screen.findByText("Copying…")).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Submit for approval" })).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Check again" }));
    await waitFor(() => expect(a.check).toHaveBeenCalledWith({ projectId: P, taskId: T, language: "en", itemId: "i1", versionId: "v1", outputVersionId: "ov1" }));
    expect(a.submit).toHaveBeenCalledTimes(1);
  });
  it("after reload a copy that is still running shows Copying… from the earlier submissions; a stale one offers Submit again", async () => {
    mk("on");
    a.listFiles.mockResolvedValue(listOk([file({ submitted: { outputVersionId: "ov1", versionNo: 1, status: "awaiting" } })], { latestVersionNo: 1 }));
    a.listSubs.mockResolvedValue({ ok: true, message: "", versions: [{ outputVersionId: "ov1", versionNo: 1, status: "awaiting", submittedAt: "", fileName: "cut.mp4", note: null, evidence: "pending", copy: { state: "started", canSubmitAgain: false, secondsLeft: 300 } }] });
    render_();
    expect(await screen.findByText("Copying…", { selector: "span" })).toBeTruthy();
    cleanup();
    a.listSubs.mockResolvedValue({ ok: true, message: "", versions: [{ outputVersionId: "ov1", versionNo: 1, status: "awaiting", submittedAt: "", fileName: "cut.mp4", note: null, evidence: "pending", copy: { state: "started", canSubmitAgain: true, secondsLeft: 0 } }] });
    render_();
    expect(await screen.findByRole("button", { name: "Submit again" })).toBeTruthy();
  });
  it("a revised file (new revision) is submitted as a new version and earlier submissions are listed", async () => {
    mk("on");
    a.listFiles.mockResolvedValue(listOk([file({ fileId: null, earlierSubmissions: 1 })], { latestVersionNo: 1 }));
    a.listSubs.mockResolvedValue({ ok: true, message: "", versions: [{ outputVersionId: "ov1", versionNo: 1, status: "changes_requested", submittedAt: "", fileName: "cut.mp4", note: null, evidence: "verified", copy: null }] });
    a.submit.mockResolvedValue({ ok: true, state: "verified", message: "Submitted.", versionNo: 2 });
    render_();
    expect((await screen.findByTestId("revised-hint")).textContent).toMatch(/revised version/);
    expect(screen.getByTestId("earlier-submissions").textContent).toMatch(/Version 1.*Changes requested/);
    fireEvent.click(screen.getByRole("button", { name: "Submit for approval" }));
    await waitFor(() => expect(a.submit).toHaveBeenCalledWith(expect.objectContaining({ versionId: "v1", expectedCurrent: 1 })));
  });
  it("Open uses an address at once and never renders it; a refusal shows the message", async () => {
    mk("on");
    a.address.mockResolvedValueOnce({ ok: true, address: "https://dl.example/secret", expiresAt: null, name: "cut.mp4", sizeBytes: 1 });
    render_();
    fireEvent.click(await screen.findByRole("button", { name: "Open" }));
    await waitFor(() => expect(a.address).toHaveBeenCalledWith(P, "f1"));
    expect(document.body.textContent).not.toMatch(/dl\.example/);
    a.address.mockResolvedValueOnce({ ok: false, state: "changed", message: "That revision of the file no longer exists." });
    fireEvent.click(screen.getByRole("button", { name: "Open" }));
    expect(await screen.findByText(/no longer exists/)).toBeTruthy();
  });
  it("a failed list says it could not load; it never shows an empty folder", async () => {
    mk("on"); a.listFiles.mockResolvedValue({ ok: false, message: "The folder could not be read (throttled). Try again." });
    render_();
    expect((await screen.findByRole("alert")).textContent).toMatch(/could not be read/); expect(screen.queryByText(/Nothing in this folder yet/)).toBeNull();
  });
});
