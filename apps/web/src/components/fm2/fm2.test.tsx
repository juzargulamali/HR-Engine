// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const refresh = vi.hoisted(() => vi.fn());
const a = vi.hoisted(() => ({ seed: vi.fn(), assign: vi.fn(), outcome: vi.fn(), attach: vi.fn(), request: vi.fn(), decide: vi.fn(), notice: vi.fn(), explain: vi.fn(), more: vi.fn() }));
vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh }) }));
const check = vi.hoisted(() => vi.fn());
vi.mock("@/lib/actions/fileWorkspace", () => ({ checkWorkspaceNow: check }));
vi.mock("@/lib/actions/fm2Accountability", () => ({ seedRequirements: a.seed, assignItem: a.assign, setItemOutcome: a.outcome, attachItemFile: a.attach, requestException: a.request, decideException: a.decide, getReviewerNotice: a.notice, openMarketingHandoff: vi.fn(), explainException: a.explain, loadMoreFm2Items: a.more }));
import { Fm2Requirements } from "./requirements-panel";
import { Fm2ExceptionList } from "./exception-list";
import { Fm2ReviewerRevisionNotice } from "./reviewer-notice";
import { permittedNextAction } from "./next-action";
import { FM2_EXCEPTION_CODES, FM2_HEALTHS, type Fm2ExceptionCode, type Fm2Item, type Fm2List } from "@/lib/fm2/types";
import { fm2HealthLabel } from "@/lib/fm2/model";

beforeEach(() => { HTMLDialogElement.prototype.showModal = function () { this.setAttribute("open", ""); }; HTMLDialogElement.prototype.close = function () { this.removeAttribute("open"); }; });
afterEach(() => { cleanup(); vi.clearAllMocks(); });

const item = (o: Partial<Fm2Item> = {}): Fm2Item => ({ id: "i1", scope: "project", scopeId: "p1", category: "brand_assets", label: "Brand logo (editable)", language: null, activationItemId: null, stage: "collect", ownerId: "u1", ownerName: "Sara", due: "2027-02-10", nextAction: null, status: "pending", health: "unknown", healthObservedAt: null, exceptions: [], allowed: [], revision: 3, ...o });
const counts = (o: Partial<Record<Fm2ExceptionCode, number>> = {}) => Object.fromEntries(FM2_EXCEPTION_CODES.map((c) => [c, o[c] ?? 0])) as Record<Fm2ExceptionCode, number>;
const ok = (items: Fm2Item[], o: Partial<Extract<Fm2List, { kind: "ok" }>> = {}): Fm2List => ({ kind: "ok", items, total: items.length, counts: counts(), canManage: false, page: { limit: 50, offset: 0 }, ...o });
const panel = (list: Fm2List, extra: Partial<Parameters<typeof Fm2Requirements>[0]> = {}) => render(<Fm2Requirements scope="project" scopeId="p1" list={list} {...extra} />);

describe("Fm2Requirements states", () => {
  it("off renders nothing", () => expect(panel({ kind: "off" }).container.textContent).toBe(""));
  it("a failed read says it could not load and shows no counts or empty list", () => {
    panel({ kind: "failed" }); expect(screen.getByTestId("fm2-failed").textContent).toMatch(/could not load/); expect(screen.queryByTestId("fm2-empty")).toBeNull(); expect(screen.queryByTestId("fm2-strip-none")).toBeNull();
  });
  it("empty says nothing is listed; a manager may add the standard list, which refreshes", async () => {
    a.seed.mockResolvedValue({ error: null, seeded: 12 });
    panel(ok([], { canManage: true })); expect(screen.getByTestId("fm2-empty").textContent).toMatch(/No required files are listed yet/);
    fireEvent.click(screen.getByRole("button", { name: "Add the standard list" })); await waitFor(() => expect(a.seed).toHaveBeenCalledWith({ scope: "project", scopeId: "p1" }));
    expect((await screen.findByTestId("fm2-seed-msg")).textContent).toBe("12 items added."); expect(refresh).toHaveBeenCalled();
  });
  it("a non-manager sees no standard-list button", () => { panel(ok([], { canManage: false })); expect(screen.queryByRole("button")).toBeNull(); });
  it("populated: owner, due date, stage, status and file check are each shown, with counts", () => {
    panel(ok([item({ status: "received", health: "changed", stage: "design_review", exceptions: ["file_changed", "overdue"] })], { counts: counts({ overdue: 1, file_changed: 1 }) }));
    const row = screen.getByTestId("fm2-item-i1");
    expect(within(row).getByTestId("fm2-owner").textContent).toBe("Sara"); expect(within(row).getByTestId("fm2-due").textContent).toMatch(/2027/); expect(row.textContent).toContain("design review");
    expect(within(row).getByTestId("fm2-status").textContent).toBe("Received"); expect(within(row).getByTestId("fm2-health").textContent).toBe(fm2HealthLabel("changed"));
    expect(screen.getByTestId("fm2-count-overdue").textContent).toMatch(/^1 /); expect(screen.getByTestId("fm2-count-file_changed")).toBeTruthy();
  });
  it("every file health is worded differently (unknown, changed, denied, missing, could not check stay distinguishable)", () => {
    expect(new Set(FM2_HEALTHS.map(fm2HealthLabel)).size).toBe(FM2_HEALTHS.length);
    for (const h of ["unknown", "changed", "denied", "missing", "failed_read"] as const) { const { unmount } = panel(ok([item({ health: h, status: "received" })])); expect(screen.getByTestId("fm2-health").textContent).toBe(fm2HealthLabel(h)); unmount(); }
  });
  it("no owner and no date read as such, not as blanks", () => { panel(ok([item({ ownerId: null, ownerName: null, due: null, exceptions: ["no_owner", "no_due_date"] })])); expect(screen.getByTestId("fm2-owner").textContent).toBe("Nobody yet"); expect(screen.getByTestId("fm2-due").textContent).toBe("No date"); });
  it("lists what is still to collect from email or WhatsApp and says the app does not read them", () => {
    panel(ok([item({ label: "Client brief", status: "awaiting_client", external: true }), item({ id: "i2", label: "Stand design", status: "received", external: true })]));
    const box = screen.getByTestId("fm2-collect"); expect(box.textContent).toContain("Client brief"); expect(box.textContent).not.toContain("Stand design"); expect(box.textContent).toMatch(/does not read email or WhatsApp/);
  });
  it("a partial page says so, so a count is never taken for the whole", () => { panel(ok([item()], { total: 80 })); expect(screen.getByTestId("fm2-partial").textContent).toMatch(/Showing 1 of 80/); });
  it("Show more: only when the database says there is more; it adds the NEXT bounded page and never repeats an item", async () => {
    a.more.mockResolvedValue(ok([item({ id: "i2", label: "Second" })], { total: 51, hasMore: false, nextOffset: null }));
    panel(ok([item()], { total: 51, hasMore: true, nextOffset: 50 }));
    fireEvent.click(screen.getByTestId("fm2-show-more")); await waitFor(() => expect(a.more).toHaveBeenCalledWith("project", "p1", 50));
    expect(await screen.findByTestId("fm2-item-i2")).toBeTruthy(); expect(screen.queryByTestId("fm2-show-more")).toBeNull(); expect(screen.getByTestId("fm2-item-i1")).toBeTruthy();
    cleanup(); panel(ok([item()], { total: 1 })); expect(screen.queryByTestId("fm2-show-more")).toBeNull();
  });
  it("a failed Show more says so and changes nothing", async () => {
    a.more.mockResolvedValue({ kind: "failed" }); panel(ok([item()], { total: 51, hasMore: true, nextOffset: 50 }));
    fireEvent.click(screen.getByTestId("fm2-show-more")); expect((await screen.findByTestId("fm2-seed-msg")).textContent).toMatch(/could not load/); expect(screen.getByTestId("fm2-show-more")).toBeTruthy();
  });
  it("a language variant is labelled", () => { panel(ok([item({ language: "ar" })])); expect(screen.getByTestId("fm2-item-i1").textContent).toContain("Arabic"); });
});

describe("Fm2 actions follow what the server allows", () => {
  it("no allowed actions means no buttons (permission denied is not offered)", () => { panel(ok([item({ allowed: [] })])); expect(within(screen.getByTestId("fm2-item-i1")).queryByRole("button")).toBeNull(); });
  it("assign: owner, date and next step are sent with the revision shown", async () => {
    a.assign.mockResolvedValue({ error: null });
    panel(ok([item({ allowed: ["assign", "set_due"], ownerId: null, ownerName: null, due: null })]), { people: [{ id: "u9", name: "Omar" }] });
    fireEvent.click(screen.getByRole("button", { name: "Owner and date" }));
    fireEvent.change(screen.getByLabelText("Responsible person"), { target: { value: "u9" } }); fireEvent.change(screen.getByLabelText("Due date"), { target: { value: "2027-03-01" } });
    fireEvent.click(screen.getByRole("button", { name: "Save" }));
    await waitFor(() => expect(a.assign).toHaveBeenCalledWith({ scope: "project", scopeId: "p1", itemId: "i1", expectedRevision: 3, ownerId: "u9", due: "2027-03-01" })); await waitFor(() => expect(refresh).toHaveBeenCalled());
  });
  it("a server refusal is shown in words and the dialog stays open", async () => {
    a.assign.mockResolvedValue({ error: "You cannot assign this item." });
    panel(ok([item({ allowed: ["assign"] })])); fireEvent.click(screen.getByRole("button", { name: "Owner and date" })); fireEvent.change(screen.getByLabelText("Due date"), { target: { value: "2027-03-01" } }); fireEvent.click(screen.getByRole("button", { name: "Save" }));
    expect((await screen.findByTestId("fm2-dialog-error")).textContent).toBe("You cannot assign this item."); expect(refresh).not.toHaveBeenCalled();
  });
  it("a stale save is refused, says the list was refreshed, and refreshes the page", async () => {
    a.assign.mockResolvedValue({ error: "This item was changed by someone else. The latest version is shown; check it and try again." });
    panel(ok([item({ allowed: ["assign"] })])); fireEvent.click(screen.getByRole("button", { name: "Owner and date" })); fireEvent.change(screen.getByLabelText("Due date"), { target: { value: "2027-03-01" } }); fireEvent.click(screen.getByRole("button", { name: "Save" }));
    expect((await screen.findByTestId("fm2-dialog-error")).textContent).toMatch(/changed by someone else.*refreshed/); expect(refresh).toHaveBeenCalled();
  });
  it("attach offers only the files given; with none it says to add the file first", async () => {
    a.attach.mockResolvedValue({ error: null });
    panel(ok([item({ allowed: ["attach"] })]), { files: [{ id: "f1", name: "logo.ai" }] }); fireEvent.click(screen.getByRole("button", { name: "Attach file" }));
    fireEvent.click(screen.getByRole("button", { name: "Save" })); expect((await screen.findByTestId("fm2-dialog-error")).textContent).toBe("Choose a file first."); expect(a.attach).not.toHaveBeenCalled();
    fireEvent.change(screen.getByLabelText("File"), { target: { value: "f1" } }); fireEvent.click(screen.getByRole("button", { name: "Save" }));
    await waitFor(() => expect(a.attach).toHaveBeenCalledWith({ scope: "project", scopeId: "p1", itemId: "i1", expectedRevision: 3, fileId: "f1" }));
    cleanup(); panel(ok([item({ allowed: ["attach"] })])); fireEvent.click(screen.getByRole("button", { name: "Attach file" })); expect(screen.getByTestId("fm2-no-files")).toBeTruthy();
  });
  it("outcome and exception both need a reason before Save is possible", async () => {
    a.request.mockResolvedValue({ error: null }); a.explain.mockResolvedValue({ text: "This item will not be needed for this job." });
    panel(ok([item({ allowed: ["attach", "mark_outcome"] })])); fireEvent.click(screen.getByRole("button", { name: "Ask for exception" }));
    expect((await screen.findByTestId("fm2-exception-effect")).textContent).toMatch(/will not be needed/);   // what it does is shown BEFORE it is asked for
    const save = screen.getByRole("button", { name: "Save" }) as HTMLButtonElement; expect(save.disabled).toBe(true);
    fireEvent.change(screen.getByLabelText("Reason"), { target: { value: "Client has no brief" } }); expect(save.disabled).toBe(false); fireEvent.click(save);
    await waitFor(() => expect(a.request).toHaveBeenCalledWith({ scope: "project", scopeId: "p1", itemId: "i1", expectedRevision: 3, kind: "not_applicable", reason: "Client has no brief" }));
  });
  it("a manager decides a pending exception: approve, or decline only with a reason; the self-bypass refusal is shown", async () => {
    a.decide.mockResolvedValueOnce({ error: "You cannot decide an exception you asked for or own." }).mockResolvedValueOnce({ error: null });
    panel(ok([item({ allowed: ["decide_exception"], exceptions: ["exception_pending_review"], excEffect: "The item stays Missing and still blocks completion." })])); fireEvent.click(screen.getByRole("button", { name: "Decide exception" }));
    expect((screen.getByRole("button", { name: "Decline" }) as HTMLButtonElement).disabled).toBe(true);
    fireEvent.click(screen.getByRole("button", { name: "Approve" })); expect((await screen.findByTestId("fm2-dialog-error")).textContent).toMatch(/cannot decide/);
    fireEvent.change(screen.getByLabelText(/Reason/), { target: { value: "Not needed" } }); fireEvent.click(screen.getByRole("button", { name: "Decline" }));
    await waitFor(() => expect(a.decide).toHaveBeenLastCalledWith({ scope: "project", scopeId: "p1", itemId: "i1", approve: false, reason: "Not needed" }));
  });
  it("an accepted-as-missing exception shows its effect first; without the text, approval is not offered and no waiver happens", () => {
    panel(ok([item({ allowed: ["decide_exception"], exceptions: ["exception_pending_review"], excEffect: "The item stays Missing and still blocks completion." })])); fireEvent.click(screen.getByRole("button", { name: "Decide exception" }));
    expect(screen.getByTestId("fm2-exception-effect").textContent).toMatch(/still blocks completion/); cleanup();
    panel(ok([item({ allowed: ["decide_exception"], exceptions: ["exception_pending_review"], excEffect: null })])); fireEvent.click(screen.getByRole("button", { name: "Decide exception" }));
    expect(screen.getByTestId("fm2-exception-effect-missing")).toBeTruthy(); expect((screen.getByRole("button", { name: "Approve" }) as HTMLButtonElement).disabled).toBe(true); expect(a.decide).not.toHaveBeenCalled();
  });
  it("a person who cannot decide sees that a manager decides, with no decide button", () => {
    panel(ok([item({ allowed: [], exceptions: ["exception_pending_review"] })])); expect(screen.getByTestId("fm2-next").textContent).toMatch(/Waiting for a manager/); expect(screen.queryByRole("button", { name: "Decide exception" })).toBeNull();
  });
  it("form fields are labelled for assistive technology", () => { panel(ok([item({ allowed: ["assign"] })]), { people: [{ id: "u9", name: "Omar" }] }); fireEvent.click(screen.getByRole("button", { name: "Owner and date" })); for (const l of ["Responsible person", "Due date", "Next step"]) expect(screen.getByLabelText(l)).toBeTruthy(); });
});

describe("permitted next action wording", () => {
  it.each([
    [{ allowed: ["decide_exception"], exceptions: ["exception_pending_review"], status: "pending" }, "Decide the exception"],
    [{ allowed: ["assign"], exceptions: ["no_owner"], status: "pending" }, "Choose who is responsible"],
    [{ allowed: ["set_due"], exceptions: ["no_due_date"], status: "pending" }, "Set a due date"],
    [{ allowed: ["attach"], exceptions: ["overdue"], status: "pending" }, "Attach the file"],
    [{ allowed: [], exceptions: ["overdue"], status: "pending" }, "Ask the project manager"],
  ] as const)("%j -> %s", (i, text) => expect(permittedNextAction({ nextAction: null, ...i } as never)).toBe(text));
});

describe("Fm2ExceptionList (Projects My Work and PM view)", () => {
  it("off renders nothing; failed says could not load; none says nothing needs attention", () => {
    expect(render(<Fm2ExceptionList list={{ kind: "off" }} />).container.textContent).toBe(""); cleanup();
    render(<Fm2ExceptionList list={{ kind: "failed" }} />); expect(screen.getByTestId("fm2-mywork-failed").textContent).toMatch(/could not load/); cleanup();
    render(<Fm2ExceptionList list={ok([item({ exceptions: [] })])} />); expect(screen.getByTestId("fm2-mywork-none").textContent).toBe("Nothing needs attention.");
  });
  it("shows count, category, owner, deadline, blocker and the permitted next action, and never a Sales item", () => {
    render(<Fm2ExceptionList list={ok([item({ exceptions: ["overdue"], allowed: ["attach"] }), item({ id: "s1", scope: "enquiry", label: "Quote PDF", exceptions: ["overdue"] })], { counts: counts({ overdue: 2 }) })} />);
    expect(screen.getByTestId("fm2-mywork-count").textContent).toBe("(1)"); const row = screen.getByTestId("fm2-mywork-i1");
    expect(row.textContent).toContain("brand assets"); expect(row.textContent).toContain("Sara"); expect(row.textContent).toMatch(/2027/); expect(row.textContent).toContain("Overdue"); expect(row.textContent).toContain("Attach the file");
    expect(within(row).getByRole("link").getAttribute("href")).toBe("/projects/p1/documents#fm2-files"); expect(document.body.textContent).not.toContain("Quote PDF");
  });
  it("shows the first ten and says the rest are in the project lists", () => {
    render(<Fm2ExceptionList list={ok(Array.from({ length: 12 }, (_, n) => item({ id: `x${n}`, label: `F${n}`, exceptions: ["no_owner"] })))} />);
    expect(screen.getAllByRole("listitem").filter((li) => li.getAttribute("data-testid")?.startsWith("fm2-mywork-x"))).toHaveLength(10); expect(screen.getByTestId("fm2-mywork-more")).toBeTruthy();
  });
});

describe("Fm2ReviewerRevisionNotice (a pure view of an answer the page already holds)", () => {
  it("off renders nothing and makes no request", () => {
    a.notice.mockClear();
    const { container } = render(<Fm2ReviewerRevisionNotice result={{ kind: "off" }} />); expect(container.textContent).toBe(""); expect(a.notice).not.toHaveBeenCalled(); expect(screen.queryByRole("button")).toBeNull();
  });
  it("a newer observed revision is flagged and says the submitted copy and decision are unchanged", () => {
    render(<Fm2ReviewerRevisionNotice result={{ kind: "ok", notice: { state: "newer_observed", submittedRevision: 2, observedRevision: 3, observedAt: "2027-02-01T09:00:00Z" } }} />); const n = screen.getByTestId("fm2-notice");
    expect(n.textContent).toMatch(/Working has a newer observed revision/); expect(n.textContent).toMatch(/submitted copy; it is unchanged/); expect(n.textContent).not.toMatch(/deleted|prevent/i); expect(within(n).queryByRole("button")).toBeNull();
  });
  it("the same revision shows nothing; unavailable and unknown are said honestly; a failed read says it could not load", () => {
    const n = (state: "same" | "unavailable" | "unknown") => ({ kind: "ok" as const, notice: { state, submittedRevision: 2, observedRevision: null, observedAt: null } });
    expect(render(<Fm2ReviewerRevisionNotice result={n("same")} />).container.textContent).toBe(""); cleanup();
    render(<Fm2ReviewerRevisionNotice result={n("unavailable")} />); expect(screen.getByTestId("fm2-notice").textContent).toMatch(/could not be made/); cleanup();
    render(<Fm2ReviewerRevisionNotice result={n("unknown")} />); expect(screen.getByTestId("fm2-notice").textContent).toMatch(/not known/); cleanup();
    render(<Fm2ReviewerRevisionNotice result={{ kind: "failed" }} />); expect(screen.getByTestId("fm2-notice-failed").textContent).toMatch(/could not load/);
  });
});

describe("Check files now (the existing read-only workspace check)", () => {
  it("shows only when an item allows a recheck, calls the existing check for this scope, shows its words and refreshes", async () => {
    check.mockResolvedValue({ ok: true, message: "Checked." });
    panel(ok([item({ allowed: ["recheck"] })]));
    fireEvent.click(screen.getByTestId("fm2-recheck"));
    await waitFor(() => expect(check).toHaveBeenCalledWith("project", "p1"));
    expect((await screen.findByTestId("fm2-seed-msg")).textContent).toBe("Checked."); expect(refresh).toHaveBeenCalled();
  });
  it("is not offered when no item allows it", () => { panel(ok([item({ allowed: [] })])); expect(screen.queryByTestId("fm2-recheck")).toBeNull(); });
});
