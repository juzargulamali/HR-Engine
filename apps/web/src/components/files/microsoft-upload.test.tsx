// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
afterEach(cleanup);

const up = vi.hoisted(() => ({ upload: vi.fn() }));
vi.mock("@/lib/m365/upload-client", async (orig) => ({ ...(await orig<typeof import("@/lib/m365/upload-client")>()), uploadFileToSession: up.upload }));
import { MicrosoftUpload, type DirectUploadAdapter } from "./microsoft-upload";
import { UploadError } from "@/lib/m365/upload-client";

// The component against adapters that return EXACTLY what the real server actions return (see crmCloudFiles.registerEnquiryUpload and fileWorkspace.registerTaskFileUpload):
// a completed upload whose signed attempt or completion cTag cannot be proved is answered "unconfirmed" with the same-name files as candidates.
const CAND = { id: "item-1", name: "a.pdf", sizeBytes: 3, versionId: "v1" };
const UNPROVEN = { ok: false as const, message: "The upload could not be confirmed automatically. If it is the file you uploaded, choose it explicitly.", unconfirmed: { candidates: [CAND] } };
let a: { start: ReturnType<typeof vi.fn>; register: ReturnType<typeof vi.fn>; select: ReturnType<typeof vi.fn>; onRecorded: ReturnType<typeof vi.fn> };
const mount = (extra: Partial<DirectUploadAdapter> = {}) => render(<MicrosoftUpload adapter={{ start: a.start, register: a.register, select: a.select, ...extra } as DirectUploadAdapter} onRecorded={(n, i) => (a.onRecorded as unknown as (n: string, i?: unknown) => void)(n, i)} />);
const choose = () => fireEvent.change(screen.getByTestId("upload-input"), { target: { files: [new File(["abc"], "a.pdf")] } });
beforeEach(() => {
  up.upload.mockReset(); up.upload.mockResolvedValue({ id: "item-1", name: "a.pdf", size: 3, etag: "E1", ctag: "C1" });
  a = { start: vi.fn().mockResolvedValue({ ok: true, address: "https://up.example/s", expiresAt: null, attempt: "ATT.1.2" }), register: vi.fn(), select: vi.fn(), onRecorded: vi.fn() } as never;
});

describe("FM1: an unconfirmed answer on a COMPLETED upload shows the candidates", () => {
  it("initial registration (missing signed attempt / cTag): candidates and 'This is my file', not a bare unrecorded error", async () => {
    a.register.mockResolvedValue(UNPROVEN); mount(); choose();
    expect(await screen.findByTestId("upload-unconfirmed")).toBeTruthy();
    expect(screen.getByTestId("upload-candidates").textContent).toMatch(/a\.pdf/);
    expect(screen.getByRole("button", { name: "This is my file" })).toBeTruthy();
    expect(screen.queryByTestId("upload-unrecorded")).toBeNull();
    expect(screen.queryByTestId("upload-done")).toBeNull();                                  // never recorded automatically
    expect(up.upload).toHaveBeenCalledTimes(1);
  });
  it("Check again after that uses the recovery listing (no item id, so the same unprovable claim is not retried) and still shows the candidates", async () => {
    a.register.mockResolvedValue(UNPROVEN); mount(); choose();
    await screen.findByTestId("upload-unconfirmed");
    fireEvent.click(screen.getByRole("button", { name: "Check again" }));
    await waitFor(() => expect(a.register).toHaveBeenCalledTimes(2));
    expect(a.register.mock.calls[1]![2].itemId).toBeUndefined();
    expect(a.register.mock.calls[1]![2].ctag).toBeUndefined();
    expect((await screen.findByTestId("upload-candidates")).textContent).toMatch(/a\.pdf/);
    expect(up.upload).toHaveBeenCalledTimes(1);                                              // never sent again
  });
  it("Check again from an UNRECORDED receipt whose retry is answered unconfirmed also shows the candidates", async () => {
    a.register.mockResolvedValueOnce({ ok: false, message: "The file could not be checked (unavailable). Nothing was recorded. Try again." });
    mount(); choose();
    await screen.findByTestId("upload-unrecorded");
    a.register.mockResolvedValueOnce(UNPROVEN);
    fireEvent.click(screen.getByRole("button", { name: "Check again" }));
    expect(await screen.findByTestId("upload-candidates")).toBeTruthy();
    expect(screen.queryByTestId("upload-unrecorded")).toBeNull();
  });
  it("'This is my file' records by explicit selection once", async () => {
    a.register.mockResolvedValue(UNPROVEN); a.select.mockResolvedValue({ ok: true, item: { id: "item-1", versionId: "v1" } }); mount(); choose();
    fireEvent.click(await screen.findByRole("button", { name: "This is my file" }));
    await waitFor(() => expect(screen.getByTestId("upload-done")).toBeTruthy());
    expect(a.select).toHaveBeenCalledTimes(1);
    expect(a.onRecorded).toHaveBeenCalledWith("a.pdf", { id: "item-1", versionId: "v1" });
  });
  it("J1d wording: after an explicit selection (possibly of a record someone else already selected) the screen never claims 'Uploaded.'", async () => {
    a.register.mockResolvedValue(UNPROVEN); a.select.mockResolvedValue({ ok: true, item: { id: "item-1", versionId: "v1" } }); mount(); choose();
    fireEvent.click(await screen.findByRole("button", { name: "This is my file" }));
    const done = await screen.findByTestId("upload-done");
    expect(done.textContent).not.toMatch(/uploaded/i);
    expect(done.textContent).toMatch(/recorded in the list/i);
    expect(done.textContent).not.toMatch(/\b(you|your|jz|omar)\b/i);                         // no claim about who sent it
  });
  it("an automatic registration of a finished upload still says 'Uploaded.'", async () => {
    a.register.mockResolvedValue({ ok: true, item: { id: "item-1", versionId: "v1" } }); mount(); choose();
    expect((await screen.findByTestId("upload-done")).textContent).toBe("Uploaded.");
  });
});

describe("FM1: temporary read error vs definitive mismatch vs incomplete folder read", () => {
  it("a temporary read error keeps the receipt: Check again re-asks the SAME claim (never a new upload)", async () => {
    a.register.mockResolvedValueOnce({ ok: false, code: "retry", message: "The file could not be checked (unavailable). Nothing was recorded. Try again." });
    mount(); choose(); await screen.findByTestId("upload-unrecorded");
    a.register.mockResolvedValueOnce({ ok: true, item: { id: "item-1", versionId: "v1" } });
    fireEvent.click(screen.getByRole("button", { name: "Check again" }));
    await waitFor(() => expect(screen.getByTestId("upload-done")).toBeTruthy());
    expect(a.register.mock.calls[1]![2]).toMatchObject({ itemId: "item-1", ctag: "C1", attempt: "ATT.1.2" });
    expect(up.upload).toHaveBeenCalledTimes(1);
  });
  it("a definitive revision mismatch is NOT retried as the same claim: it offers to look at the folder (recovery listing) instead", async () => {
    a.register.mockResolvedValueOnce({ ok: false, code: "changed", message: "The file in the folder was changed after your upload finished. Nothing was recorded." });
    mount(); choose(); await screen.findByTestId("upload-unrecorded");
    expect(screen.queryByRole("button", { name: "Check again" })).toBeNull();
    a.register.mockResolvedValueOnce(UNPROVEN);
    fireEvent.click(screen.getByRole("button", { name: "See the files in the folder" }));
    await waitFor(() => expect(a.register).toHaveBeenCalledTimes(2));
    expect(a.register.mock.calls[1]![2].itemId).toBeUndefined();
    expect(await screen.findByTestId("upload-candidates")).toBeTruthy();
  });
  it("an incomplete folder read never says the file is absent", async () => {
    a.register.mockResolvedValueOnce(UNPROVEN); mount(); choose(); await screen.findByTestId("upload-unconfirmed");
    a.register.mockResolvedValueOnce({ ok: false, message: "The folder could not be read completely. Nothing was recorded. Try again." });
    fireEvent.click(screen.getByRole("button", { name: "Check again" }));
    await waitFor(() => expect(a.register).toHaveBeenCalledTimes(2));
    await screen.findByText(/could not be read completely/);
    expect(screen.queryByTestId("upload-nothing-arrived")).toBeNull();
    expect(screen.queryByRole("button", { name: "Upload again" })).toBeNull();
  });
  it("a lost reply followed by an incomplete read never says 'nothing arrived' and does not offer Upload again", async () => {
    up.upload.mockRejectedValue(new UploadError("unconfirmed", "lost"));
    a.register.mockResolvedValue({ ok: false, message: "The folder could not be read completely. Nothing was recorded. Try again." });
    mount(); choose(); await screen.findByTestId("upload-unconfirmed");
    expect(screen.queryByTestId("upload-nothing-arrived")).toBeNull();
    expect(screen.queryByRole("button", { name: "Upload again" })).toBeNull();
  });
  it("an empty, COMPLETE listing is the only case that says it probably did not arrive", async () => {
    up.upload.mockRejectedValue(new UploadError("unconfirmed", "lost"));
    a.register.mockResolvedValue({ ok: false, message: "x", unconfirmed: { candidates: [] } });
    mount(); choose();
    expect(await screen.findByTestId("upload-nothing-arrived")).toBeTruthy();
  });
});
