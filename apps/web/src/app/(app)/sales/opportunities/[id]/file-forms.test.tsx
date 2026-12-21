// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
afterEach(cleanup);

vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh: vi.fn() }) }));
vi.mock("@/lib/actions/crm", () => ({ addLink: vi.fn() }));
const route = vi.fn(async (_id?: string): Promise<{ route: string }> => ({ route: "legacy" }));
vi.mock("@/lib/actions/crmFiles", () => ({ getEnquiryUploadRoute: (a: string) => route(a) }));
const startUp = vi.fn(async (_a?: unknown): Promise<unknown> => ({ ok: true, message: "", session: { address: "https://up.example/s", expiresAt: null }, name: "b.pdf", startedAt: "t0", attempt: "ATT.1.2" }));
const regUp = vi.fn(async (_a?: unknown): Promise<unknown> => ({ ok: true, message: "", fileId: "cf", itemId: "ms-1", versionId: "v1", name: "b.pdf", sizeBytes: 3 }));
vi.mock("@/lib/actions/crmCloudFiles", () => ({ startEnquiryUpload: (a: unknown) => startUp(a), registerEnquiryUpload: (a: unknown) => regUp(a) }));
const privateUpload = vi.fn(async (..._a: unknown[]) => ({ error: null as string | null, fileId: "f" }));
vi.mock("./use-crm-upload", () => ({ CRM_FILE_ACCEPT: ".pdf", FILE_RULES_HELP: "rules", useCrmUpload: () => ({ upload: privateUpload, busy: false, phaseText: "" }) }));
const direct = vi.fn(async (_f: unknown, _s: unknown, _o?: unknown) => ({ id: "ms-1", name: "b.pdf", size: 3, etag: "E1", ctag: "C1" }));
vi.mock("@/lib/m365/upload-client", async (orig) => ({ ...(await orig<typeof import("@/lib/m365/upload-client")>()), uploadFileToSession: (f: unknown, s: unknown, o: unknown) => direct(f, s, o) }));
import { AddFileForms } from "./file-forms";

beforeEach(() => { [route, startUp, regUp, privateUpload, direct].forEach((m) => m.mockClear()); route.mockResolvedValue({ route: "legacy" }); });

describe("Add a file or link: the old upload and the Microsoft routing", () => {
  it("OFF / out of the pilot: the old private upload is unchanged (file field, Upload file, private path)", async () => {
    const { container } = render(<AddFileForms opportunityId="o" />);
    await waitFor(() => expect(route).toHaveBeenCalledWith("o"));
    const input = screen.getByLabelText("File") as HTMLInputElement;
    fireEvent.change(screen.getByLabelText("What is it"), { target: { value: "brief" } });
    Object.defineProperty(input, "files", { value: [new File(["abc"], "b.pdf", { type: "application/pdf" })] });
    fireEvent.submit(container.querySelector("form")!);
    await waitFor(() => expect(privateUpload).toHaveBeenCalledWith(expect.any(File), "brief", ""));
    expect(startUp).not.toHaveBeenCalled(); expect(screen.queryByTestId("upload-dropzone")).toBeNull();
  });
  it.each(["brief", "other"])("Microsoft-managed enquiry, purpose %s: the Microsoft upload replaces the private field; the bytes go straight to Microsoft and the private upload is never used", async (purpose) => {
    route.mockResolvedValue({ route: "cloud" });
    const { container } = render(<AddFileForms opportunityId="o" />);
    fireEvent.change(screen.getByLabelText("What is it"), { target: { value: purpose } });
    expect(await screen.findByTestId("add-file-cloud")).toBeTruthy();
    expect(screen.queryByLabelText("File")).toBeNull(); expect(container.querySelector("button[type=submit]")).toBeNull();
    fireEvent.change(screen.getByLabelText("Label (optional)"), { target: { value: "Site brief" } });
    fireEvent.change(screen.getByTestId("upload-input"), { target: { files: [new File(["abc"], "b.pdf", { type: "application/pdf" })] } });
    await waitFor(() => expect(regUp).toHaveBeenCalled());
    expect(startUp).toHaveBeenCalledWith({ opportunityId: "o", name: "b.pdf", sizeBytes: 3, purpose });
    expect(regUp).toHaveBeenCalledWith(expect.objectContaining({ purpose, label: "Site brief", sizeBytes: 3, itemId: "ms-1", etag: "E1", ctag: "C1", attempt: "ATT.1.2" }));
    expect(direct).toHaveBeenCalledTimes(1); expect(privateUpload).not.toHaveBeenCalled();
  });
  it.each(["proposal", "purchase_order", "authorised_email"])("Microsoft-managed enquiry, commercial purpose %s: the private path stays (file field and Upload file), with the plain message", async (purpose) => {
    route.mockResolvedValue({ route: "cloud" });
    render(<AddFileForms opportunityId="o" />);
    await waitFor(() => expect(route).toHaveBeenCalled());
    fireEvent.change(screen.getByLabelText("What is it"), { target: { value: purpose } });
    expect(await screen.findByTestId("commercial-stays-here")).toBeTruthy();
    expect(screen.getByLabelText("File")).toBeTruthy(); expect(screen.getByRole("button", { name: "Upload file" })).toBeTruthy(); expect(screen.queryByTestId("upload-dropzone")).toBeNull();
  });
  it("an unreadable routing answer offers no upload for a brief or other file (never the private field) but leaves commercial files alone", async () => {
    route.mockResolvedValue({ route: "unknown" });
    render(<AddFileForms opportunityId="o" />);
    expect((await screen.findByTestId("add-file-unknown")).textContent).toMatch(/could not be checked/);
    expect(screen.queryByLabelText("File")).toBeNull(); expect(screen.queryByRole("button", { name: "Upload file" })).toBeNull();
    fireEvent.change(screen.getByLabelText("What is it"), { target: { value: "proposal" } });
    expect(screen.getByLabelText("File")).toBeTruthy();
  });
  it("a stale form (route not known yet, then the server refuses): the refusal sentence is shown and nothing else happens", async () => {
    route.mockReturnValue(new Promise(() => {}) as never);
    const { container } = render(<AddFileForms opportunityId="o" />);
    privateUpload.mockResolvedValueOnce({ error: "This enquiry's briefs and other files are kept in Microsoft. Nothing was uploaded here.", fileId: "" } as never);
    Object.defineProperty(screen.getByLabelText("File"), "files", { value: [new File(["abc"], "b.pdf", { type: "application/pdf" })] });
    fireEvent.submit(container.querySelector("form")!);
    expect((await screen.findByRole("alert")).textContent).toMatch(/kept in Microsoft/);
    expect(startUp).not.toHaveBeenCalled();
  });
});
