import { describe, expect, it, vi } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";

// The send is in progress when the transition is pending; the test chooses that state.
let pending = false;
vi.mock("react", async (orig) => ({ ...(await orig<typeof import("react")>()), useTransition: () => [pending, (fn: () => void) => fn()] }));
vi.mock("@/lib/actions/payroll", () => ({ deletePayrollRun: vi.fn(), markPayrollSent: vi.fn(), regenerateLines: vi.fn(), submitPayrollRun: vi.fn() }));

import { RunActions } from "./run-actions";

const render = (p: Partial<Parameters<typeof RunActions>[0]> = {}) =>
  renderToStaticMarkup(<RunActions runId="r1" companyId="c1" status="submitted" sentAt={null} needsRouting {...p} />);

describe("a submitted payroll run that never reached an approver", () => {
  it("says 'Ready to send for approval.' while the button can be pressed", () => {
    pending = false;
    const html = render();
    expect(html).toContain("Ready to send for approval.");
    // Enabled: the button is there, and it does not carry the disabled attribute (the same positive pattern the disabled cases match).
    expect(html).toMatch(/<button[^>]*>Send for approval/);
    expect(html).not.toMatch(/<button[^>]*\sdisabled=""[^>]*>Send for approval/);
  });
  it("does not say 'Ready' while the send is in progress; the button is disabled and reads Sending", () => {
    pending = true;
    const html = render();
    expect(html).not.toContain("Ready to send for approval");
    expect(html).toMatch(/<button[^>]*\sdisabled=""[^>]*>Sending…/);
  });
  it("a held run is still not called ready and cannot be sent, pending or not (unchanged)", () => {
    for (pending of [false, true]) {
      const html = render({ onHold: true });
      expect(html).not.toContain("Ready to send for approval");
      expect(html).toContain("cannot be sent for approval yet");
      expect(html).toMatch(/<button[^>]*\sdisabled=""/);
    }
  });
});
