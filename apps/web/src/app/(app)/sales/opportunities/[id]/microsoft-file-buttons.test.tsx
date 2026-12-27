// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
afterEach(cleanup);
const open = vi.fn();
vi.mock("@/lib/actions/crmCloudFiles", () => ({ openEnquiryMicrosoftFile: (...a: unknown[]) => open(...a), openEnquiryMicrosoftFolder: vi.fn() }));
import { OpenMicrosoftFileButtons } from "./microsoft-file-buttons";

describe("OpenMicrosoftFileButtons", () => {
  it("opens the address at once, never shows it, and says the temporary address may stay usable until it expires", async () => {
    open.mockResolvedValue({ ok: true, message: "", address: "https://dl.example/secret", expiresAt: null, name: "b.pdf", notice: "This is a temporary address. It may keep working until it expires." });
    vi.stubGlobal("open", vi.fn(() => ({ location: { href: "" }, close: vi.fn(), opener: null })));
    render(<OpenMicrosoftFileButtons fileId="f" name="b.pdf" />);
    fireEvent.click(screen.getByRole("button", { name: "Open b.pdf" }));
    expect((await screen.findByTestId("address-notice")).textContent).toMatch(/may keep working until it expires/);
    expect(document.body.textContent).not.toMatch(/dl\.example/);
  });
  it("a changed revision is refused with the server's sentence and no notice", async () => {
    open.mockResolvedValue({ ok: false, message: "This file was changed in Microsoft after it was recorded. Select the current version on the checklist first." });
    vi.stubGlobal("open", vi.fn(() => ({ location: { href: "" }, close: vi.fn(), opener: null })));
    render(<OpenMicrosoftFileButtons fileId="f" name="b.pdf" />);
    fireEvent.click(screen.getByRole("button", { name: "Open b.pdf" }));
    await waitFor(() => expect(screen.getByRole("alert").textContent).toMatch(/changed in Microsoft/));
    expect(screen.queryByTestId("address-notice")).toBeNull();
  });
  it("a refusal shown for one state never outlives it: when the status changes (a retry, a recovered lookup) the buttons are re-created without the old message", async () => {
    open.mockResolvedValue({ ok: false, message: "This file was changed in Microsoft after it was recorded, so only the recorded version can be opened. Nothing was opened." });
    vi.stubGlobal("open", vi.fn(() => ({ location: { href: "" }, close: vi.fn(), opener: null })));
    const { rerender } = render(<OpenMicrosoftFileButtons key="changed:x" fileId="f" name="b.pdf" />);
    fireEvent.click(screen.getByRole("button", { name: "Open b.pdf" })); await waitFor(() => expect(screen.getByRole("alert")).toBeTruthy());
    rerender(<OpenMicrosoftFileButtons key="changed:none" fileId="f" name="b.pdf" />); expect(screen.queryByRole("alert")).toBeNull();
  });
});
