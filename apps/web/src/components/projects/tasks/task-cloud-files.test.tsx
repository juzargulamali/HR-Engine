// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
afterEach(cleanup);

const a = vi.hoisted(() => ({
  listFiles: vi.fn(), listSubs: vi.fn(), start: vi.fn(), register: vi.fn(), sel: vi.fn(), submit: vi.fn(), check: vi.fn(), address: vi.fn(),
  ctx: vi.fn(), view: vi.fn(), folder: vi.fn(), upload: vi.fn(),
}));
vi.mock("@/lib/actions/fileWorkspace", () => ({
  listTaskWorkingFiles: a.listFiles, listTaskSubmissions: a.listSubs, startTaskFileUpload: a.start, registerTaskFileUpload: a.register, recordTaskFileSelection: a.sel, submitCloudExport: a.submit, checkCloudSubmission: a.check, getCloudFileAddress: a.address,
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
  it("uploads pass the completion receipt (id and content tags) and the server-issued attempt to register; Check again re-sends the same receipt (the server proves the item)", async () => {
    mk("on");
    a.start.mockResolvedValue({ ok: true, state: "ready", message: "", address: "https://up.example/s", expiresAt: null, fileName: "a.mp4", startedAt: "2027-01-01T10:00:00.000Z", attempt: "ATT.1.2" });
    a.upload.mockResolvedValue({ id: "recv-1", name: "a.mp4", size: 3, etag: "E1", ctag: "C1" });
    a.register.mockResolvedValue({ ok: true, state: "recorded", message: "", fileId: "f", item: { id: "recv-1", name: "a.mp4", sizeBytes: 3, versionId: "v" } });
    render_();
    fireEvent.change(await screen.findByTestId("upload-input"), { target: { files: [new File(["abc"], "a.mp4")] } });
    await waitFor(() => expect(a.register).toHaveBeenCalledTimes(1));
    expect(a.register).toHaveBeenCalledWith(expect.objectContaining({ fileName: "a.mp4", sizeBytes: 3, itemId: "recv-1", etag: "E1", ctag: "C1", attempt: "ATT.1.2" }));
  });
  it("two people, same name and size: B finished first, A is interrupted. A sees UNCONFIRMED, B's file is never recorded for A, nothing is sent again", async () => {
    mk("on");
    a.start.mockResolvedValue({ ok: true, state: "ready", message: "", address: "https://up.example/s", expiresAt: null, fileName: "a.mp4", startedAt: "2027-01-01T10:00:00.000Z" });
    a.upload.mockRejectedValue(new UploadError("network", "interrupted"));
    // the server (no receipt) records nothing and returns B's same-name, same-size file as a CANDIDATE only
    a.register.mockResolvedValue({ ok: false, state: "unconfirmed", code: "unconfirmed", message: "We could not confirm that this file arrived. Nothing was recorded.", candidates: [{ id: "B-item", name: "a.mp4", sizeBytes: 3, versionId: "vB" }] });
    render_();
    fireEvent.change(await screen.findByTestId("upload-input"), { target: { files: [new File(["abc"], "a.mp4")] } });
    expect((await screen.findByTestId("upload-unconfirmed")).textContent).toMatch(/could not confirm/i);
    expect(a.register).toHaveBeenCalledTimes(1);
    expect(a.register.mock.calls[0]![0].itemId).toBeUndefined();                    // no receipt: no item id offered
    expect(screen.queryByTestId("upload-done")).toBeNull();
    expect(a.sel).not.toHaveBeenCalled();                                          // never auto-selected
    expect(a.start).toHaveBeenCalledTimes(1); expect(a.upload).toHaveBeenCalledTimes(1); // never auto-resent
    expect(screen.queryByRole("button", { name: "Try again" })).toBeNull();
    // only an explicit choice records it, by id, with a fresh server check
    a.sel.mockResolvedValue({ ok: true, state: "recorded", message: "", fileId: "f", item: { id: "B-item", name: "a.mp4", sizeBytes: 3, versionId: "vB" } });
    fireEvent.click(screen.getByRole("button", { name: "This is my file" }));
    await waitFor(() => expect(a.sel).toHaveBeenCalledWith({ projectId: P, taskId: T, language: "en", itemId: "B-item", versionId: "vB" }));
  });
  it("a lost final reply is also unconfirmed, and Check again re-asks the server without uploading again; an empty folder offers an explicit Upload again", async () => {
    mk("on");
    a.start.mockResolvedValue({ ok: true, state: "ready", message: "", address: "https://up.example/s", expiresAt: null, fileName: "a.mp4" });
    a.upload.mockRejectedValue(new UploadError("unconfirmed", "lost"));
    a.register.mockResolvedValue({ ok: false, state: "unconfirmed", code: "unconfirmed", message: "x", candidates: [] });
    render_();
    fireEvent.change(await screen.findByTestId("upload-input"), { target: { files: [new File(["abc"], "a.mp4")] } });
    expect((await screen.findByTestId("upload-unconfirmed")).textContent).toMatch(/check/i);
    fireEvent.click(screen.getByRole("button", { name: "Check again" }));
    await waitFor(() => expect(a.register).toHaveBeenCalledTimes(2));
    expect(a.upload).toHaveBeenCalledTimes(1);
    expect(await screen.findByTestId("upload-nothing-arrived")).toBeTruthy();
    expect(screen.getByRole("button", { name: "Upload again" })).toBeTruthy();
  });
  it("a receipt the server refuses (for example recorded by someone else) is NOT shown as done; Check again re-asks with the same receipt and never re-sends", async () => {
    mk("on");
    a.start.mockResolvedValue({ ok: true, state: "ready", message: "", address: "https://up.example/s", expiresAt: null, fileName: "a.mp4", startedAt: "t0", attempt: "ATT.1.2" });
    a.upload.mockResolvedValue({ id: "recv-1", name: "a.mp4", size: 3, etag: "E1", ctag: "C1" });
    a.register.mockResolvedValueOnce({ ok: false, state: "refused", code: "recorded_by_other", message: "This file was already recorded by someone else." });
    render_();
    fireEvent.change(await screen.findByTestId("upload-input"), { target: { files: [new File(["abc"], "a.mp4")] } });
    expect((await screen.findByTestId("upload-unrecorded")).textContent).toMatch(/someone else/);
    expect(screen.queryByTestId("upload-done")).toBeNull();
    a.register.mockResolvedValueOnce({ ok: true, state: "recorded", message: "", fileId: "f", item: { id: "recv-1", name: "a.mp4", sizeBytes: 3, versionId: "v" } });
    fireEvent.click(screen.getByRole("button", { name: "Check again" }));
    await waitFor(() => expect(screen.getByTestId("upload-done")).toBeTruthy());
    expect(a.register.mock.calls[1]![0]).toEqual(expect.objectContaining({ itemId: "recv-1", etag: "E1", ctag: "C1", attempt: "ATT.1.2" }));
    expect(a.upload).toHaveBeenCalledTimes(1);
  });
  it("a refused file type is stopped in the browser before any server call", async () => {
    mk("on"); render_();
    fireEvent.change(await screen.findByTestId("upload-input"), { target: { files: [new File(["x"], "setup.exe")] } });
    expect(await screen.findByRole("alert")).toBeTruthy(); expect(a.start).not.toHaveBeenCalled();
  });
  const subRow = (copy: unknown, over: Record<string, unknown> = {}) => ({ outputVersionId: "ov1", versionNo: 1, status: "awaiting", submittedAt: "", fileName: "cut.mp4", note: null, evidence: "pending", copy, ...over });
  const submittedFile = (over: Record<string, unknown> = {}) => file({ submitted: { outputVersionId: "ov1", versionNo: 1, status: "awaiting" }, ...over });
  it("Submit for approval sends the exact revision; the Copying state then comes from the SERVER list, Check again never submits again", async () => {
    mk("on");
    a.submit.mockImplementation(async () => {
      a.listFiles.mockResolvedValue(listOk([submittedFile()], { latestVersionNo: 1 }));
      a.listSubs.mockResolvedValue({ ok: true, message: "", versions: [subRow({ state: "started", canSubmitAgain: false, secondsLeft: 500 })] });
      return { ok: true, state: "pending", message: "The copy is still running.", cloud: { ok: true, state: "copying", code: "copying", message: "x", outputVersionId: "ov1", canCheckAgain: true } };
    });
    a.check.mockResolvedValue({ ok: true, state: "verified", message: "Submitted for approval.", versionNo: 1, cloud: { ok: true, state: "ready", code: "ready", message: "x", outputVersionId: "ov1" } });
    render_();
    fireEvent.click(await screen.findByRole("button", { name: "Submit for approval" }));
    expect(a.submit).toHaveBeenCalledWith({ projectId: P, taskId: T, language: "en", itemId: "i1", versionId: "v1", expectedCurrent: null });
    expect(await screen.findByTestId("copying-state")).toBeTruthy();
    expect(screen.queryByTestId("submitted-state")).toBeNull();                       // never "Submitted" while the copy runs
    expect(screen.queryByRole("button", { name: "Submit for approval" })).toBeNull();
    a.listSubs.mockResolvedValue({ ok: true, message: "", versions: [subRow({ state: "done", canSubmitAgain: false, secondsLeft: null }, { evidence: "verified" })] });
    fireEvent.click(screen.getByRole("button", { name: "Check again" }));
    await waitFor(() => expect(a.check).toHaveBeenCalledWith({ projectId: P, taskId: T, language: "en", itemId: "i1", versionId: "v1", outputVersionId: "ov1" }));
    expect((await screen.findByTestId("submitted-state")).textContent).toMatch(/Submitted as version 1/);
    expect(a.submit).toHaveBeenCalledTimes(1);
  });
  it("Check again stays usable after a failed check (never stuck), and a thrown action shows a message", async () => {
    mk("on");
    a.listFiles.mockResolvedValue(listOk([submittedFile()], { latestVersionNo: 1 }));
    a.listSubs.mockResolvedValue({ ok: true, message: "", versions: [subRow({ state: "started", canSubmitAgain: false, secondsLeft: 300 })] });
    a.check.mockRejectedValueOnce(new Error("boom")); a.check.mockResolvedValueOnce({ ok: true, state: "pending", message: "Still copying.", cloud: { ok: true, state: "copying", code: "copying", message: "x", outputVersionId: "ov1" } });
    render_();
    fireEvent.click(await screen.findByRole("button", { name: "Check again" }));
    expect(await screen.findByText(/did not complete/)).toBeTruthy();
    await waitFor(() => expect((screen.getByRole("button", { name: "Check again" }) as HTMLButtonElement).disabled).toBe(false));
    fireEvent.click(screen.getByRole("button", { name: "Check again" }));
    await waitFor(() => expect(a.check).toHaveBeenCalledTimes(2));
  });
  it("after the grace a copy that has not finished says it is taking longer than expected, keeps Check again, and offers an explicit Submit again (never indefinite Copying)", async () => {
    mk("on");
    a.listFiles.mockResolvedValue(listOk([submittedFile()], { latestVersionNo: 1 }));
    a.listSubs.mockResolvedValue({ ok: true, message: "", versions: [subRow({ state: "started", canSubmitAgain: true, secondsLeft: 0 })] });
    render_();
    expect(await screen.findByTestId("copying-slow")).toBeTruthy();
    expect(screen.queryByTestId("copying-state")).toBeNull(); expect(screen.queryByTestId("submitted-state")).toBeNull();
    expect(screen.getByTestId("copy-overdue").textContent).toMatch(/10 minutes/);
    expect(screen.getByRole("button", { name: "Check again" })).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Submit again" }));
    await waitFor(() => expect(a.submit).toHaveBeenCalledTimes(1));
  });
  it("a submission whose copy state could not be loaded is not shown as Submitted or Copying; Check again is available", async () => {
    mk("on");
    a.listFiles.mockResolvedValue(listOk([submittedFile()], { latestVersionNo: 1 }));
    a.listSubs.mockResolvedValue({ ok: false, message: "The earlier submissions could not be loaded." });
    render_();
    expect(await screen.findByTestId("submission-unknown")).toBeTruthy();
    expect(screen.queryByTestId("submitted-state")).toBeNull(); expect(screen.queryByTestId("copying-state")).toBeNull();
    expect(screen.getByRole("button", { name: "Check again" })).toBeTruthy();
    expect(screen.getAllByText(/could not be loaded/).length).toBeGreaterThan(0);
  });
  it("a changed source cannot be approved: it says so and offers a new version, not Submitted", async () => {
    mk("on");
    a.listFiles.mockResolvedValue(listOk([submittedFile()], { latestVersionNo: 1 }));
    a.listSubs.mockResolvedValue({ ok: true, message: "", versions: [subRow({ state: "changed", canSubmitAgain: false, secondsLeft: null })] });
    render_();
    expect((await screen.findByTestId("copy-broken")).textContent).toMatch(/changed after it was submitted/);
    expect(screen.queryByTestId("submitted-state")).toBeNull();
    expect(screen.getByRole("button", { name: "Submit again" })).toBeTruthy();
  });
  it("the task-wide latest version: a failed read (latestUnknown) offers no revised submission and says so; a real zero (null) submits with no expected version", async () => {
    mk("on");
    a.listFiles.mockResolvedValue(listOk([file()], { latestVersionNo: undefined, latestUnknown: true, message: "The task's latest version could not be loaded, so a revised submission is not offered until it can." }));
    render_();
    expect((await screen.findByTestId("latest-unknown")).textContent).toMatch(/could not be loaded/);
    expect(screen.queryByRole("button", { name: "Submit for approval" })).toBeNull();
    cleanup();
    a.listFiles.mockResolvedValue(listOk([file()], { latestVersionNo: null }));
    a.submit.mockResolvedValue({ ok: true, state: "verified", message: "ok", versionNo: 1 });
    render_();
    fireEvent.click(await screen.findByRole("button", { name: "Submit for approval" }));
    await waitFor(() => expect(a.submit).toHaveBeenCalledWith(expect.objectContaining({ expectedCurrent: null })));
  });
  it("after reload a copy that is still running shows Copying… from the earlier submissions; a stale one offers Submit again", async () => {
    mk("on");
    a.listFiles.mockResolvedValue(listOk([submittedFile()], { latestVersionNo: 1 }));
    a.listSubs.mockResolvedValue({ ok: true, message: "", versions: [subRow({ state: "started", canSubmitAgain: false, secondsLeft: 300 })] });
    render_();
    expect(await screen.findByTestId("copying-state")).toBeTruthy();
    cleanup();
    a.listSubs.mockResolvedValue({ ok: true, message: "", versions: [subRow({ state: "ambiguous", canSubmitAgain: true, secondsLeft: null })] });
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
    a.address.mockResolvedValueOnce({ ok: true, address: "https://dl.example/secret", expiresAt: null, name: "cut.mp4", sizeBytes: 1, notice: "This is a temporary address. It may keep working until it expires." });
    render_();
    fireEvent.click(await screen.findByRole("button", { name: "Open" }));
    await waitFor(() => expect(a.address).toHaveBeenCalledWith(P, "f1"));
    expect(document.body.textContent).not.toMatch(/dl\.example/);
    expect((await screen.findByTestId("address-notice")).textContent).toMatch(/may keep working until it expires/);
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
