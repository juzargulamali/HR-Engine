// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const refresh = vi.hoisted(() => vi.fn());
const a = vi.hoisted(() => ({ open: vi.fn(), retryJob: vi.fn(), retryProject: vi.fn(), plan: vi.fn(), run: vi.fn(), retryMove: vi.fn(), reconcile: vi.fn() }));
vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh }) }));
vi.mock("@/lib/actions/fm1Container", () => ({ openJobFolder: a.open, retryJobContainer: a.retryJob, retryProjectFolder: a.retryProject, planMove: a.plan, confirmAndRunMove: a.run, retryMove: a.retryMove, reconcileContainer: a.reconcile, getJobFolderView: vi.fn() }));
import { Fm1JobFolder } from "./job-folder";
import { Fm1Readiness } from "./readiness";
import { guidanceText } from "./guidance";
import { GUIDANCE, type JobFolderView } from "@/lib/m365/fm1/types";

// jsdom has no native <dialog> modal support
beforeEach(() => { HTMLDialogElement.prototype.showModal = function () { this.setAttribute("open", ""); }; HTMLDialogElement.prototype.close = function () { this.removeAttribute("open"); }; });
afterEach(() => { cleanup(); vi.clearAllMocks(); });

type C = Extract<JobFolderView, { mode: "container" }>;
const view = (o: Partial<C> = {}): C => ({ mode: "container", state: "ready", location: "enquiries", path: "Enquiries/2027/ENQ-1 Demo", canOpenDirect: true, winConfirmed: false, risks: [], canPrepare: false, canPlan: false, canConfirm: false, containerId: "c1", ...o });
const win = view({ winConfirmed: true, canPlan: true, destination: { label: "Move to Projects in Progress", kind: "to_in_progress" }, risks: [{ code: "docs", text: "2 required documents are still open." }] });

describe("Fm1JobFolder states", () => {
  it("off and legacy render nothing", () => {
    expect(render(<Fm1JobFolder kind="enquiry" scopeId="o" view={{ mode: "off" }} />).container.textContent).toBe("");
    cleanup(); expect(render(<Fm1JobFolder kind="enquiry" scopeId="o" view={{ mode: "legacy" }} />).container.textContent).toBe("");
  });
  it("a failed read says it could not load, never an empty box", () => {
    render(<Fm1JobFolder kind="enquiry" scopeId="o" view={{ mode: "failed" }} />);
    expect(screen.getByTestId("fm1-failed").textContent).toMatch(/could not load/);
    expect(screen.queryByRole("button")).toBeNull();
  });
  it("pending shows the honest saved-but-not-ready sentence and offers Try again only when due", async () => {
    a.retryJob.mockResolvedValue({ ok: true, message: "The folder is ready." });
    render(<Fm1JobFolder kind="enquiry" scopeId="o" view={view({ state: "pending", path: "", retry: { due: true, at: null } })} />);
    expect(screen.getByTestId("fm1-state").textContent).toContain(GUIDANCE.pending);
    fireEvent.click(screen.getByRole("button", { name: "Try again" }));
    await waitFor(() => expect(a.retryJob).toHaveBeenCalledWith("o"));
    expect((await screen.findByTestId("fm1-msg")).textContent).toBe("The folder is ready.");
    expect(refresh).toHaveBeenCalled();
  });
  it("pending with a retry later offers no button and says when", () => {
    render(<Fm1JobFolder kind="enquiry" scopeId="o" view={view({ state: "pending", path: "", retry: { due: false, at: "2027-01-01T10:05:00Z" } })} />);
    expect(screen.queryByRole("button")).toBeNull(); expect(screen.getByTestId("fm1-retry-at").textContent).toMatch(/Your record is saved/);
  });
  it("a project's pending folder retries through the project action", async () => {
    a.retryProject.mockResolvedValue({ ok: true, message: "Joined." });
    render(<Fm1JobFolder kind="project" scopeId="p" view={view({ state: "pending", location: "in_progress", retry: { due: true, at: null } })} />);
    fireEvent.click(screen.getByRole("button", { name: "Try again" })); await waitFor(() => expect(a.retryProject).toHaveBeenCalledWith("p"));
  });
  it("ready shows the confirmed path and Open folder resolves on demand without showing an address", async () => {
    const tab = { location: { href: "" }, close: vi.fn(), opener: {} }; vi.spyOn(window, "open").mockReturnValue(tab as unknown as Window);
    a.open.mockResolvedValue({ ok: true, message: "", webUrl: "https://tenant.example/job" });
    render(<Fm1JobFolder kind="enquiry" scopeId="o" view={view()} />);
    expect(screen.getByTestId("fm1-path").textContent).toBe("Enquiries/2027/ENQ-1 Demo");
    fireEvent.click(screen.getByRole("button", { name: "Open folder" })); await waitFor(() => expect(a.open).toHaveBeenCalledWith("enquiry", "o"));
    await waitFor(() => expect(tab.location.href).toBe("https://tenant.example/job")); expect(document.body.textContent).not.toContain("https://tenant");
  });
  it("without the owner's boundary confirmation there is no Open folder; only the in-app view is explained", () => {
    render(<Fm1JobFolder kind="enquiry" scopeId="o" view={view({ canOpenDirect: false, directBlockedReason: GUIDANCE.boundary })} />);
    expect(screen.queryByRole("button", { name: "Open folder" })).toBeNull(); expect(screen.getByTestId("fm1-no-direct").textContent).toContain("Use the files listed in this record");
  });
  it("a refused open shows that cause's own sentence and closes the empty tab", async () => {
    const tab = { location: { href: "" }, close: vi.fn(), opener: {} }; vi.spyOn(window, "open").mockReturnValue(tab as unknown as Window);
    a.open.mockResolvedValue({ ok: false, message: "", code: "forbidden" });
    render(<Fm1JobFolder kind="project" scopeId="p" view={view()} />);
    fireEvent.click(screen.getByRole("button", { name: "Open folder" }));
    expect((await screen.findByTestId("fm1-msg")).textContent).toBe(GUIDANCE.forbidden); expect(tab.close).toHaveBeenCalled();
  });
  it("a confirmed win names the destination and the outstanding risks and starts nothing by itself", () => {
    render(<Fm1JobFolder kind="enquiry" scopeId="o" view={win} />);
    const box = screen.getByTestId("fm1-win"); expect(box.textContent).toMatch(/Nothing moves unattended/); expect(box.textContent).toContain("Move to Projects in Progress"); expect(box.textContent).toContain("2 required documents are still open.");
    expect(a.plan).not.toHaveBeenCalled();
  });
  it("a person without the right to plan sees no move button", () => {
    render(<Fm1JobFolder kind="enquiry" scopeId="o" view={{ ...win, canPlan: false }} />);
    expect(screen.queryByRole("button", { name: /Move to/ })).toBeNull();
  });
  it("while moving or under review the move button and Open folder are gone", () => {
    render(<Fm1JobFolder kind="project" scopeId="p" view={view({ state: "moving", canPlan: true, destination: { label: "Move to Completed Projects", kind: "to_completed" }, guidance: GUIDANCE.moving })} />);
    expect(screen.queryByRole("button", { name: /Move to|Open folder/ })).toBeNull(); expect(screen.getByTestId("fm1-guidance").textContent).toBe(GUIDANCE.moving);
  });
});

describe("distinct guidance per cause", () => {
  const causes = ["missing", "forbidden", "unreadable", "renamed", "displaced", "ambiguous"] as const;
  it.each(causes)("%s shows its own sentence in the folder panel", (c) => {
    render(<Fm1JobFolder kind="enquiry" scopeId="o" view={view({ state: "needs_review", guidance: GUIDANCE[c], canConfirm: false })} />);
    expect(screen.getByTestId("fm1-guidance").textContent).toBe(GUIDANCE[c]);
  });
  it("the six sentences are all different and a code alone never reads as a generic problem", () => {
    expect(new Set(causes.map((c) => GUIDANCE[c])).size).toBe(6);
    for (const c of causes) expect(guidanceText({ message: "", code: c })).toBe(GUIDANCE[c]);
    expect(guidanceText({ message: "Specific server words.", code: "missing" })).toBe("Specific server words.");
  });
  it("a manager can review a renamed folder; others are told who decides", async () => {
    a.reconcile.mockResolvedValue({ ok: true, message: "The folder is accepted where it is." });
    const { rerender } = render(<Fm1JobFolder kind="enquiry" scopeId="o" view={view({ state: "needs_review", guidance: GUIDANCE.renamed, canConfirm: true })} />);
    fireEvent.click(screen.getByRole("button", { name: "Review this folder" }));
    const accept = screen.getByRole("button", { name: "Accept this folder" }); expect((accept as HTMLButtonElement).disabled).toBe(true);
    for (const b of screen.getAllByRole("checkbox")) fireEvent.click(b);
    fireEvent.click(accept); await waitFor(() => expect(a.reconcile).toHaveBeenCalledWith("c1", { activeEditing: true, linkedMedia: true, accessBoundary: true, documents: true }));
    rerender(<Fm1JobFolder kind="enquiry" scopeId="o" view={view({ state: "needs_review", guidance: GUIDANCE.renamed, canConfirm: false })} />);
    expect(screen.queryByRole("button", { name: "Review this folder" })).toBeNull(); expect(screen.getByTestId("fm1-review-manager")).toBeTruthy();
  });
});

describe("transition status and retry", () => {
  const tv = (state: string, o: { confirmed?: boolean; attempts?: number; guidance?: string } = {}) => view({ state: "moving", openTransition: { id: "t1", kind: "to_completed" as const, state, attempts: o.attempts ?? 2, guidance: o.guidance ?? "The move is being checked.", confirmed: o.confirmed ?? true } });
  it("shows state, tries and guidance, and a guarded retry that re-checks first", async () => {
    a.retryMove.mockResolvedValue({ ok: true, message: "The folder was already there; the move is recorded.", state: "moved" });
    render(<Fm1JobFolder kind="project" scopeId="p" view={tv("moving")} />);
    expect(screen.getByTestId("fm1-transition-state").textContent).toBe("Moving"); expect(screen.getByTestId("fm1-transition").textContent).toContain("2 tries");
    fireEvent.click(screen.getByRole("button", { name: "Check and retry" })); await waitFor(() => expect(a.retryMove).toHaveBeenCalledWith("t1"));
    await screen.findByText(/already there/); expect(refresh).toHaveBeenCalled();
  });
  it("QA3: a retry refused because the documentation check changed offers the same dialog again, re-reads the plan and starts with nothing ticked", async () => {
    a.retryMove.mockResolvedValue({ ok: false, message: "The documentation check changed after you confirmed this move. Nothing was moved. Review the checks and confirm again.", code: "reconfirm", state: "refused" });
    a.plan.mockResolvedValue({ ok: true, message: "", plan: { transitionId: "t1", kind: "to_completed", fromPath: "Projects in Progress/P-1", toPath: "Completed/P-1", risks: [], requires: ["accessBoundary", "documents"], state: "confirmed" } });
    render(<Fm1JobFolder kind="project" scopeId="p" view={tv("confirmed")} />);
    expect(screen.queryByTestId("fm1-reconfirm")).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Check and retry" })); await screen.findByText(/documentation check changed/);
    fireEvent.click(await screen.findByTestId("fm1-reconfirm"));
    await waitFor(() => expect(a.plan).toHaveBeenCalledWith("c1", "to_completed"));
    const boxes = await screen.findAllByRole("checkbox"); expect(boxes.every((b) => !(b as HTMLInputElement).checked)).toBe(true);
    expect(screen.getByRole("button", { name: "Confirm and move" }).hasAttribute("disabled")).toBe(true);
  });
  it("an unconfirmed plan says it starts only when a person confirms and has no retry", () => {
    render(<Fm1JobFolder kind="project" scopeId="p" view={tv("planned", { confirmed: false, attempts: 0 })} />);
    expect(screen.getByTestId("fm1-transition").textContent).toMatch(/only when a person confirms/); expect(screen.queryByRole("button", { name: "Check and retry" })).toBeNull();
  });
});

describe("move dialog", () => {
  const plan = { transitionId: "t9", kind: "to_in_progress" as const, fromPath: "Enquiries/2027/ENQ-1", toPath: "Projects in Progress/ENQ-1", risks: [{ code: "docs", text: "2 required documents are still open." }], requires: ["activeEditing", "linkedMedia"] as ("activeEditing" | "linkedMedia")[], state: "planned" };
  it("loading offers no actions; then shows from, to, risks and only the required checks", async () => {
    let done!: (v: unknown) => void; a.plan.mockReturnValue(new Promise((r) => { done = r; }));
    render(<Fm1JobFolder kind="enquiry" scopeId="o" view={win} />); fireEvent.click(screen.getByRole("button", { name: "Move to Projects in Progress" }));
    expect(screen.getByTestId("fm1-move-loading")).toBeTruthy(); expect(screen.queryByRole("button", { name: "Confirm and move" })).toBeNull();
    done({ ok: true, message: "", plan });
    expect((await screen.findByTestId("fm1-to")).textContent).toBe("Projects in Progress/ENQ-1"); expect(screen.getByTestId("fm1-from").textContent).toBe("Enquiries/2027/ENQ-1");
    expect(screen.getByTestId("fm1-risks").textContent).toContain("2 required documents"); expect(screen.getAllByRole("checkbox")).toHaveLength(2);
    expect(document.body.textContent).toMatch(/does not copy, back up or archive/); expect(document.body.textContent).not.toMatch(/archived|backed up and/i);
  });
  it("Confirm stays off until every required check is ticked, then runs once with the confirmation", async () => {
    a.plan.mockResolvedValue({ ok: true, message: "", plan }); a.run.mockResolvedValue({ ok: true, message: "Moved and checked.", state: "moved" });
    render(<Fm1JobFolder kind="enquiry" scopeId="o" view={win} />); fireEvent.click(screen.getByRole("button", { name: "Move to Projects in Progress" }));
    const go = (await screen.findByRole("button", { name: "Confirm and move" })) as HTMLButtonElement; expect(go.disabled).toBe(true);
    const boxes = screen.getAllByRole("checkbox"); fireEvent.click(boxes[0]!); expect(go.disabled).toBe(true); fireEvent.click(boxes[1]!); expect(go.disabled).toBe(false);
    fireEvent.click(go); await waitFor(() => expect(a.run).toHaveBeenCalledWith("t9", { activeEditing: true, linkedMedia: true, accessBoundary: false, documents: false }));
    expect((await screen.findByTestId("fm1-move-msg")).textContent).toBe("Moved and checked."); expect(screen.queryByRole("button", { name: "Confirm and move" })).toBeNull();
  });
  it("a refused move shows the cause and keeps the dialog open; a refused plan shows why and offers no confirm", async () => {
    a.plan.mockResolvedValueOnce({ ok: false, message: "", code: "pending_work" });
    render(<Fm1JobFolder kind="enquiry" scopeId="o" view={win} />); fireEvent.click(screen.getByRole("button", { name: "Move to Projects in Progress" }));
    expect((await screen.findByTestId("fm1-move-msg")).textContent).toMatch(/uploads or copies/); expect(screen.queryByRole("button", { name: "Confirm and move" })).toBeNull();
  });
  it("a plan that throws says it could not load", async () => {
    a.plan.mockRejectedValue(new Error("x"));
    render(<Fm1JobFolder kind="enquiry" scopeId="o" view={win} />); fireEvent.click(screen.getByRole("button", { name: "Move to Projects in Progress" }));
    expect((await screen.findByTestId("fm1-move-msg")).textContent).toMatch(/could not load/);
  });
});

describe("Fm1Readiness", () => {
  const docs = (open: number, total = open) => ({ kind: "ok" as const, items: Array.from({ length: open }, (_, n) => ({ id: `i${n}`, status: "pending" })) as never, total, counts: {} as never, canManage: false, page: { limit: 50, offset: 0 } });
  it("shows delivery, documentation and readiness to move as three separate facts", () => {
    render(<Fm1Readiness documents={docs(2)} move={view({ location: "in_progress", canPlan: true, destination: { label: "Move to Completed Projects", kind: "to_completed" } })} />);
    expect(screen.getByTestId("fm1-ready-delivery")).toBeTruthy(); expect(screen.getByTestId("fm1-ready-docs").textContent).toBe("2 required documents are still open."); expect(screen.getByTestId("fm1-ready-move").textContent).toMatch(/Ready to start/);
    expect(document.body.textContent).toMatch(/not a backup and not an archive/);
  });
  it("a failed documents read is never shown as complete or zero", () => {
    render(<Fm1Readiness documents={{ kind: "failed" }} move={view()} />);
    expect(screen.getByTestId("fm1-ready-docs").textContent).toMatch(/could not load/); expect(document.body.textContent).toMatch(/unknown, not as complete/);
  });
  it("outstanding risks mean not ready; nothing for a legacy or off folder", () => {
    render(<Fm1Readiness documents={docs(0)} move={view({ risks: [{ code: "x", text: "Uploads are pending." }] })} />);
    expect(screen.getByTestId("fm1-ready-move").textContent).toMatch(/Not ready to move: Uploads are pending/); expect(screen.getByTestId("fm1-ready-docs").textContent).toMatch(/All required documents/);
    cleanup(); expect(render(<Fm1Readiness documents={docs(0)} move={{ mode: "legacy" }} />).container.textContent).toBe("");
  });
});

describe("QA2: Prepare job folder, the uncertain state and the documentation decision", () => {
  it("a record listed later with no workspace shows ONE reachable Prepare job folder action; pressing it calls the container route and refreshes", async () => {
    a.retryJob.mockResolvedValue({ ok: true, message: "The job folder is ready." });
    render(<Fm1JobFolder kind="enquiry" scopeId="o1" view={{ mode: "unprepared", canPrepare: true }} />);
    fireEvent.click(screen.getByTestId("fm1-prepare-btn")); await waitFor(() => expect(a.retryJob).toHaveBeenCalledWith("o1"));
    expect((await screen.findByTestId("fm1-msg")).textContent).toMatch(/ready/); expect(refresh).toHaveBeenCalled(); cleanup();
    a.retryProject.mockResolvedValue({ ok: true, message: "Joined." });
    render(<Fm1JobFolder kind="project" scopeId="p1" view={{ mode: "unprepared", canPrepare: true }} />);
    fireEvent.click(screen.getByTestId("fm1-prepare-btn")); await waitFor(() => expect(a.retryProject).toHaveBeenCalledWith("p1"));
  });
  it("a person who cannot prepare sees a plain sentence and no button", () => {
    render(<Fm1JobFolder kind="project" scopeId="p1" view={{ mode: "unprepared", canPrepare: false }} />);
    expect(screen.getByTestId("fm1-unprepared")).toBeTruthy(); expect(screen.queryByRole("button")).toBeNull();
  });
  it("an uncertain or failed state says it could not be confirmed and that nothing was created", () => {
    render(<Fm1JobFolder kind="enquiry" scopeId="o" view={{ mode: "failed" }} />);
    expect(screen.getByTestId("fm1-failed").textContent).toMatch(/could not be confirmed, so nothing was created or changed/); expect(screen.queryByRole("button")).toBeNull();
  });
  it("a ready job folder whose own folder is not bound yet offers Prepare job folder", () => {
    render(<Fm1JobFolder kind="project" scopeId="p" view={view({ canPrepare: true })} />); expect(screen.getByTestId("fm1-prepare-btn")).toBeTruthy();
  });
  it("the move dialog says only that the owner must confirm the approved audience", async () => {
    a.plan.mockResolvedValue({ ok: true, plan: { transitionId: "t1", fromPath: "A", toPath: "B", risks: [], requires: ["accessBoundary"] } });
    render(<Fm1JobFolder kind="enquiry" scopeId="o" view={win} />); fireEvent.click(screen.getByRole("button", { name: "Move to Projects in Progress" }));
    expect((await screen.findByTestId("fm1-owner-step")).textContent).toMatch(/owner must confirm the approved audience/);
  });
  const docs = { kind: "ok" as const, items: [] as never, total: 0, counts: {} as never, canManage: false, page: { limit: 50, offset: 0 } };
  const g = (o: Record<string, unknown>) => ({ kind: "ok" as const, gate: { state: "unchecked", unresolved: 0, reason: "unverified_files", required: 3, open: 0, missing: 0, changed: 0, unchecked: 0, denied: 0, failedRead: 0, exceptionsPending: 0, optionalOpen: 0, ...o } as never });
  it("readiness uses the database decision: blocked, unchecked and clear read differently, and a file that was not looked at is never called missing", () => {
    const m = view({ location: "in_progress" });
    render(<Fm1Readiness documents={docs} move={m} gate={g({ state: "blocked", missing: 2, open: 2 })} />);
    expect(screen.getByTestId("fm1-ready-docs").textContent).toMatch(/^Blocked: 2 required documents are genuinely missing/); cleanup();
    render(<Fm1Readiness documents={docs} move={m} gate={g({ unchecked: 1, denied: 1, failedRead: 1 })} />);
    const t = screen.getByTestId("fm1-ready-docs").textContent ?? ""; expect(t).toMatch(/^Not yet checked: /); expect(t).toMatch(/1 not checked in Microsoft yet; 1 could not be opened \(access denied\); 1 could not be read just now/); expect(t).not.toMatch(/genuinely missing/); cleanup();
    render(<Fm1Readiness documents={docs} move={m} gate={g({ state: "ok", reason: null })} />); expect(screen.getByTestId("fm1-ready-docs").textContent).toMatch(/^Clear: /); cleanup();
    render(<Fm1Readiness documents={docs} move={m} gate={{ kind: "failed" }} />); expect(screen.getByTestId("fm1-ready-docs").textContent).toMatch(/could not load/);
  });
});
