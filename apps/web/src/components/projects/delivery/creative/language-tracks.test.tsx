// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";

vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh: vi.fn(), push: vi.fn() }), usePathname: () => "/", useSearchParams: () => new URLSearchParams() }));
vi.mock("@/lib/actions/projectsLanguages", () => ({ addCreativeSequence: vi.fn(), requestLanguageRevision: vi.fn(), setItemLanguage: vi.fn(), setLineLanguage: vi.fn(), verifyLine: vi.fn() }));
import { LanguageTracks } from "./language-tracks";
import type { DpItem, DpLine } from "@/lib/projects/delivery-plan/model";
import type { OsExtras } from "@/lib/projects/delivery-plan/os";
import type { OutputVersion, RegisterRow } from "@/lib/projects/phase2/model";

HTMLDialogElement.prototype.showModal = function showModal(this: HTMLDialogElement) { this.setAttribute("open", ""); };
HTMLDialogElement.prototype.close = function close(this: HTMLDialogElement) { this.removeAttribute("open"); };
afterEach(cleanup);

const ver = (o: Partial<OutputVersion>): OutputVersion => ({ id: "v", version_no: 1, status: "approved", item_count: 1, mutable_link: false, note: null, submitted_by: "u", submitted_by_name: "Fictional Sam", attached_at: "2027-02-01T08:00:00Z", decided_at: "2027-02-02T08:00:00Z", decided_by_name: "Fictional Lee", decision_note: "Looks right", approved_at: "2027-02-02T08:00:00Z", approved_by_name: "Fictional Lee", file: null, snapshot: null, feedback: [], ...o });
const row = (taskId: string, versions: OutputVersion[]): RegisterRow => ({ task_id: taskId, task_title: "t", task_status: "done", task_due: null, blocked: false, requires_review: true, team_id: null, assignee_id: "u", assignee_name: "A", output_label: "File", output_qty: 1, output_required: true, activation: null, milestone: null, state: "approved", versions_count: versions.length, current: versions[versions.length - 1] ?? null, versions });
const line = (id: string, description: string, status = "done"): DpLine => ({ id, key: id, section: "content", description, qty: null, inv_item_id: null, assignee_id: null, assignee_name: null, needed_by: null, notes: null, released_at: "2027-01-01", version: 1, task: { id: `t-${id}`, title: description, status, due_date: null, blocked: false, assignee_name: "A" }, equipment: null });
const item = (lines: DpLine[]): DpItem => ({ id: "it", key: "A-1", zone: "", title: "Welcome wall", specs: null, owner_id: null, owner_name: null, needed_by: null, image_file_id: null, released_at: "2027-01-01", version: 1, sort_order: 1, lines });
const ext = (o: Partial<OsExtras>): OsExtras => ({ rev: 1, scope: [], item_langs: [], line_ext: [], inputs: [], file_links: [], ...o });
const tag = (line_id: string, language: "en" | "ar") => ({ line_id, language, verified_at: null, verified_by_name: null, verified_note: null });
const render1 = (props: Partial<Parameters<typeof LanguageTracks>[0]> & { item: DpItem }) => render(<LanguageTracks projectId="p1" extras={null} register={[]} members={[]} readOnly={false} perm={{ can_manage: true, my_sections: [] }} {...props} />);

describe("LanguageTracks", () => {
  const lines = [line("en1", "Final file (English)"), line("ar1", "Final file (Arabic)")];
  const register = [row("t-en1", [ver({ id: "ven" })]), row("t-ar1", [ver({ id: "var" })])];
  it("shows five separate facts per requirement; approved is not verified and unknown is not no", () => {
    render1({ item: item(lines), extras: ext({ line_ext: [tag("en1", "en"), tag("ar1", "ar")] }), register });
    const en = within(screen.getByTestId("req-en1"));
    expect(en.getByTestId("fact-approved").dataset.state).toBe("yes");
    expect(en.getByTestId("fact-verified").dataset.state).toBe("none");
    expect(en.getByTestId("fact-submitted").dataset.state).toBe("none");
    expect(en.getByTestId("fact-approved").textContent).toMatch(/Approved: Yes/);
    cleanup();
    render1({ item: item(lines), extras: ext({ line_ext: [tag("en1", "en"), tag("ar1", "ar")] }), register: null });
    const unk = within(screen.getByTestId("req-en1"));
    expect(unk.getByTestId("fact-approved").dataset.state).toBe("unknown");
    expect(unk.getByTestId("fact-approved").textContent).toMatch(/Unknown/);
    expect(unk.getByTestId("fact-approved").textContent).not.toMatch(/: No/);
  });
  it("lists its own versions and decisions, and a revision request is offered per language", () => {
    render1({ item: item(lines), extras: ext({ line_ext: [tag("en1", "en"), tag("ar1", "ar")] }), register });
    expect(within(screen.getByTestId("req-ar1")).getByText(/Looks right/)).toBeTruthy();
    expect(within(screen.getByTestId("track-ar")).getByRole("button", { name: "Request Arabic revision" })).toBeTruthy();
    expect(within(screen.getByTestId("track-en")).getByRole("button", { name: "Request English revision" })).toBeTruthy();
    expect(within(screen.getByTestId("track-ar")).queryByRole("button", { name: /English/ })).toBeNull();
  });
  it("the Arabic revision dialog carries the Arabic task only (English ids never in the form)", () => {
    render1({ item: item(lines), extras: ext({ line_ext: [tag("en1", "en"), tag("ar1", "ar")] }), register });
    fireEvent.click(screen.getByRole("button", { name: "Request Arabic revision" }));
    const form = screen.getByRole("dialog").querySelector("form")!;
    const data = Object.fromEntries(new FormData(form).entries());
    expect(data).toMatchObject({ lineId: "ar1", taskId: "t-ar1", language: "ar", path: "reopen" });
    expect(JSON.stringify(data)).not.toMatch(/en1|ven/);
  });
  it("not applicable is an explicit state (who and when) with a way back; not decided shows both buttons", () => {
    render1({ item: item([line("en1", "Final file (English)")]), extras: ext({ line_ext: [tag("en1", "en")], item_langs: [{ item_id: "it", language: "ar", applicable: false, set_by_name: "Fictional Lee", set_at: "2027-02-01T08:00:00Z" } as never] }), register });
    const ar = within(screen.getByTestId("track-ar"));
    expect(ar.getByTestId("na-text").textContent).toMatch(/Arabic is marked not applicable.*by Fictional Lee on 1 Feb 2027/);
    expect(ar.getByRole("button", { name: "Arabic applies again" })).toBeTruthy();
    cleanup();
    render1({ item: item([]), extras: ext({}), register });
    const en = within(screen.getByTestId("track-en"));
    expect(en.getByTestId("unset-text")).toBeTruthy();
    expect(en.getByRole("button", { name: "Mark not applicable" })).toBeTruthy();
    expect(en.getByRole("button", { name: "Add English requirements" })).toBeTruthy();
    expect(screen.getByTestId("track-en").dataset.state).toBe("unset");
  });
  it("verification controls: mark and withdraw; read-only shows none", () => {
    const e = ext({ line_ext: [tag("en1", "en"), { ...tag("ar1", "ar"), verified_at: "2027-03-01T00:00:00Z", verified_by_name: "Fictional Lee", verified_note: "Phone ok" }] });
    render1({ item: item(lines), extras: e, register });
    expect(within(screen.getByTestId("req-en1")).getByRole("button", { name: "Mark verified (device test)" })).toBeTruthy();
    expect(within(screen.getByTestId("req-ar1")).getByRole("button", { name: "Withdraw verification" })).toBeTruthy();
    cleanup();
    render1({ item: item(lines), extras: e, register, readOnly: true });
    expect(screen.queryByRole("button")).toBeNull();
  });
  it("a failed read is a load error, never an empty language list", () => {
    render1({ item: item(lines), extras: null });
    expect(screen.getByText(/Could not load the language tracks/)).toBeTruthy();
    expect(screen.queryByTestId("track-en")).toBeNull();
  });
});
