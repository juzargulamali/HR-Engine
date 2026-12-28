// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
afterEach(cleanup);

// Batch 4 / R3 (Step 12D): an earlier "Uploaded." line is cleared when the purpose changes or another file is started.
vi.mock("@/lib/m365/upload-client", async (orig) => ({ ...(await orig<typeof import("@/lib/m365/upload-client")>()), uploadFileToSession: vi.fn(async () => ({ id: "i", name: "x", size: 1, etag: "E", ctag: "C" })) }));
import { MicrosoftUpload, type DirectUploadAdapter } from "./microsoft-upload";

const adapter = { start: async () => ({ ok: true, address: "https://up.example/s", expiresAt: null, attempt: "A" }), register: async () => ({ ok: true }) } as DirectUploadAdapter;
const choose = (name: string) => fireEvent.change(screen.getByTestId("upload-input"), { target: { files: [new File(["a"], name)] } });

describe("MicrosoftUpload success reset", () => {
  it("clears the finished line on a purpose change and on the next file", async () => {
    const onStart = vi.fn();
    const view = (purpose: string) => <MicrosoftUpload adapter={adapter} onRecorded={() => undefined} successResetKey={purpose} onStart={onStart} />;
    const { rerender } = render(view("other"));
    choose("a.pdf");
    await screen.findByTestId("upload-done");
    rerender(view("brief"));
    expect(screen.queryByTestId("upload-done")).toBeNull();
    choose("b.pdf");
    await screen.findByTestId("upload-b.pdf");
    choose("c.pdf");
    await screen.findByTestId("upload-c.pdf");
    expect(screen.queryByTestId("upload-b.pdf")).toBeNull();
    expect(onStart).toHaveBeenCalledTimes(3);
  });
  it("keeps finished lines where no reset key is given (project task files)", async () => {
    render(<MicrosoftUpload adapter={adapter} onRecorded={() => undefined} />);
    choose("a.pdf");
    await screen.findByTestId("upload-done");
    choose("b.pdf");
    await screen.findByTestId("upload-b.pdf");
    expect(screen.getByTestId("upload-a.pdf")).toBeTruthy();
  });
});
