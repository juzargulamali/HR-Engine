// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import type { OsFileLink } from "@/lib/projects/delivery-plan/os";

const refresh = vi.fn();
vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh, push: vi.fn() }) }));
const linkPlanFile = vi.fn();
const unlinkPlanFile = vi.fn();
const getPlanFilePreview = vi.fn();
vi.mock("@/lib/actions/projectsMedia", () => ({ linkPlanFile: (...a: unknown[]) => linkPlanFile(...a), unlinkPlanFile: (...a: unknown[]) => unlinkPlanFile(...a), getPlanFilePreview: (...a: unknown[]) => getPlanFilePreview(...a) }));
const route = vi.fn();
const prepare = vi.fn();
const finalize = vi.fn();
vi.mock("@/lib/actions/projectsFiles", () => ({ prepareProjectUpload: (...a: unknown[]) => prepare(...a), finalizeProjectUpload: (...a: unknown[]) => finalize(...a), getProjectFileUrl: vi.fn(), getProjectUploadRoute: (...a: unknown[]) => route(...a) }));
const uploadToSignedUrl = vi.fn();
vi.mock("@/lib/supabase/client", () => ({ createClient: () => ({ storage: { from: () => ({ uploadToSignedUrl }) } }) }));
import { FileAttachments, resetUploadRouteCache, ROUTE_SHARE_MS, type FileAttachmentsProps } from "./file-attachments";

HTMLDialogElement.prototype.showModal = function showModal(this: HTMLDialogElement) { this.setAttribute("open", ""); };
HTMLDialogElement.prototype.close = function close(this: HTMLDialogElement) { this.removeAttribute("open"); };

const link = (o: Partial<OsFileLink> = {}): OsFileLink => ({ id: "k1", target_type: "item", target_id: "i1", role: "reference", file_id: "f1", label: "Moodboard.png", mime_type: "image/png", kind: "file", size_bytes: 2048, linked_at: "2027-01-01T00:00:00Z", linked_by_name: "Fictional Ada", ...o });
const base: FileAttachmentsProps = { projectId: "p1", targetType: "item", targetId: "i1", links: [link()], roles: ["reference", "workshop_photo"], canEdit: true, readOnly: false, files: [{ id: "f2", name: "Layout.pdf", kind: "file" }, { id: "f3", name: "Miro board", kind: "link" }] };

beforeEach(() => { resetUploadRouteCache(); route.mockReset(); route.mockResolvedValue({ route: "legacy" }); refresh.mockReset(); linkPlanFile.mockReset(); unlinkPlanFile.mockReset(); getPlanFilePreview.mockReset(); prepare.mockReset(); finalize.mockReset(); uploadToSignedUrl.mockReset(); });
afterEach(cleanup);

describe("FileAttachments", () => {
  it("lists ids-and-labels only and fetches nothing on render", () => {
    render(<FileAttachments {...base} />);
    expect(screen.getByText("Moodboard.png")).toBeTruthy();
    expect(screen.getByText(/Reference · PNG image · 2 KB/)).toBeTruthy();
    expect(getPlanFilePreview).not.toHaveBeenCalled();
    expect(document.querySelector("img")).toBeNull();
  });
  it("loads a preview only on click, then one request, lazy image with alt text", async () => {
    getPlanFilePreview.mockResolvedValue({ kind: "image", url: "https://s.test/a?token=x", name: "Moodboard.png", mime: "image/png", error: null });
    render(<FileAttachments {...base} />);
    fireEvent.click(screen.getByRole("button", { name: "Preview Moodboard.png" }));
    const img = await screen.findByAltText("Moodboard.png");
    expect(img.getAttribute("loading")).toBe("lazy");
    expect(img.getAttribute("decoding")).toBe("async");
    expect(getPlanFilePreview).toHaveBeenCalledTimes(1);
    expect(getPlanFilePreview).toHaveBeenCalledWith("f1", "p1");
  });
  it("a PDF opens in a sandboxed frame; a refusal shows the plain message and no name leaks", async () => {
    getPlanFilePreview.mockResolvedValueOnce({ kind: "pdf", url: "https://s.test/p", name: "L", mime: "application/pdf", error: null });
    render(<FileAttachments {...base} links={[link({ id: "k2", file_id: "f9", label: "Layout.pdf", mime_type: "application/pdf" })]} />);
    fireEvent.click(screen.getByRole("button", { name: "Preview Layout.pdf" }));
    const frame = await screen.findByTitle("Layout.pdf (PDF)");
    expect(frame.getAttribute("sandbox")).not.toContain("allow-scripts");
    cleanup();
    getPlanFilePreview.mockResolvedValueOnce({ kind: null, url: null, name: null, mime: null, error: "This file is not available to you here." });
    render(<FileAttachments {...base} links={[link({ id: "k2", file_id: "f9", label: "Layout.pdf", mime_type: "application/pdf" })]} />);
    fireEvent.click(screen.getByRole("button", { name: "Preview Layout.pdf" }));
    expect((await screen.findByRole("alert")).textContent).toBe("This file is not available to you here.");
  });
  it("another type gets a fallback card and makes no request until Download is pressed", async () => {
    getPlanFilePreview.mockResolvedValue({ kind: "other", url: "https://s.test/d", name: "x", mime: "x", error: null });
    const open = vi.spyOn(window, "open").mockReturnValue(null);
    render(<FileAttachments {...base} links={[link({ mime_type: "application/vnd.openxmlformats-officedocument.wordprocessingml.document", label: "Brief.docx" })]} />);
    fireEvent.click(screen.getByRole("button", { name: "Preview Brief.docx" }));
    expect(screen.getByTestId("file-preview-card").textContent).toContain("Word document");
    expect(getPlanFilePreview).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("button", { name: "Download" }));
    await waitFor(() => expect(open).toHaveBeenCalledWith("https://s.test/d", "_blank", "noopener,noreferrer"));
    expect(getPlanFilePreview).toHaveBeenCalledWith("f1", "p1", { download: true });
    open.mockRestore();
  });
  it("attaches an existing file with the chosen role", async () => {
    linkPlanFile.mockResolvedValue({ error: null, notice: "File attached." });
    render(<FileAttachments {...base} />);
    fireEvent.click(screen.getByRole("button", { name: "Choose an existing file" }));
    fireEvent.change(screen.getByLabelText("What is it"), { target: { value: "workshop_photo" } });
    fireEvent.change(screen.getByLabelText("Project file or link"), { target: { value: "f2" } });
    fireEvent.click(screen.getByRole("button", { name: "Attach" }));
    await waitFor(() => expect(linkPlanFile).toHaveBeenCalled());
    const fd = linkPlanFile.mock.calls[0]![1] as FormData;
    expect(Object.fromEntries(fd)).toEqual({ projectId: "p1", targetType: "item", targetId: "i1", fileId: "f2", role: "workshop_photo" });
    expect((await screen.findByText("File attached.")).closest("[aria-live]")).toBeTruthy();
    expect(refresh).toHaveBeenCalled();
  });
  it("says 'already attached' as a notice and a refusal as an error", async () => {
    linkPlanFile.mockResolvedValueOnce({ error: null, notice: "That file is already attached here." });
    render(<FileAttachments {...base} />);
    fireEvent.click(screen.getByRole("button", { name: "Choose an existing file" }));
    fireEvent.change(screen.getByLabelText("Project file or link"), { target: { value: "f2" } });
    fireEvent.click(screen.getByRole("button", { name: "Attach" }));
    expect(await screen.findByText("That file is already attached here.")).toBeTruthy();
    // The notice is set before the pending transition ends, so the picker can still be disabled: wait until it is ready, then click once.
    const reopen = screen.getByRole("button", { name: "Choose an existing file" });
    await waitFor(() => expect((reopen as HTMLButtonElement).disabled).toBe(false));
    fireEvent.click(reopen);
    fireEvent.change(screen.getByLabelText("Project file or link"), { target: { value: "f2" } });
    linkPlanFile.mockResolvedValueOnce({ error: "You cannot attach files here" });
    const attachOnce = await screen.findByRole("button", { name: "Attach" });
    await waitFor(() => expect((attachOnce as HTMLButtonElement).disabled).toBe(false));
    fireEvent.click(attachOnce);
    expect(await screen.findByText("You cannot attach files here")).toBeTruthy();
  });
  it("a failed list read says it could not load, never 'no files'", () => {
    render(<FileAttachments {...base} files={null} />);
    fireEvent.click(screen.getByRole("button", { name: "Choose an existing file" }));
    expect(screen.getByText(/could not be loaded/)).toBeTruthy();
    expect(screen.queryByText(/no project files/i)).toBeNull();
  });
  it("uploads privately (prepare, direct upload, finalize) and then links the new file", async () => {
    prepare.mockResolvedValue({ error: null, intentId: "in1", path: "q/p", token: "tok" });
    uploadToSignedUrl.mockResolvedValue({ error: null });
    finalize.mockResolvedValue({ error: null, id: "fnew" });
    linkPlanFile.mockResolvedValue({ error: null, notice: "File attached." });
    render(<FileAttachments {...base} roles={["reference"]} />);
    fireEvent.click(await screen.findByRole("button", { name: "Upload here" }));
    const f = new File(["%PDF-1.7"], "plan.pdf", { type: "application/pdf" });
    fireEvent.change(screen.getByLabelText("File"), { target: { files: [f] } });
    fireEvent.click(screen.getByRole("button", { name: "Upload and attach" }));
    await waitFor(() => expect(linkPlanFile).toHaveBeenCalled());
    expect(prepare).toHaveBeenCalledWith(expect.objectContaining({ projectId: "p1", name: "plan.pdf", type: "application/pdf", restricted: false }));
    expect(uploadToSignedUrl).toHaveBeenCalledWith("q/p", "tok", f, { contentType: "application/pdf" });
    expect((linkPlanFile.mock.calls[0]![1] as FormData).get("fileId")).toBe("fnew");
  });
  it("refuses a too-large or disallowed file on the device before anything is sent", async () => {
    render(<FileAttachments {...base} />);
    fireEvent.click(await screen.findByRole("button", { name: "Upload here" }));
    const big = new File(["x"], "big.pdf", { type: "application/pdf" });
    Object.defineProperty(big, "size", { value: 21 * 1024 * 1024 });
    fireEvent.change(screen.getByLabelText("File"), { target: { files: [big] } });
    fireEvent.click(screen.getByRole("button", { name: "Upload and attach" }));
    expect((await screen.findByRole("alert")).textContent).toMatch(/20 MB/);
    expect(prepare).not.toHaveBeenCalled();
  });
  it("keeps the uploaded file and says so when attaching is refused", async () => {
    prepare.mockResolvedValue({ error: null, intentId: "in1", path: "q/p", token: "tok" });
    uploadToSignedUrl.mockResolvedValue({ error: null });
    finalize.mockResolvedValue({ error: null, id: "fnew" });
    linkPlanFile.mockResolvedValue({ error: "You cannot attach files here" });
    render(<FileAttachments {...base} />);
    fireEvent.click(await screen.findByRole("button", { name: "Upload here" }));
    fireEvent.change(screen.getByLabelText("File"), { target: { files: [new File(["%PDF-1.7"], "plan.pdf", { type: "application/pdf" })] } });
    fireEvent.click(screen.getByRole("button", { name: "Upload and attach" }));
    expect(await screen.findByText(/plan\.pdf was uploaded and is in the project's files, but it could not be attached here/)).toBeTruthy();
    // The retry only links the stored file: no second upload, no second finalize, one object and (once the link works) one link.
    linkPlanFile.mockResolvedValue({ error: null, notice: "Attached." });
    // The refusal message shows while the button still reads "Working…" and is disabled: wait for the enabled Attach button, then click once.
    const attach = await screen.findByRole("button", { name: "Attach" });
    await waitFor(() => expect((attach as HTMLButtonElement).disabled).toBe(false));
    fireEvent.click(attach);
    expect(await screen.findByText("Attached.")).toBeTruthy();
    expect(prepare).toHaveBeenCalledTimes(1);
    expect(uploadToSignedUrl).toHaveBeenCalledTimes(1);
    expect(finalize).toHaveBeenCalledTimes(1);
    expect(linkPlanFile).toHaveBeenCalledTimes(2);
    expect(linkPlanFile.mock.calls[1]![1].get("fileId")).toBe("fnew");
  });
  it("removes only the link and says the file stays", async () => {
    unlinkPlanFile.mockResolvedValue({ error: null });
    render(<FileAttachments {...base} />);
    fireEvent.click(screen.getByRole("button", { name: "Remove Moodboard.png from here" }));
    expect(await screen.findByText(/still in the project/)).toBeTruthy();
    expect(unlinkPlanFile).toHaveBeenCalledWith("k1");
  });
  it("draws no change controls when read-only or when the person cannot edit, but still previews", () => {
    for (const p of [{ readOnly: true }, { canEdit: false }]) {
      render(<FileAttachments {...base} {...p} />);
      expect(screen.queryByRole("button", { name: "Upload here" })).toBeNull();
      expect(screen.queryByRole("button", { name: /Remove/ })).toBeNull();
      expect(screen.getByRole("button", { name: "Preview Moodboard.png" })).toBeTruthy();
      cleanup();
    }
  });
  it("hides the role choice when the row offers one role", () => {
    render(<FileAttachments {...base} roles={["install_evidence"]} />);
    fireEvent.click(screen.getByRole("button", { name: "Choose an existing file" }));
    expect(screen.queryByLabelText("What is it")).toBeNull();
  });
  it("never renders a URL for a link before a click", () => {
    render(<FileAttachments {...base} links={[link({ kind: "link", mime_type: null, label: "Miro board", size_bytes: null })]} />);
    expect(document.body.innerHTML).not.toMatch(/(href|src)="https?:/);
  });

  it("Microsoft-managed: shows the working route before any attempt, no private upload", async () => {
    route.mockResolvedValue({ route: "cloud" });
    render(<FileAttachments {...base} taskId="t9" />);
    const a = await screen.findByRole("link", { name: "Your files for this task" });
    expect(a.getAttribute("href")).toBe("/projects/p1/work?task=t9#task-working-files");
    expect(screen.queryByRole("button", { name: "Upload here" })).toBeNull();
    expect(screen.getByRole("button", { name: "Choose an existing file" })).toBeTruthy();
    expect(prepare).not.toHaveBeenCalled();
  });
  it("Microsoft-managed with no task: clear text, route flagged missing, still no upload", async () => {
    route.mockResolvedValue({ route: "cloud" });
    render(<FileAttachments {...base} />);
    expect(await screen.findByText(/no task behind this row/)).toBeTruthy();
    expect(screen.queryByRole("link", { name: "Your files for this task" })).toBeNull();
    expect(screen.queryByRole("button", { name: "Upload here" })).toBeNull();
  });
  it("route could not be checked: says so, offers no upload, keeps the picker", async () => {
    route.mockResolvedValue({ route: "unknown" });
    render(<FileAttachments {...base} />);
    expect(await screen.findByTestId("attach-route-unknown")).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Upload here" })).toBeNull();
    expect(screen.getByRole("button", { name: "Choose an existing file" })).toBeTruthy();
  });
  it("legacy: Upload here stays", async () => {
    render(<FileAttachments {...base} />);
    await waitFor(() => expect(route).toHaveBeenCalled());
    expect(screen.getByRole("button", { name: "Upload here" })).toBeTruthy();
  });

  describe("R4: Microsoft files in the plan", () => {
    const cloudFiles = [{ id: "c1", name: "Site layout.dwg", kind: "cloud" as const }, { id: "f2", name: "Layout.pdf", kind: "file" as const }];
    it("while the route loads nothing about uploading is offered; once known the legacy route offers Upload here", async () => {
      let done!: (v: unknown) => void; route.mockReturnValue(new Promise((r) => { done = r; }));
      render(<FileAttachments {...base} />);
      expect(screen.queryByRole("button", { name: "Upload here" })).toBeNull();
      expect(screen.getByTestId("attach-route-loading")).toBeTruthy();
      done({ route: "legacy" });
      expect(await screen.findByRole("button", { name: "Upload here" })).toBeTruthy();
      expect(screen.queryByTestId("attach-route-loading")).toBeNull();
    });
    it("a malformed or null route answer is unknown: no upload offered, a plain notice, picker kept", async () => {
      for (const bad of [null, undefined, {}, { route: "yes" }, { route: 1 }]) {
        cleanup(); resetUploadRouteCache(); route.mockResolvedValueOnce(bad);
        render(<FileAttachments {...base} />);
        expect(await screen.findByTestId("attach-route-unknown")).toBeTruthy();
        expect(screen.queryByRole("button", { name: "Upload here" })).toBeNull();
        expect(screen.getByRole("button", { name: "Choose an existing file" })).toBeTruthy();
      }
    });
    it("choosing a Microsoft file offers only reference and installation evidence (never workshop photo) and says why", async () => {
      linkPlanFile.mockResolvedValue({ error: null, notice: "File attached." });
      render(<FileAttachments {...base} roles={["install_evidence", "workshop_photo", "reference"]} files={cloudFiles} />);
      fireEvent.click(screen.getByRole("button", { name: "Choose an existing file" }));
      const roleSel = screen.getByLabelText("What is it") as HTMLSelectElement;
      expect([...roleSel.options].map((o) => o.value)).toContain("workshop_photo");
      fireEvent.change(roleSel, { target: { value: "workshop_photo" } });
      fireEvent.change(screen.getByLabelText("Project file or link"), { target: { value: "c1" } });
      const after = screen.getByLabelText("What is it") as HTMLSelectElement;
      expect([...after.options].map((o) => o.value)).toEqual(["reference", "install_evidence"]);
      expect(after.value).toBe("reference");                                         // the workshop-photo choice did not survive
      expect(screen.getByTestId("cloud-role-note").textContent).toMatch(/not as a workshop photo/);
      fireEvent.change(after, { target: { value: "install_evidence" } });
      fireEvent.click(screen.getByRole("button", { name: "Attach" }));
      await waitFor(() => expect(linkPlanFile).toHaveBeenCalled());
      expect(Object.fromEntries(linkPlanFile.mock.calls[0]![1] as FormData)).toMatchObject({ fileId: "c1", role: "install_evidence" });
    });
    it("a row that cannot hold a Microsoft file (workshop photo only) does not list it and says so; ordinary files stay", () => {
      render(<FileAttachments {...base} roles={["workshop_photo"]} files={cloudFiles} />);
      fireEvent.click(screen.getByRole("button", { name: "Choose an existing file" }));
      const opts = [...(screen.getByLabelText("Project file or link") as HTMLSelectElement).options].map((o) => o.textContent);
      expect(opts).toEqual(["Choose…", "Layout.pdf"]);
      expect(screen.getByTestId("cloud-hidden-note").textContent).toMatch(/reference or installation evidence/);
    });
    it("a Microsoft file is labelled in the picker; a file with a single allowed role sends it without a role select", async () => {
      linkPlanFile.mockResolvedValue({ error: null, notice: "File attached." });
      render(<FileAttachments {...base} roles={["reference"]} files={cloudFiles} />);
      fireEvent.click(screen.getByRole("button", { name: "Choose an existing file" }));
      expect(screen.getByRole("option", { name: "Microsoft: Site layout.dwg" })).toBeTruthy();
      fireEvent.change(screen.getByLabelText("Project file or link"), { target: { value: "c1" } });
      fireEvent.click(screen.getByRole("button", { name: "Attach" }));
      await waitFor(() => expect(linkPlanFile).toHaveBeenCalled());
      expect((linkPlanFile.mock.calls[0]![1] as FormData).get("role")).toBe("reference");
    });
    it("the database's refusal for a file that is not available (not on the pilot, switch off) is shown as is", async () => {
      linkPlanFile.mockResolvedValue({ error: "The Microsoft file integration is switched off for this person or this record" });
      render(<FileAttachments {...base} roles={["reference"]} files={cloudFiles} />);
      fireEvent.click(screen.getByRole("button", { name: "Choose an existing file" }));
      fireEvent.change(screen.getByLabelText("Project file or link"), { target: { value: "c1" } });
      fireEvent.click(screen.getByRole("button", { name: "Attach" }));
      expect(await screen.findByText(/switched off for this person or this record/)).toBeTruthy();
    });
    it("empty and failed lists are different: failed says could not load; empty on a Microsoft project says where files come from", async () => {
      route.mockResolvedValue({ route: "cloud" });
      const { rerender } = render(<FileAttachments {...base} files={[]} taskId="t1" />);
      await screen.findByTestId("attach-cloud-route");
      fireEvent.click(screen.getByRole("button", { name: "Choose an existing file" }));
      expect(screen.getByTestId("no-choices").textContent).toMatch(/task's Microsoft folder/);
      expect(screen.queryByText(/could not be loaded/)).toBeNull();
      rerender(<FileAttachments {...base} files={null} taskId="t1" />);
      expect(screen.getByText(/could not be loaded/)).toBeTruthy(); expect(screen.queryByTestId("no-choices")).toBeNull();
    });
    it("a linked Microsoft file previews through the open (ids only), labelled as a Microsoft file", async () => {
      getPlanFilePreview.mockResolvedValue({ kind: "other", url: "https://t.sharepoint.com/x", name: "Site layout", mime: null, error: null });
      const open = vi.spyOn(window, "open").mockReturnValue(null);
      render(<FileAttachments {...base} links={[link({ id: "k9", file_id: "c1", label: "Site layout.dwg", kind: "cloud", mime_type: null, size_bytes: null })]} />);
      expect(screen.getByText(/Microsoft file/)).toBeTruthy();
      fireEvent.click(screen.getByRole("button", { name: "Preview Site layout.dwg" }));
      expect(getPlanFilePreview).not.toHaveBeenCalled();                                     // no address is requested until Download
      fireEvent.click(screen.getByRole("button", { name: "Download" }));
      await waitFor(() => expect(open).toHaveBeenCalledWith("https://t.sharepoint.com/x", "_blank", "noopener,noreferrer"));
      expect(getPlanFilePreview).toHaveBeenCalledWith("c1", "p1", { download: true });
      open.mockRestore();
    });
    it("the route answer is shared by rows rendered together but asked again later (after an account or pilot change)", async () => {
      vi.useFakeTimers({ shouldAdvanceTime: true });
      try {
        route.mockResolvedValue({ route: "cloud" });
        render(<><FileAttachments {...base} targetId="i1" /><FileAttachments {...base} targetId="i2" /></>);
        await screen.findAllByTestId("attach-cloud-route");
        expect(route).toHaveBeenCalledTimes(1);                                              // one query for the page, none per row
        cleanup(); route.mockResolvedValue({ route: "legacy" });
        render(<FileAttachments {...base} />);
        await screen.findByRole("button", { name: "Upload here" }).catch(() => null);
        expect(route).toHaveBeenCalledTimes(1);                                              // still inside the sharing window
        cleanup();
        await vi.advanceTimersByTimeAsync(ROUTE_SHARE_MS + 50);
        render(<FileAttachments {...base} />);                                               // the pilot was switched off meanwhile
        expect(await screen.findByRole("button", { name: "Upload here" })).toBeTruthy();
        expect(route).toHaveBeenCalledTimes(2); expect(screen.queryByTestId("attach-cloud-route")).toBeNull();
      } finally { vi.useRealTimers(); }
    });
  });
});
