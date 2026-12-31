/**
 * @vitest-environment jsdom
 */
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import { RunStepper, stepsDone } from "./run-stepper";

afterEach(cleanup);
const state = (status: string, sent_at: string | null = null) => ({ status, sent_at }) as never;

describe("payroll run progress", () => {
  it("counts only what the stored status shows, and sent only when sent", () => {
    expect([stepsDone(state("draft")), stepsDone(state("submitted")), stepsDone(state("pending_approval")), stepsDone(state("approved")), stepsDone(state("approved", "2026-12-01")), stepsDone(state("rejected"))]).toEqual([0, 1, 2, 3, 4, 0]);
  });
  it("names the current step and never says paid", () => {
    render(<RunStepper state={state("approved")} />);
    expect(screen.getByRole("list", { name: "Payroll run progress" }).textContent).toContain("Marked sent, current step");
    expect(screen.queryByText(/paid/i)).toBeNull();
  });
  it("a returned run has no current step", () => {
    render(<RunStepper state={state("rejected")} />);
    expect(document.querySelector("[aria-current]")).toBeNull();
  });
});
