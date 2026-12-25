// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
afterEach(cleanup);

const a = vi.hoisted(() => ({ avail: vi.fn(), startDup: vi.fn(), verifyDup: vi.fn(), perms: vi.fn(), cleanup: vi.fn(), up: vi.fn() }));
vi.mock("@/lib/actions/m365Diagnostic", () => ({
  getDiagnosticAvailable: a.avail, diagnosticStartDuplicate: a.startDup, diagnosticVerifyDuplicate: a.verifyDup, diagnosticPermissions: a.perms, diagnosticCleanupGuidance: a.cleanup,
  diagnosticCheckCopy: vi.fn(), diagnosticCopy: vi.fn(), diagnosticDownloadAddress: vi.fn(), diagnosticReadRevision: vi.fn(), diagnosticStartUpload: vi.fn(), diagnosticVerifyUpload: vi.fn(),
}));
vi.mock("@/lib/m365/upload-client", async (orig) => ({ ...(await orig<typeof import("@/lib/m365/upload-client")>()), uploadFileToSession: a.up, cancelUploadSession: vi.fn(async () => undefined) }));
import { M365DiagnosticPanel } from "./m365-diagnostic-panel";
import { UploadError } from "@/lib/m365/upload-client";

describe("M365DiagnosticPanel", () => {
  it("renders nothing unless the server says it is available", async () => {
    a.avail.mockResolvedValue(false);
    const { container } = render(<M365DiagnosticPanel opportunityId="o" />);
    await waitFor(() => expect(a.avail).toHaveBeenCalled());
    expect(container.textContent).toBe("");
  });
  it("the duplicate step stores the server's baseline and hands it back to the check (never invents one)", async () => {
    a.avail.mockResolvedValue(true);
    a.startDup.mockResolvedValue({ ok: true, report: { step: "duplicate", pass: true, reason: "A second upload address was created." }, session: { address: "https://up.example/s", expiresAt: null }, baseline: "BASELINE-JSON" });
    a.up.mockRejectedValue(new UploadError("name_conflict", "exists", true));
    a.verifyDup.mockResolvedValue({ ok: true, report: { step: "duplicate", pass: true, reason: "Unchanged." } });
    render(<M365DiagnosticPanel opportunityId="o" />);
    fireEvent.click(await screen.findByRole("button", { name: "4. Duplicate-name test" }));
    await waitFor(() => expect(a.verifyDup).toHaveBeenCalledWith("o", true, "BASELINE-JSON"));
  });
  it("a 409 that Microsoft did not confirm as nameAlreadyExists is not reported to the check as a refused duplicate", async () => {
    a.avail.mockResolvedValue(true);
    a.startDup.mockResolvedValue({ ok: true, report: { step: "duplicate", pass: true, reason: "A second upload address was created." }, session: { address: "https://up.example/s", expiresAt: null }, baseline: "BASELINE-JSON" });
    a.up.mockRejectedValue(new UploadError("name_conflict", "exists", false));
    a.verifyDup.mockResolvedValue({ ok: true, report: { step: "duplicate", pass: false, reason: "not refused" } });
    render(<M365DiagnosticPanel opportunityId="o" />);
    fireEvent.click(await screen.findByRole("button", { name: "4. Duplicate-name test" }));
    await waitFor(() => expect(a.verifyDup).toHaveBeenCalledWith("o", false, "BASELINE-JSON"));
  });
  it("an inconclusive report is shown as INCONCLUSIVE, not PASS or FAIL", async () => {
    a.avail.mockResolvedValue(true);
    a.perms.mockResolvedValue({ ok: true, report: { step: "permissions", pass: false, inconclusive: true, reason: "The expected owner principals are not visible to the app." } });
    render(<M365DiagnosticPanel opportunityId="o" />);
    fireEvent.click(await screen.findByRole("button", { name: "8. Permission visibility" }));
    expect((await screen.findByTestId("diag-verdict")).textContent).toBe("INCONCLUSIVE");
  });
  it("cleanup guidance names only what the server names; the panel itself says nothing is deleted and never mentions a recycle bin", async () => {
    a.avail.mockResolvedValue(true);
    a.cleanup.mockResolvedValue({ ok: true, lines: ["Delete only diagnostic-seed.bin and diagnostic-seed-copy.bin. Do not delete anything else."] });
    render(<M365DiagnosticPanel opportunityId="o" />);
    fireEvent.click(await screen.findByRole("button", { name: "9. Cleanup guidance" }));
    await screen.findByText(/diagnostic-seed-copy\.bin/);
    expect(document.body.textContent).not.toMatch(/recycle/i); expect(document.body.textContent).toMatch(/Nothing here deletes anything/);
  });
});
