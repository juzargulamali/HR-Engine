import { describe, expect, it, vi } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";

// The send is in progress when the transition is pending; the test chooses that state.
let pending = false;
vi.mock("react", async (orig) => ({ ...(await orig<typeof import("react")>()), useTransition: () => [pending, (fn: () => void) => fn()] }));
vi.mock("@/lib/actions/payroll", () => ({ deletePayrollRun: vi.fn(), markPayrollSent: vi.fn(), regenerateLines: vi.fn(), submitPayrollRun: vi.fn(), replaceRejectedRun: vi.fn() }));

import { RunActions } from "./run-actions";

const render = (p: Partial<Parameters<typeof RunActions>[0]> = {}) =>
  renderToStaticMarkup(<RunActions runId="r1" canPrepare canMarkSent status="submitted" sentAt={null} needsRouting {...p} />);

// CHANGED (payroll roles): HR prepares and submits; the labels say where the run goes (Finance), and each side gets only its own buttons.
describe("a submitted payroll run that never reached Finance", () => {
  it("says 'Ready to send to Finance.' while the button can be pressed", () => {
    pending = false;
    const html = render();
    expect(html).toContain("Ready to send to Finance.");
    // Enabled: the button is there, and it does not carry the disabled attribute (the same positive pattern the disabled cases match).
    expect(html).toMatch(/<button[^>]*>Send to Finance/);
    expect(html).not.toMatch(/<button[^>]*\sdisabled=""[^>]*>Send to Finance/);
  });
  it("does not say 'Ready' while the send is in progress; the button is disabled and reads Sending", () => {
    pending = true;
    const html = render();
    expect(html).not.toContain("Ready to send to Finance");
    expect(html).toMatch(/<button[^>]*\sdisabled=""[^>]*>Sending…/);
  });
  it("a held run is still not called ready and cannot be sent, pending or not (unchanged)", () => {
    for (pending of [false, true]) {
      const html = render({ onHold: true });
      expect(html).not.toContain("Ready to send to Finance");
      expect(html).toContain("cannot be sent to Finance yet");
      expect(html).toMatch(/<button[^>]*\sdisabled=""/);
    }
  });
});

describe("a draft whose records changed since the last check (round 2)", () => {
  const draft = (p: Partial<Parameters<typeof RunActions>[0]> = {}) => renderToStaticMarkup(<RunActions runId="r1" canPrepare canMarkSent status="draft" sentAt={null} {...p} />);
  const SUBMIT_DISABLED = /<button[^>]*\sdisabled=""[^>]*>Submit to Finance/;
  it("Submit is not offered and the reason and the way forward are said; Re-check stays pressable", () => {
    pending = false;
    const html = draft({ changedSinceCheck: 1 });
    expect(html).toMatch(SUBMIT_DISABLED);
    expect(html).toContain("The records for 1 person changed since the lines were last checked.");
    expect(html).toContain("then submit");
    expect(html).not.toMatch(/<button[^>]*\sdisabled=""[^>]*>Re-check for new lines/);
  });
  it("an unreadable check never counts as 'nothing changed'", () => {
    pending = false;
    const html = draft({ changedSinceCheck: null });
    expect(html).toMatch(SUBMIT_DISABLED);
    expect(html).toContain("could not be loaded, so this run cannot be submitted yet");
  });
  it("nothing changed and no open case: Submit is offered as before", () => {
    pending = false;
    expect(draft({ changedSinceCheck: 0, openReviews: 0 })).not.toMatch(SUBMIT_DISABLED);
    expect(draft()).not.toMatch(SUBMIT_DISABLED);
  });
});

describe("payroll correction: an unchecked draft and a rejected run", () => {
  const card = (p: Partial<Parameters<typeof RunActions>[0]>) => renderToStaticMarkup(<RunActions runId="r1" canPrepare canMarkSent sentAt={null} status="draft" {...p} />);
  it("an unchecked draft: Submit is disabled with the reason, Re-check is not", () => {
    pending = false;
    const html = card({ unchecked: true });
    expect(html).toMatch(/<button[^>]*\sdisabled=""[^>]*>Submit to Finance/);
    expect(html).not.toMatch(/<button[^>]*\sdisabled=""[^>]*>Re-check for new lines/);
    expect(html).toContain("Not checked yet.");
  });
  it("a rejected run shows the replacement button only when one can be prepared", () => {
    pending = false;
    expect(card({ status: "rejected", canReplace: true })).toMatch(/<button[^>]*>Prepare a replacement run<\/button>/);
    expect(card({ status: "rejected", canReplace: false })).toBe("");
    expect(card({ status: "approved", sentAt: "2041-06-02T09:00:00Z", canReplace: true })).toBe(""); // approved and sent stay locked
  });
});

describe("payroll roles: who gets which button", () => {
  const card = (p: Partial<Parameters<typeof RunActions>[0]>) => renderToStaticMarkup(<RunActions runId="r1" canPrepare={false} canMarkSent={false} sentAt={null} status="draft" {...p} />);
  it("a Finance person who is not HR gets nothing on a draft, a returned run or an unrouted one; HR gets nothing on an approved run", () => {
    pending = false;
    expect(card({ status: "draft" })).toBe("");
    expect(card({ status: "rejected", canReplace: true })).toBe("");
    expect(card({ status: "submitted", needsRouting: true })).toBe("");
    expect(card({ status: "approved", canPrepare: true })).toBe("");
    expect(card({ status: "approved", canMarkSent: true })).toMatch(/<button[^>]*>Mark as sent<\/button>/);
  });
  it("open review cases do not stop HR submitting: the cases go to Finance with the run, and the page says so", () => {
    pending = false;
    const html = card({ canPrepare: true, openReviews: 2 });
    expect(html).not.toMatch(/<button[^>]*\sdisabled=""[^>]*>Submit to Finance/);
    expect(html).toContain("2 people need a Finance decision (listed above). You can submit: the cases go to Finance with the run, and Finance cannot forward it until they are decided.");
    expect(card({ canPrepare: true, openReviews: null })).toMatch(/<button[^>]*\sdisabled=""[^>]*>Submit to Finance/); // unreadable is never "none"
  });
});
