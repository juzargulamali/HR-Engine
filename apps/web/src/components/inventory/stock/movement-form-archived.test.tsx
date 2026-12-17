/**
 * @vitest-environment jsdom
 */
import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { FormContext } from "@/lib/inventory/stock-candidates";
import { MovementForm } from "./movement-form";
import type { MovementServices } from "./movement-services";

const proj = (id: string, status: string) => ({ id, companyId: "c1", reference: `R-${id}`, name: id, status });
const context: FormContext = {
  locations: [{ id: "l1", companyId: "c1", companyName: "Enginious", name: "Dubai warehouse", timezone: "Asia/Dubai", bins: [] }],
  destinations: [],
  // The loader lists an archived project only when equipment is still out on it.
  projects: [proj("live", "active"), proj("done", "completed"), proj("arch", "archived")],
  requests: [], transfers: [], rentals: [], canSeeCostsByCompany: { c1: false },
};
const services = {} as MovementServices;
afterEach(cleanup);

const options = (label: string) => within(screen.getByLabelText(label)).getAllByRole("option").map((o) => o.textContent ?? "");

describe("MovementForm: archived project with equipment still out", () => {
  it("Return lists it, labelled; a completed project is still listed as before", () => {
    render(<MovementForm kind="return" services={services} context={context} />);
    fireEvent.click(screen.getByLabelText("A project"));
    const o = options("Which project?");
    expect(o).toContain("R-arch · arch (archived, equipment still out)");
    expect(o).toContain("R-done · done (completed)");
  });
  it("Dispatch does not list it (nor the completed one)", () => {
    render(<MovementForm kind="dispatch" services={services} context={context} />);
    const o = options("Which project?");
    expect(o.some((t) => t.includes("R-arch"))).toBe(false);
    expect(o.some((t) => t.includes("R-live"))).toBe(true);
    expect(o.some((t) => t.includes("R-done"))).toBe(false);
  });
});
