/**
 * @vitest-environment jsdom
 */
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
vi.mock("next/link", () => ({ default: ({ href, children, ...rest }: { href: string; children: React.ReactNode }) => <a href={href} {...rest}>{children}</a> }));
import { PayrollSendExceptions, loadPayrollSendExceptions } from "./payroll-send-exceptions-section";

// Row 97: "Payroll send exceptions" on Approvals. Fictional data only.
afterEach(cleanup);
const client = (answer: unknown) => ({ rpc: async () => answer }) as never;
const item = { exception_id: "x1", run_id: "r1", company_name: "Fictional Alder LLC", period: "2041-05", status: "requested", requested_by_name: "Fictional Finance", requested_at: null, can_decide: true };

describe("Payroll send exceptions", () => {
  it("a founder sees the request waiting on them with a link to the run", async () => {
    render(<PayrollSendExceptions load={await loadPayrollSendExceptions(client({ data: [item], error: null }))} />);
    expect(screen.getByText("Payroll send exceptions")).toBeTruthy();
    expect(screen.getByTestId("send-exception-x1").textContent).toMatch(/Fictional Alder LLC · payroll month 2041-05 · waiting on you/);
    expect(screen.getByRole("link", { name: "Open the payroll run" }).getAttribute("href")).toBe("/payroll/r1");
  });
  it("nothing waiting and not installed draw nothing; a failed or unreadable read says it could not load", async () => {
    expect(render(<PayrollSendExceptions load={await loadPayrollSendExceptions(client({ data: [], error: null }))} />).container.innerHTML).toBe("");
    cleanup();
    expect(render(<PayrollSendExceptions load={await loadPayrollSendExceptions(client({ data: null, error: { code: "PGRST202", message: "x" } }))} />).container.innerHTML).toBe("");
    cleanup();
    render(<PayrollSendExceptions load={await loadPayrollSendExceptions(client({ data: null, error: { code: "57014", message: "t" } }))} />);
    expect(document.body.textContent).toContain("Could not load the payroll send exceptions");
  });
});
