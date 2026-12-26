import { describe, expect, it } from "vitest";
import { listHeading } from "./list-heading";

describe("INT-3: the employee list title says what the rows are", () => {
  it("a status filter names that status; Terminated is the former-employee view and is never called Active", () => {
    expect(listHeading(false, "terminated")).toBe("Terminated employees (former)");
    expect(listHeading(false, "active")).toBe("Active employees");
    expect(listHeading(false, "on_leave")).toBe("Employees on leave");
    expect(listHeading(false, "suspended")).toBe("Suspended employees");
  });
  it("no filter says Employees (every status), and showing deleted says so", () => {
    expect(listHeading(false, "")).toBe("Employees");
    expect(listHeading(true, "")).toBe("All employees (including deleted)");
    expect(listHeading(true, "terminated")).toBe("Terminated employees (former) (including deleted)");
  });
});
