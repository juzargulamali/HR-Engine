// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";

vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh: vi.fn(), push: vi.fn() }), usePathname: () => "/projects/p1/delivery", useSearchParams: () => new URLSearchParams() }));
const confirmScopeLinks = vi.fn();
vi.mock("@/lib/actions/projectsScopeLinks", () => ({ confirmScopeLinks: (...a: unknown[]) => confirmScopeLinks(...a) }));
import { HandoverLinks } from "./handover-links";
import { EMPTY_EXTRAS, type OsExtras, type OsScopeTech } from "@/lib/projects/delivery-plan/os";
import type { DeliveryPlan } from "@/lib/projects/delivery-plan/model";

HTMLDialogElement.prototype.showModal = function showModal(this: HTMLDialogElement) { this.setAttribute("open", ""); };
HTMLDialogElement.prototype.close = function close(this: HTMLDialogElement) { this.removeAttribute("open"); };
afterEach(() => { cleanup(); confirmScopeLinks.mockReset(); });

const LONG = "Fictional immersive interactive projection mapping experience with synchronised multichannel audio";
const tech = (name: string, state: OsScopeTech["state"], over: Partial<OsScopeTech> = {}): OsScopeTech => ({ name, key: `tech:${name.toLowerCase()}`, qty: null, item_id: null, item_key: null, item_title: null, state, ...over });
const scope: OsScopeTech[] = [
  tech("LED wall", "confirmed", { qty: "2", item_id: "i1", item_key: "D001", item_title: "Welcome wall" }),
  tech("Media player", "matched", { qty: "1", item_id: "i2", item_key: "D002", item_title: "Media player" }),
  tech("Touch overlay", "unmatched", { qty: "3" }),
  tech(LONG, "unmatched"),
];
const extras = (over: Partial<OsExtras> = {}): OsExtras => ({ ...EMPTY_EXTRAS, rev: 7, scope, ...over });
const plan = (over: Partial<DeliveryPlan> = {}): DeliveryPlan => ({
  rev: 7, can_manage: true, my_sections: [], delegations: [], corrections: [], changes: [], scope: { brief: null, technologies: [{ name: "LED wall" }], pending: [] },
  items: [{ id: "i1", key: "D001", zone: "Entrance", title: "Welcome wall", specs: null, owner_id: null, owner_name: null, needed_by: null, image_file_id: null, released_at: null, version: 1, sort_order: 0, lines: [] },
    { id: "i2", key: "D002", zone: "", title: "Media player", specs: null, owner_id: null, owner_name: null, needed_by: null, image_file_id: null, released_at: null, version: 1, sort_order: 1, lines: [] }], ...over,
});
const view = (o: { canManage?: boolean; readOnly?: boolean; extras?: OsExtras; plan?: DeliveryPlan } = {}) =>
  render(<HandoverLinks projectId="p1" plan={o.plan ?? plan()} extras={o.extras ?? extras()} canManage={o.canManage ?? true} readOnly={o.readOnly ?? false} />);

describe("HandoverLinks: the list", () => {
  it("shows every accepted technology with its state, activation and quantity; an unmatched one stays visibly unmatched", () => {
    view();
    const led = screen.getByTestId("handover-tech-tech:led wall");
    expect(led.textContent).toMatch(/LED wall.*x 2.*Confirmed.*Activation: D001 Welcome wall/);
    expect(screen.getByTestId("handover-tech-tech:media player").textContent).toMatch(/Matched by name.*D002 Media player/);
    const un = screen.getByTestId("handover-tech-tech:touch overlay");
    expect(un.textContent).toMatch(/Not linked yet/);
    expect(un.textContent).toMatch(/No activation yet. It stays on this list until it is linked./);
    expect(screen.getByTestId("handover-links-summary").textContent).toBe("4 technologies accepted: 1 confirmed, 1 matched by name, 2 not linked yet.");
  });
  it("a long technology name wraps instead of being cut off", () => {
    view();
    const name = screen.getByText(LONG);
    expect(name.className).toMatch(/break-words/);
  });
  it("an empty handover and a list that could not be read are different messages", () => {
    view({ extras: extras({ scope: [] }), plan: plan({ scope: { brief: null, technologies: [], pending: [] } }) });
    expect(screen.getByTestId("handover-links-empty").textContent).toMatch(/lists no technologies/);
    cleanup();
    view({ extras: extras({ scope: [] }) });
    expect(screen.getByTestId("handover-links-unreadable").textContent).toMatch(/lists 1 technology, but how they are linked could not be loaded.*not “not linked”|Nothing here means “not linked”: it means this could not be read/);
    expect(screen.queryByTestId("handover-links-empty")).toBeNull();
  });
});

describe("HandoverLinks: who can group", () => {
  it("a person who cannot manage, and a finished project, see the list read-only: no checkboxes, no grouping controls", () => {
    view({ canManage: false });
    expect(screen.queryByRole("checkbox")).toBeNull();
    expect(screen.queryByTestId("handover-links-review")).toBeNull();
    expect(screen.getByText(/The Project Manager confirms how they are grouped/)).toBeTruthy();
    cleanup();
    view({ readOnly: true });
    expect(screen.queryByRole("checkbox")).toBeNull();
    expect(screen.getByText(/project is finished/)).toBeTruthy();
    expect(screen.getByTestId("handover-tech-tech:touch overlay")).toBeTruthy();
  });
  it("the manager can select what is not confirmed yet; a confirmed technology cannot be selected again", () => {
    view();
    expect((screen.getByLabelText("Select LED wall to group") as HTMLInputElement).disabled).toBe(true);
    expect((screen.getByLabelText("Select Touch overlay to group") as HTMLInputElement).disabled).toBe(false);
    expect((screen.getByLabelText("Select Media player to group") as HTMLInputElement).disabled).toBe(false);
  });
});

describe("HandoverLinks: grouping", () => {
  const pick = (...names: string[]) => { for (const n of names) fireEvent.click(screen.getByLabelText(`Select ${n} to group`)); };
  it("Review is off until something is selected and an activation is chosen or named", () => {
    view();
    const review = screen.getByTestId("handover-links-review") as HTMLButtonElement;
    expect(review.disabled).toBe(true);
    pick("Touch overlay");
    expect(review.disabled).toBe(true);
    fireEvent.change(screen.getByLabelText("Activation"), { target: { value: "i1" } });
    expect(review.disabled).toBe(false);
  });
  it("previews exactly what will be linked to an existing activation, then confirms once with the revision the person saw", async () => {
    confirmScopeLinks.mockResolvedValue({ error: null, notice: "2 technologies grouped under “Welcome wall”." });
    view();
    pick("Touch overlay", "Media player");
    fireEvent.change(screen.getByLabelText("Activation"), { target: { value: "i1" } });
    fireEvent.click(screen.getByTestId("handover-links-review"));
    const dlg = screen.getByRole("dialog");
    const prev = within(dlg).getByTestId("handover-links-preview").textContent!;
    expect(prev).toMatch(/2 technologies will be linked to the existing activation “D001 Welcome wall”/);
    expect(prev).toMatch(/Media player x 1 \(now matched by name to Media player\)/);
    expect(prev).toMatch(/Touch overlay x 3/);
    expect(prev).toMatch(/No new activation is created/);
    expect(confirmScopeLinks).not.toHaveBeenCalled();
    fireEvent.click(within(dlg).getByRole("button", { name: "Confirm grouping" }));
    await waitFor(() => expect(confirmScopeLinks).toHaveBeenCalledTimes(1));
    const data = confirmScopeLinks.mock.calls[0]![1] as FormData;
    expect(Object.fromEntries(data)).toMatchObject({ projectId: "p1", expectedRev: "7", mode: "existing", itemId: "i1" });
    expect(data.getAll("technology")).toEqual(["Media player", "Touch overlay"]);
    await waitFor(() => expect(screen.getByTestId("handover-links-notice").textContent).toMatch(/2 technologies grouped/));
    expect(screen.queryByRole("dialog")).toBeNull();
  });
  it("a new activation: the preview says one is created and what its quantity will be (the sum, or empty when a technology has no number)", () => {
    view();
    pick("Touch overlay", "Media player");
    fireEvent.click(screen.getByLabelText("New activation named…"));
    fireEvent.change(screen.getByLabelText("Name of the new activation"), { target: { value: "Screen 1" } });
    fireEvent.click(screen.getByTestId("handover-links-review"));
    expect(within(screen.getByRole("dialog")).getByTestId("handover-links-preview").textContent).toMatch(/a new activation named “Screen 1”.*One new activation is created. Its quantity is 4 \(the sum of the quantities above\)/);
    cleanup();
    view();
    pick(LONG);
    fireEvent.click(screen.getByLabelText("New activation named…"));
    fireEvent.change(screen.getByLabelText("Name of the new activation"), { target: { value: "Screen 2" } });
    fireEvent.click(screen.getByTestId("handover-links-review"));
    expect(within(screen.getByRole("dialog")).getByTestId("handover-links-preview").textContent).toMatch(/left empty, because not every technology has a number/);
  });
  it("a double submit sends one request", async () => {
    let finish: (v: unknown) => void = () => {};
    confirmScopeLinks.mockImplementation(() => new Promise((r) => { finish = r; }));
    view();
    pick("Touch overlay");
    fireEvent.change(screen.getByLabelText("Activation"), { target: { value: "i2" } });
    fireEvent.click(screen.getByTestId("handover-links-review"));
    const btn = within(screen.getByRole("dialog")).getByRole("button", { name: "Confirm grouping" });
    fireEvent.click(btn); fireEvent.click(btn);
    await waitFor(() => expect(confirmScopeLinks).toHaveBeenCalledTimes(1));
    await act(async () => { finish({ error: null, notice: "1 technology grouped under “Media player”." }); });
    expect(confirmScopeLinks).toHaveBeenCalledTimes(1);
  });
  it("a refusal (a stale plan, a technology grouped elsewhere) stays in the dialog in words, and nothing is claimed", async () => {
    confirmScopeLinks.mockResolvedValue({ error: "The plan changed since you opened it. Reload and check the grouping again" });
    view();
    pick("Touch overlay");
    fireEvent.change(screen.getByLabelText("Activation"), { target: { value: "i1" } });
    fireEvent.click(screen.getByTestId("handover-links-review"));
    fireEvent.click(within(screen.getByRole("dialog")).getByRole("button", { name: "Confirm grouping" }));
    await waitFor(() => expect(within(screen.getByRole("dialog")).getByRole("alert").textContent).toMatch(/plan changed since you opened it/));
    expect(screen.queryByTestId("handover-links-notice")).toBeNull();
  });
  it("the retry notice from the server is shown as it is", async () => {
    confirmScopeLinks.mockResolvedValue({ error: null, notice: "2 technologies grouped under “Welcome wall”, nothing added twice." });
    view();
    pick("Touch overlay");
    fireEvent.change(screen.getByLabelText("Activation"), { target: { value: "i1" } });
    fireEvent.click(screen.getByTestId("handover-links-review"));
    fireEvent.click(within(screen.getByRole("dialog")).getByRole("button", { name: "Confirm grouping" }));
    await waitFor(() => expect(screen.getByTestId("handover-links-notice").textContent).toMatch(/nothing added twice/));
  });
});

describe("HandoverLinks: compact when the plan already has activations", () => {
  it("is one collapsed line with the counts and an unmatched flag; the toggle is a keyboard-operable disclosure", () => {
    view();
    const d = document.getElementById("hl-details")!;
    expect(d.hidden).toBe(true);
    expect(screen.getByTestId("handover-links-summary").textContent).toMatch(/1 confirmed, 1 matched by name, 2 not linked yet/);
    expect(screen.getByText(/2 technologies need grouping/)).toBeTruthy();
    const t = screen.getByTestId("handover-links-toggle");
    expect(t.tagName).toBe("BUTTON");
    expect(t.getAttribute("aria-expanded")).toBe("false");
    expect(t.getAttribute("aria-controls")).toBe("hl-details");
    fireEvent.click(t);
    expect(d.hidden).toBe(false);
    expect(t.getAttribute("aria-expanded")).toBe("true");
    fireEvent.click(t);
    expect(d.hidden).toBe(true);
  });
  it("keeps a half-made selection when collapsed, and never confirms anything on its own", () => {
    view();
    fireEvent.click(screen.getByTestId("handover-links-toggle"));
    fireEvent.click(screen.getByLabelText("Select Touch overlay to group"));
    fireEvent.click(screen.getByTestId("handover-links-toggle"));
    fireEvent.click(screen.getByTestId("handover-links-toggle"));
    expect((screen.getByLabelText("Select Touch overlay to group") as HTMLInputElement).checked).toBe(true);
    expect(confirmScopeLinks).not.toHaveBeenCalled();
  });
  it("first-time setup (no activations) keeps the full list and form with no toggle", () => {
    view({ plan: plan({ items: [] }) });
    expect(screen.queryByTestId("handover-links-toggle")).toBeNull();
    expect(document.getElementById("hl-details")!.hidden).toBe(false);
    expect(screen.getByTestId("handover-links-review")).toBeTruthy();
  });
  it("a finished project still says the grouping cannot change and offers no controls", () => {
    view({ readOnly: true });
    expect(screen.getByTestId("handover-links-toggle").textContent).toBe("Show handover details");
    fireEvent.click(screen.getByTestId("handover-links-toggle"));
    expect(screen.getByText(/finished, so the grouping can no longer change/)).toBeTruthy();
    expect(screen.queryByTestId("handover-links-review")).toBeNull();
  });
});
