/**
 * @vitest-environment jsdom
 */
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

const assignRole = vi.fn();
vi.mock("@/lib/actions/users", () => ({ assignRole: (...a: unknown[]) => assignRole(...a) }));

import { AssignRoleForm } from "./assign-role-form";
import { ALL_COMPANIES_CHOICE } from "@/lib/people-access/role-scope";

// HR Batch 1 (PEOPLE-11, FOUND-06): "all companies" is an explicit, labelled choice with a confirmation, never the result of a blank. Fictional data.
const users = [{ id: "u1", email: "fictional.person@example.test", full_name: "Fictional Person" }];
const companies = [{ id: "c1", legal_name: "Fictional Alpha LLC" }, { id: "c2", legal_name: "Fictional Beta LLC" }];
afterEach(() => { cleanup(); assignRole.mockReset(); });

describe("AssignRoleForm", () => {
  it("starts with no company chosen: the company is required and the default is not 'All companies'", () => {
    render(<AssignRoleForm users={users} companies={companies} defaultUserId="u1" />);
    const company = screen.getByLabelText("Company") as HTMLSelectElement;
    expect(company.value).toBe("");
    expect(company.required).toBe(true);
    expect(company.options[0]!.disabled).toBe(true);
    expect(screen.queryByTestId("all-companies-confirm")).toBeNull();
    expect(screen.getByRole("button", { name: "Grant role" })).toBeTruthy();
  });

  it("choosing All companies shows what it means, names the role, and keeps the button disabled until the confirmation is ticked", () => {
    render(<AssignRoleForm users={users} companies={companies} defaultUserId="u1" />);
    fireEvent.change(screen.getByLabelText("Role"), { target: { value: "finance" } });
    fireEvent.change(screen.getByLabelText("Company"), { target: { value: ALL_COMPANIES_CHOICE } });
    const confirm = screen.getByTestId("all-companies-confirm");
    expect(confirm.textContent).toMatch(/every company/);
    expect(confirm.textContent).toMatch(/including companies added later/);
    const button = screen.getByRole("button", { name: "Grant role for all companies" }) as HTMLButtonElement;
    expect(button.disabled).toBe(true);
    fireEvent.click(screen.getByRole("checkbox"));
    expect(button.disabled).toBe(false);
    // Going back to one company removes the confirmation, and choosing All companies again asks again.
    fireEvent.change(screen.getByLabelText("Company"), { target: { value: "c1" } });
    expect(screen.queryByTestId("all-companies-confirm")).toBeNull();
    fireEvent.change(screen.getByLabelText("Company"), { target: { value: ALL_COMPANIES_CHOICE } });
    expect((screen.getByRole("checkbox") as HTMLInputElement).checked).toBe(false);
  });

  it("a refused grant shows the reason and keeps the person, role and company that were chosen", async () => {
    assignRole.mockResolvedValue({ error: "You cannot give yourself a role or widen your own access. Another System Administrator must do it." });
    const { container } = render(<AssignRoleForm users={users} companies={companies} defaultUserId="u1" />);
    fireEvent.change(screen.getByLabelText("Role"), { target: { value: "hr_admin" } });
    fireEvent.change(screen.getByLabelText("Company"), { target: { value: "c2" } });
    await act(async () => { fireEvent.submit(container.querySelector("form")!); });
    expect(await screen.findByText(/cannot give yourself a role/)).toBeTruthy();
    expect((screen.getByLabelText("User") as HTMLSelectElement).value).toBe("u1");
    expect((screen.getByLabelText("Role") as HTMLSelectElement).value).toBe("hr_admin");
    expect((screen.getByLabelText("Company") as HTMLSelectElement).value).toBe("c2");
    const sent = assignRole.mock.calls[0]![1] as FormData;
    expect(sent.get("companyId")).toBe("c2");
    expect(sent.get("confirmAllCompanies")).toBeNull();
  });
});
