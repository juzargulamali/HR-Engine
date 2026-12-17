// @vitest-environment jsdom
import { render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";

vi.mock("@/components/workspace/clickable-row", () => ({ ClickableRow: () => null }));
vi.mock("@/components/workspace/panel-link", () => ({ PanelLink: () => null }));
vi.mock("./task-controls", () => ({ TaskAssigneeControl: () => null, TaskDueControl: () => null, TaskStatusControl: () => null }));

import { TaskFlags } from "./task-table";

const base = { blocked: false, needsReview: false, priority: "normal", open: true };
describe("TaskFlags My Work chips", () => {
  it("shows Waiting on <title> and the language badge", () => {
    render(<TaskFlags r={{ ...base, waitingOn: ["Cabling"], language: "ar" }} />);
    expect(screen.getByTestId("task-waiting-on").textContent).toContain("Waiting on Cabling");
    expect(screen.getByTestId("task-language").textContent).toContain("AR");
  });
  it("shows nothing when nothing is waiting and no language is known", () => {
    const { container } = render(<TaskFlags r={{ ...base, waitingOn: [], language: null }} />);
    expect(container.textContent).toBe("");
  });
});
