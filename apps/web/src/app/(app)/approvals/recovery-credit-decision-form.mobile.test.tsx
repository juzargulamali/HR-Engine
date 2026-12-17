/**
 * @vitest-environment jsdom
 */
import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, render, screen } from "@testing-library/react";
import { readFileSync } from "node:fs";
import { join } from "node:path";

vi.mock("@/lib/actions/recoveryCredit", () => ({ adjustRecoveryCreditRequest: vi.fn(), decideRecoveryCreditRequest: vi.fn() }));

import { RecoveryCreditDecisionForm } from "./recovery-credit-decision-form";

afterEach(cleanup);

const props = {
  requestId: "r1",
  originalWorkDate: "2027-01-09",
  originalHours: 7,
  currentWorkDate: "2027-01-09",
  currentDays: 1,
  wasCorrected: false,
  canCorrect: true,
  checkedWithRequired: true,
};

describe("RecoveryCreditDecisionForm mobile layout", () => {
  it("is full width below md and only fixed w-72 from md up", () => {
    const { container } = render(<RecoveryCreditDecisionForm {...props} />);
    const root = container.firstElementChild as HTMLElement;
    const classes = root.className.split(/\s+/);
    expect(classes).toContain("w-full");
    expect(classes).toContain("min-w-0");
    expect(classes).toContain("max-w-full");
    expect(classes).toContain("md:w-72");
    expect(classes).not.toContain("w-72");
  });

  it("keeps the fields, labels and buttons", () => {
    render(<RecoveryCreditDecisionForm {...props} />);
    expect(screen.getByLabelText("Work date")).toHaveProperty("id", "work-date-r1");
    expect(screen.getByLabelText("Hours")).toHaveProperty("id", "hours-r1");
    expect(screen.getByLabelText(/Checked with/)).toHaveProperty("id", "checked-with-r1");
    for (const name of ["Save correction", "Approve", "Reject"]) expect(screen.getByRole("button", { name })).toBeTruthy();
  });
});

describe("approvals page Recovery Leave row cells", () => {
  const src = readFileSync(join(__dirname, "page.tsx"), "utf8");
  it("lets the evidence and decide cells stack and wrap below md", () => {
    expect(src).toContain('max-w-md space-y-1 text-sm text-muted-foreground max-md:max-w-full max-md:flex-col max-md:items-stretch');
    expect(src).toContain("max-md:break-words");
    expect(src).toContain('<TableCell className="max-md:flex-col max-md:items-stretch max-md:[&>*]:min-w-0 max-md:[&>*]:text-left">');
  });
});
