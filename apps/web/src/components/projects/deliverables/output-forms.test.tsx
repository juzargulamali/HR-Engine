// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";

const refresh = vi.fn();
vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh, push: vi.fn() }) }));
const submit = vi.fn();
vi.mock("@/lib/actions/projectsPhase2", () => ({
  assignOutputReviewer: vi.fn(), decideTaskOutput: vi.fn(), linkFeedbackToOutput: vi.fn(), rerouteOutputReview: vi.fn(), saveTaskOutput: vi.fn(), submitTaskOutput: (...a: unknown[]) => submit(...a),
}));
const prepare = vi.fn();
const route = vi.fn();
const finalize = vi.fn();
vi.mock("@/lib/actions/projectsFiles", () => ({ prepareProjectUpload: (...a: unknown[]) => prepare(...a), finalizeProjectUpload: (...a: unknown[]) => finalize(...a), getProjectFileUrl: vi.fn(), getProjectUploadRoute: (...a: unknown[]) => route(...a) }));
const uploadToSignedUrl = vi.fn();
vi.mock("@/lib/supabase/client", () => ({ createClient: () => ({ storage: { from: () => ({ uploadToSignedUrl }) } }) }));
import { SubmitVersionDialog } from "./output-forms";

HTMLDialogElement.prototype.showModal = function showModal(this: HTMLDialogElement) { this.setAttribute("open", ""); };
HTMLDialogElement.prototype.close = function close(this: HTMLDialogElement) { this.removeAttribute("open"); };

const props = { projectId: "p1", taskId: "t1", label: "Storyboard", expected: 1, nextNo: 2, files: [{ id: "f1", name: "Deck.pdf", kind: "file" as const }, { id: "f2", name: "Figma", kind: "link" as const }] };
const open = (p: { files?: typeof props.files | null } = {}) => { render(<SubmitVersionDialog {...props} {...p} />); fireEvent.click(screen.getByTestId("output-submit-open")); };
const sent = () => Object.fromEntries(submit.mock.calls[0]![1] as FormData);

beforeEach(() => { route.mockReset().mockResolvedValue({ route: "legacy" }); refresh.mockReset(); submit.mockReset().mockResolvedValue({ error: null, notice: "Submitted." }); prepare.mockReset(); finalize.mockReset(); uploadToSignedUrl.mockReset(); });
afterEach(cleanup);

describe("SubmitVersionDialog (props and behaviour unchanged)", () => {
  it("keeps its title, tabs and the next version number", () => {
    open();
    expect(screen.getByRole("heading", { name: /Submit version 2: Storyboard/ })).toBeTruthy();
    expect(screen.getAllByRole("tab").map((t) => t.textContent)).toEqual(["Upload a file", "Choose a project file", "Add a link"]);
    expect(screen.getByTestId("output-submit-go").textContent).toBe("Submit version 2");
  });
  it("uploads privately, then submits the version with the new file id", async () => {
    prepare.mockResolvedValue({ error: null, intentId: "in1", path: "q/p", token: "tok" });
    uploadToSignedUrl.mockResolvedValue({ error: null });
    finalize.mockResolvedValue({ error: null, id: "fnew" });
    open();
    const f = new File(["%PDF-1.7"], "v2.pdf", { type: "application/pdf" });
    fireEvent.change(screen.getByLabelText("File"), { target: { files: [f] } });
    fireEvent.click(screen.getByTestId("output-submit-go"));
    await waitFor(() => expect(submit).toHaveBeenCalled());
    expect(prepare).toHaveBeenCalledWith(expect.objectContaining({ projectId: "p1", name: "v2.pdf", purpose: "document", restricted: false }));
    expect(sent()).toMatchObject({ projectId: "p1", taskId: "t1", fileId: "fnew", expectedCurrent: "1", itemCount: "1" });
    expect(sent().clientKey).toBeTruthy();
    await waitFor(() => expect(refresh).toHaveBeenCalled());
  });
  it("a Microsoft-managed project: the private file field is replaced by a pointer to the Microsoft upload; nothing can be uploaded or submitted from this tab; the other tabs are unchanged", async () => {
    route.mockResolvedValue({ route: "cloud" });
    open();
    expect((await screen.findByTestId("output-upload-cloud")).textContent).toMatch(/kept in Microsoft/);
    expect(screen.getByRole("link", { name: "Your files for this task" }).getAttribute("href")).toBe("#task-working-files");
    expect(screen.queryByLabelText("File")).toBeNull();
    expect((screen.getByTestId("output-submit-go") as HTMLButtonElement).disabled).toBe(true);
    expect(prepare).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("tab", { name: "Add a link" }));
    expect((screen.getByTestId("output-submit-go") as HTMLButtonElement).disabled).toBe(false);          // links keep working
  });
  it("an unreadable routing answer offers no upload and says it could not be checked (never the private field)", async () => {
    route.mockResolvedValue({ route: "unknown" });
    open();
    expect((await screen.findByTestId("output-upload-unknown")).textContent).toMatch(/could not be checked/);
    expect(screen.queryByLabelText("File")).toBeNull(); expect(prepare).not.toHaveBeenCalled();
  });
  it("a stale form still on screen when the project turned cloud-ON: the server refusal is shown, the version is not submitted, nothing else is called", async () => {
    prepare.mockResolvedValue({ error: "This project's files are kept in Microsoft. Upload the file in the task's Microsoft folder. Nothing was uploaded here." });
    open();
    fireEvent.change(screen.getByLabelText("File"), { target: { files: [new File(["%PDF-1.7"], "v2.pdf", { type: "application/pdf" })] } });
    fireEvent.click(screen.getByTestId("output-submit-go"));
    expect((await screen.findByTestId("output-submit-error")).textContent).toMatch(/kept in Microsoft/);
    expect(uploadToSignedUrl).not.toHaveBeenCalled(); expect(submit).not.toHaveBeenCalled();
  });
  it("refuses a file over 20 MB on the device and sends nothing", async () => {
    open();
    const big = new File(["x"], "big.pdf", { type: "application/pdf" });
    Object.defineProperty(big, "size", { value: 21 * 1024 * 1024 });
    fireEvent.change(screen.getByLabelText("File"), { target: { files: [big] } });
    fireEvent.click(screen.getByTestId("output-submit-go"));
    expect((await screen.findByTestId("output-submit-error")).textContent).toMatch(/20 MB/);
    expect(prepare).not.toHaveBeenCalled();
    expect(submit).not.toHaveBeenCalled();
  });
  it("asks for a file when none was chosen", async () => {
    open();
    fireEvent.click(screen.getByTestId("output-submit-go"));
    expect((await screen.findByTestId("output-submit-error")).textContent).toBe("Choose a file to upload.");
  });
  it("shows the server's refusal of the upload and keeps what was typed", async () => {
    prepare.mockResolvedValue({ error: "You cannot upload here" });
    open();
    fireEvent.change(screen.getByLabelText(/Note for the reviewer/), { target: { value: "kept" } });
    fireEvent.change(screen.getByLabelText("File"), { target: { files: [new File(["%PDF-1.7"], "v2.pdf", { type: "application/pdf" })] } });
    fireEvent.click(screen.getByTestId("output-submit-go"));
    expect((await screen.findByTestId("output-submit-error")).textContent).toBe("You cannot upload here");
    expect((screen.getByLabelText(/Note for the reviewer/) as HTMLTextAreaElement).value).toBe("kept");
  });
  it("submits an existing project file", async () => {
    open();
    fireEvent.click(screen.getByRole("tab", { name: "Choose a project file" }));
    fireEvent.change(screen.getByLabelText("Project file or link"), { target: { value: "f1" } });
    fireEvent.click(screen.getByTestId("output-submit-go"));
    await waitFor(() => expect(submit).toHaveBeenCalled());
    expect(sent().fileId).toBe("f1");
    expect(prepare).not.toHaveBeenCalled();
  });
  it("says the list could not load (never 'no files') when the read failed", () => {
    open({ files: null });
    fireEvent.click(screen.getByRole("tab", { name: "Choose a project file" }));
    expect(screen.getByText(/could not be loaded/)).toBeTruthy();
  });
  it("submits a link with the changeable-document flag", async () => {
    open();
    fireEvent.click(screen.getByRole("tab", { name: "Add a link" }));
    fireEvent.change(screen.getByLabelText("Link (https://)"), { target: { value: "https://files.example.test/deck" } });
    fireEvent.click(screen.getByTestId("output-submit-go"));
    await waitFor(() => expect(submit).toHaveBeenCalled());
    expect(sent()).toMatchObject({ url: "https://files.example.test/deck", mutableLink: "on" });
  });
  it("shows the database's refusal of the submit", async () => {
    submit.mockResolvedValue({ error: "A newer version exists" });
    open();
    fireEvent.click(screen.getByRole("tab", { name: "Choose a project file" }));
    fireEvent.change(screen.getByLabelText("Project file or link"), { target: { value: "f1" } });
    fireEvent.click(screen.getByTestId("output-submit-go"));
    expect((await screen.findByTestId("output-submit-error")).textContent).toBe("A newer version exists");
    expect(refresh).not.toHaveBeenCalled();
  });
});
