// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

const refresh = vi.hoisted(() => vi.fn());
const m = vi.hoisted(() => ({ handoff: vi.fn(), prep: vi.fn() }));
vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh }) }));
vi.mock("@/lib/actions/fm2Accountability", () => ({ openMarketingHandoff: m.handoff }));
vi.mock("@/lib/actions/fm1Container", () => ({ prepareActivationFolders: m.prep }));
import { Fm2MarketingHandoff } from "./marketing-handoff";
import { Fm1ActivationFolders } from "../fm1/activation-folders";
import { deliveryText } from "@/lib/fm2/model";
afterEach(() => { cleanup(); vi.clearAllMocks(); });

describe("marketing hand-off", () => {
  const props = { projectId: "p1", people: [{ id: "u1", name: "Mina" }], files: [{ id: "f1", name: "Final render" }, { id: "f2", name: "Walkthrough" }] };
  it("nothing to choose from renders nothing", () => { expect(render(<Fm2MarketingHandoff projectId="p1" people={[]} files={props.files} />).container.textContent).toBe(""); expect(render(<Fm2MarketingHandoff projectId="p1" people={props.people} files={[]} />).container.textContent).toBe(""); });
  it("sends only the ticked files to the named person, once; the button needs both", async () => {
    m.handoff.mockResolvedValue({ error: null });
    render(<Fm2MarketingHandoff {...props} />);
    const go = screen.getByRole("button", { name: /Hand over/ }) as HTMLButtonElement; expect(go.disabled).toBe(true);
    fireEvent.click(screen.getByLabelText("Final render")); fireEvent.change(screen.getByLabelText("Who reviews"), { target: { value: "u1" } });
    fireEvent.click(screen.getByRole("button", { name: /Hand over/ }));
    await waitFor(() => expect(m.handoff).toHaveBeenCalledWith({ projectId: "p1", fileIds: ["f1"], ownerId: "u1" }));
    expect((await screen.findByTestId("fm2-handoff-msg")).textContent).toBe("Handed over for marketing review."); expect(refresh).toHaveBeenCalled();
  });
  it("the database's refusal is shown in its own words and nothing refreshes", async () => {
    m.handoff.mockResolvedValue({ error: "Only cleared project files can be handed over" });
    render(<Fm2MarketingHandoff {...props} />);
    fireEvent.click(screen.getByLabelText("Walkthrough")); fireEvent.change(screen.getByLabelText("Who reviews"), { target: { value: "u1" } }); fireEvent.click(screen.getByRole("button", { name: /Hand over/ }));
    expect((await screen.findByTestId("fm2-handoff-msg")).textContent).toMatch(/cleared/); expect(refresh).not.toHaveBeenCalled();
  });
});

describe("activation folders", () => {
  it("no confirmed activation renders nothing; each confirmed one has its own button and shows what was made, kept and flagged", async () => {
    expect(render(<Fm1ActivationFolders projectId="p1" activations={[]} />).container.textContent).toBe("");
    m.prep.mockResolvedValue({ ok: false, message: "A folder was renamed.", created: ["01 Screen/Brief"], kept: ["01 Screen/Old"], flagged: [{ name: "01 Screen", reason: "Renamed outside the OS." }] });
    render(<Fm1ActivationFolders projectId="p1" activations={[{ id: "a1", title: "Welcome screen" }, { id: "a2", title: "Power cabinet" }]} />);
    fireEvent.click(screen.getAllByRole("button", { name: "Prepare folders" })[0]!);
    await waitFor(() => expect(m.prep).toHaveBeenCalledWith("p1", "a1"));
    expect((await screen.findByTestId("fm1-activation-a1")).textContent).toMatch(/Made: 01 Screen\/Brief.*Kept.*Renamed outside the OS/s);
    expect(m.prep).toHaveBeenCalledTimes(1);
  });
});

describe("delivery text", () => {
  it("says what is true: counts, none set up, could not load; off shows nothing new", () => {
    expect(deliveryText({ kind: "ok", deliverables: 4, accepted: 3, open: 1 })).toBe("3 of 4 deliverables accepted, 1 still open.");
    expect(deliveryText({ kind: "ok", deliverables: 1, accepted: 1, open: 0 })).toBe("1 of 1 deliverable accepted.");
    expect(deliveryText({ kind: "ok", deliverables: 0, accepted: 0, open: 0 })).toBe("No deliverables are set up for this project.");
    expect(deliveryText({ kind: "failed" })).toMatch(/could not load/); expect(deliveryText({ kind: "off" })).toBeUndefined();
  });
});
