// @vitest-environment jsdom
// QA3 (FM-08, FM-13, FM-146): two bilingual activations whose requirements read the same ("Final export", English) are told apart in the list, the action dialog and Projects My Work, across the page-50 boundary.
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const refresh = vi.hoisted(() => vi.fn());
const a = vi.hoisted(() => ({ assign: vi.fn(), attach: vi.fn(), more: vi.fn(), outcome: vi.fn(), request: vi.fn(), explain: vi.fn() }));
vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh }) }));
vi.mock("@/lib/actions/fileWorkspace", () => ({ checkWorkspaceNow: vi.fn() }));
vi.mock("@/lib/actions/fm2Accountability", () => ({ seedRequirements: vi.fn(), assignItem: a.assign, setItemOutcome: a.outcome, attachItemFile: a.attach, requestException: a.request, decideException: vi.fn(), explainException: a.explain, loadMoreFm2Items: a.more }));
import { Fm2Requirements } from "./requirements-panel";
import { Fm2ExceptionList } from "./exception-list";
import { fm2ActivationName, fm2ItemContext, groupByActivation, normalizeItem } from "@/lib/fm2/model";
import { seedPayload } from "@/lib/fm2/templates";
import { FM2_EXCEPTION_CODES, type Fm2ExceptionCode, type Fm2Item, type Fm2List } from "@/lib/fm2/types";

beforeEach(() => { HTMLDialogElement.prototype.showModal = function () { this.setAttribute("open", ""); }; HTMLDialogElement.prototype.close = function () { this.removeAttribute("open"); }; });
afterEach(() => { cleanup(); vi.clearAllMocks(); });

const DEFS = [["D001", "Entrance", "Welcome wall"], ["D002", "Atrium", "Welcome wall"], ["D003", "Entrance", "Floor display"], ["D004", "Stage", "Main screen"], ["D005", "Stage", "Side screen"], ["D006", "Hall A", "Ticket kiosk"], ["D007", "Hall B", "Ticket kiosk"], ["D008", "", "Power cabinet"]] as const;
const ACT = (n: number) => `00000000-0000-4000-8000-00000000000${n}`;
/** The real template for eight bilingual activations: 3 project items + 8 x 6 = 51, as the database would list them (raw rows). */
function rows(): Fm2Item[] {
  const t = seedPayload("project", DEFS.map((_, n) => ({ itemId: ACT(n + 1), sections: ["content"], languages: ["en", "ar"] as ("en" | "ar")[] })));
  expect(t).toHaveLength(51);
  const items = t.map((x, n) => { const d = DEFS.find((_, k) => ACT(k + 1) === x.activationItemId); return normalizeItem({ id: `i${n}`, scope: "project", scope_id: "p1", category: x.category, label: x.label, language: x.language, activation_item_id: x.activationItemId, activation: d ? { key: d[0], zone: d[1], title: d[2] } : null, external: false, stage: x.stage, status: "pending", owner_id: "u1", owner_name: "Sara", due: "2027-02-10", allowed: ["attach", "assign", "set_due"], revision: 2 }); });
  // the two English Final exports of D004 and D005 sit at rank 50 and rank 51: the same label split by the page boundary
  const isFE = (i: Fm2Item, n: number) => i.label === "Final export" && i.language === "en" && i.activationItemId === ACT(n);
  const t1 = items.find((i) => isFE(i, 4))!, t2 = items.find((i) => isFE(i, 5))!;
  return [...items.filter((i) => i !== t1 && i !== t2), t1, t2];
}
const counts = () => Object.fromEntries(FM2_EXCEPTION_CODES.map((c) => [c, 0])) as Record<Fm2ExceptionCode, number>;
const page = (items: Fm2Item[], o: Partial<Extract<Fm2List, { kind: "ok" }>> = {}): Fm2List => ({ kind: "ok", items, total: items.length, counts: counts(), canManage: false, page: { limit: 50, offset: 0 }, ...o });
const FILES = [{ id: "f1", name: "Final render" }];

describe("activation identity in the requirements list", () => {
  it("names each activation (zone, title, reference); the same title in two zones and an empty zone still read differently", () => {
    const all = rows(); const names = groupByActivation(all).filter((g) => g.activationItemId).map((g) => g.name);
    expect(names).toEqual(["Atrium: Welcome wall (D002)", "Entrance: Floor display (D003)", "Entrance: Welcome wall (D001)", "Hall A: Ticket kiosk (D006)", "Hall B: Ticket kiosk (D007)", "Power cabinet (D008)", "Stage: Main screen (D004)", "Stage: Side screen (D005)"]);
    expect(new Set(names).size).toBe(8);
  });
  it("without the plan's names (older database, or a reader who may not see the plan) a stable short reference is shown, never a bare 'Activation'", () => {
    const x = normalizeItem({ id: "i", scope: "project", scope_id: "p", category: "final_export", label: "Final export", language: "en", activation_item_id: ACT(4), activation: null });
    expect(fm2ActivationName(x)).toBe("Activation ref 000000"); expect(fm2ActivationName(normalizeItem({ id: "j", scope: "project", scope_id: "p", category: "x", label: "General", activation_item_id: null }))).toBeNull();
    expect(fm2ActivationName(normalizeItem({ id: "k", scope: "project", scope_id: "p", category: "x", label: "Y", activation_item_id: "ab12cd34-0000-4000-8000-000000000000" }))).toBe("Activation ref ab12cd");
  });
  it("across the page-50 boundary: every group header carries its activation, and attach/assign on the page-2 row act on THAT item only", async () => {
    const all = rows(); const first = all.slice(0, 50), second = all.slice(50);
    a.more.mockResolvedValue(page(second, { total: 51, hasMore: false, nextOffset: null }));
    a.attach.mockResolvedValue({ error: null }); a.assign.mockResolvedValue({ error: null });
    render(<Fm2Requirements scope="project" scopeId="p1" list={page(first, { total: 51, hasMore: true, nextOffset: 50 })} people={[{ id: "u2", name: "Mina" }]} files={FILES} />);
    fireEvent.click(screen.getByTestId("fm2-show-more")); await screen.findByTestId(`fm2-item-${second[0]!.id}`);
    const headers = screen.getAllByTestId(/^fm2-group-0/).map((e) => e.textContent);
    expect(headers).toHaveLength(8); expect(new Set(headers).size).toBe(8); expect(headers).toContain("Activation: Stage: Side screen (D005)"); expect(headers).not.toContain("Activation");
    const t1 = first[49]!, t2 = second[0]!;                                                  // both "Final export", English
    expect([t1.label, t1.language, t2.label, t2.language]).toEqual(["Final export", "en", "Final export", "en"]);
    // the English "Final export" rows of D004 and D005 sit under different headers
    expect(screen.getByTestId(`fm2-group-${ACT(4)}`).parentElement!.querySelector(`[data-testid="fm2-item-${t1.id}"]`)).toBeTruthy();
    expect(screen.getByTestId(`fm2-group-${ACT(5)}`).parentElement!.querySelector(`[data-testid="fm2-item-${t2.id}"]`)).toBeTruthy();
    // attach on the page-2 row: the dialog says which activation and language, and the action carries only that item
    fireEvent.click(within(screen.getByTestId(`fm2-item-${t2.id}`)).getByRole("button", { name: "Attach file" }));
    expect(screen.getByTestId("fm2-dialog-attach").closest("dialog")!.textContent).toContain("Final export, English, for Stage: Side screen (D005)");
    fireEvent.change(screen.getByLabelText("File"), { target: { value: "f1" } }); fireEvent.click(screen.getByRole("button", { name: "Save" }));
    await waitFor(() => expect(a.attach).toHaveBeenCalledTimes(1));
    expect(a.attach).toHaveBeenCalledWith({ scope: "project", scopeId: "p1", itemId: t2.id, expectedRevision: 2, fileId: "f1" });
    // assign on the page-1 twin: its own activation, its own id
    cleanup(); a.more.mockResolvedValue(page(second, { total: 51 }));
    render(<Fm2Requirements scope="project" scopeId="p1" list={page(first, { total: 51, hasMore: true, nextOffset: 50 })} people={[{ id: "u2", name: "Mina" }]} files={FILES} />);
    fireEvent.click(within(screen.getByTestId(`fm2-item-${t1.id}`)).getByRole("button", { name: "Owner and date" }));
    expect(screen.getByTestId("fm2-dialog-assign").closest("dialog")!.textContent).toContain("Final export, English, for Stage: Main screen (D004)");
    fireEvent.change(screen.getByLabelText("Responsible person"), { target: { value: "u2" } }); fireEvent.click(screen.getByRole("button", { name: "Save" }));
    await waitFor(() => expect(a.assign).toHaveBeenCalledTimes(1));
    expect(a.assign).toHaveBeenCalledWith({ scope: "project", scopeId: "p1", itemId: t1.id, expectedRevision: 2, ownerId: "u2" });
  });
  it("outcome and exception dialogs carry the same context", () => {
    const x = rows().find((i) => i.activationItemId)!; const it = { ...x, allowed: ["attach", "mark_outcome"] as Fm2Item["allowed"] };
    a.explain.mockResolvedValue({ text: "It stays open." });
    render(<Fm2Requirements scope="project" scopeId="p1" list={page([it])} />);
    const ctx = fm2ItemContext(it); expect(ctx).toMatch(/, for .*\(D00\d\)$/);
    fireEvent.click(screen.getByRole("button", { name: "Record outcome" })); expect(screen.getByTestId("fm2-dialog-outcome").closest("dialog")!.textContent).toContain(ctx);
    cleanup(); render(<Fm2Requirements scope="project" scopeId="p1" list={page([it])} />);
    fireEvent.click(screen.getByRole("button", { name: "Ask for exception" })); expect(screen.getByTestId("fm2-dialog-exception").closest("dialog")!.textContent).toContain(ctx);
  });
});

describe("the email / WhatsApp reminder is only for genuine requests to the client", () => {
  it("activation and internal items never appear in it; a client request does", () => {
    const internal = rows().slice(0, 5).map((i) => ({ ...i, status: "awaiting_client" as const }));   // even a status of awaiting client does not make an internal item a client request
    const client = normalizeItem({ id: "c1", scope: "enquiry", scope_id: "e1", category: "brief", label: "Client brief", activation_item_id: null, external: true, status: "awaiting_client" });
    const { unmount } = render(<Fm2Requirements scope="project" scopeId="p1" list={page(internal)} />); expect(screen.queryByTestId("fm2-collect")).toBeNull(); unmount();
    render(<Fm2Requirements scope="enquiry" scopeId="e1" list={page([client, ...internal])} />);
    const box = screen.getByTestId("fm2-collect"); expect(box.textContent).toContain("Client brief"); expect(box.querySelectorAll("li")).toHaveLength(1); expect(box.textContent).toMatch(/does not read email or WhatsApp/);
  });
});

describe("Projects My Work", () => {
  it("shows the activation and language of each item, so identical labels are not confused", () => {
    const all = rows(); const t1 = { ...all[49]!, exceptions: ["no_owner"] as Fm2ExceptionCode[] }, t2 = { ...all[50]!, exceptions: ["no_owner"] as Fm2ExceptionCode[] };
    render(<Fm2ExceptionList list={page([t1, t2])} />);
    expect(screen.getByTestId(`fm2-mywork-activation-${t1.id}`).textContent).toBe("Activation: Stage: Main screen (D004)");
    expect(screen.getByTestId(`fm2-mywork-activation-${t2.id}`).textContent).toBe("Activation: Stage: Side screen (D005)");
    expect(within(screen.getByTestId(`fm2-mywork-${t2.id}`)).getByText("English")).toBeTruthy();
    cleanup();
    const general = { ...all.find((i) => i.activationItemId === null)!, exceptions: ["no_owner"] as Fm2ExceptionCode[] };
    render(<Fm2ExceptionList list={page([general])} />); expect(screen.queryByTestId(`fm2-mywork-activation-${general.id}`)).toBeNull();
  });
});
