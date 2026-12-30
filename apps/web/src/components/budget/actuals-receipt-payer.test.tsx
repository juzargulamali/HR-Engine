/**
 * @vitest-environment jsdom
 */
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

const saveActualsDraft = vi.fn();
const refresh = vi.fn();
vi.mock("@/lib/actions/projectBudget", () => ({
  decideActuals: vi.fn(), returnApprovedActuals: vi.fn(), reviseActuals: vi.fn(), startActuals: vi.fn(), submitActuals: vi.fn(),
  saveActualsDraft: (...a: unknown[]) => saveActualsDraft(...a),
}));
vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh, push: vi.fn() }), usePathname: () => "/", useSearchParams: () => new URLSearchParams() }));

import { ActualsSection } from "./actuals-section";
import type { AdvanceReceipt } from "./advance-receipts";
import type { PbxBudgetView } from "@/types/budget";

afterEach(() => { cleanup(); saveActualsDraft.mockReset(); refresh.mockReset(); });

type Saved = { actual_amount: string | null; paid_via: string | null; paid_by_user_id: string | null; claim_id: string | null; description?: string };
const row = (n: number, saved?: Saved) => ({
  id: `r${n}`, sort_no: n, budget_row_id: `b${n}`, line_no: 1, category_key: "food", category_label: "Food", description: `Line ${n}`, approved_amount: 100,
  actual_amount: saved?.actual_amount == null ? null : Number(saved.actual_amount), paid_via: saved?.paid_via ?? null, paid_by_user_id: saved?.paid_by_user_id ?? null,
  paid_by_name: null, claim_id: saved?.claim_id ?? null, foreign_currency: false, foreign_note: null, note: null, unplanned: false,
});
const view = (version: number, rows: ReturnType<typeof row>[]) => ({
  viewer: { user_id: "pm", is_pm: true, is_finance: false, is_executive: false, is_view_only: false, is_full_reader: true },
  project: { id: "p1", site_timezone: "Asia/Dubai" }, default_currency: "AED", baseline: 300,
  budget: { id: "b", currency: "AED", settlement_status: "open" },
  versions: [], funding: [], payments: [], settlement: null, categories: [{ id: "c1", key: "other", label: "Other" }], rates: [],
  people: [{ id: "pm", name: "Priya", role: "pm" }, { id: "u2", name: "Omar", role: "member" }],
  actuals: [{ id: "s1", seq: 1, status: "draft", complete_confirmed: false, variance_note: null, total_actual: 0, total_approved_budget: 300, row_version: version, rows }],
}) as unknown as PbxBudgetView;

const receipt = (claim_id: string, user_id: string): AdvanceReceipt => ({ claim_id, user_id, claimant: "Fictional", date: "2030-01-01", purpose: claim_id, currency: "AED", amount: 80, eligible: true });
const advance = { receipts: [receipt("receipt-a", "pm"), receipt("receipt-own", "pm"), receipt("receipt-c", "pm"), receipt("receipt-b", "u2"), receipt("receipt-d", "u2")], failed: false };

const change = (el: HTMLElement, value: string) => fireEvent.change(el, { target: { value } });
const choices = () => screen.getAllByLabelText("Which receipt is this?", { exact: true }) as HTMLSelectElement[];
const submit = () => screen.getByRole("button", { name: "Submit final expenses" }) as HTMLButtonElement;
const confirm = () => {
  fireEvent.click(screen.getByLabelText(/I confirm these actual expenses are complete/));
  const why = screen.queryByLabelText("Why is the total more than 10% away from the approved budget?");
  if (why) fireEvent.change(why, { target: { value: "Fictional difference" } });
};
const savedRows = () => saveActualsDraft.mock.calls.at(-1)![0].rows as Saved[];
const save = async () => {
  const before = saveActualsDraft.mock.calls.length;
  fireEvent.click(screen.getByRole("button", { name: "Save draft" }));
  await waitFor(() => expect(saveActualsDraft.mock.calls.length).toBe(before + 1));
  return savedRows();
};
const sent = (rows: Saved[]) => rows.map((r) => [r.paid_by_user_id, r.claim_id]);

describe("actual expenses: the receipt belongs to the payer it was chosen for", () => {
  it("changing the payer or the method for the list asks again on the lines that follow it, and only there", async () => {
    saveActualsDraft.mockResolvedValue({ error: null, version: 4 });
    const screenOf = render(<ActualsSection view={view(3, [row(1), row(2), row(3)])} claims={[]} advance={advance} />);
    change(screen.getByLabelText("How paid (all lines)"), "advance");
    change(screen.getByLabelText("Who paid (all lines)"), "pm");
    for (const amount of screen.getAllByLabelText("Actual (AED)")) change(amount, "80");
    fireEvent.click(screen.getAllByText("Different for this line")[1]!); // line 2 keeps its own payer
    change(choices()[0]!, "receipt-a");
    change(choices()[1]!, "receipt-own");
    change(choices()[2]!, "separate");
    confirm();
    expect(submit().disabled).toBe(false);

    change(screen.getByLabelText("Who paid (all lines)"), "u2");
    expect(choices().map((c) => c.value)).toEqual(["", "receipt-own", ""]);
    expect(submit().disabled).toBe(true);
    const draft = await save();
    expect(sent(draft)).toEqual([["u2", null], ["pm", "receipt-own"], ["u2", null]]);

    // the saved draft comes back as a new version: neither the receipt nor "separate" of the first payer returns
    screenOf.rerender(<ActualsSection view={view(4, draft.map((r, i) => row(i + 1, r)))} claims={[]} advance={advance} />);
    expect(choices().map((c) => c.value).sort()).toEqual(["", "", "receipt-own"]);
    for (const open of choices().filter((c) => c.value === "")) expect(open.textContent).toContain("receipt-b");

    const unanswered = () => choices().filter((c) => c.value === "");
    change(unanswered()[0]!, "receipt-b");
    change(unanswered()[0]!, "separate");
    confirm();
    expect(submit().disabled).toBe(false);
    expect(sent(await save())).toEqual([["u2", "receipt-b"], ["pm", "receipt-own"], ["u2", null]]);

    // the method asked for the list: away and back again asks again, the overridden line is untouched
    change(screen.getByLabelText("How paid (all lines)"), "company_card");
    change(screen.getByLabelText("How paid (all lines)"), "advance");
    expect(choices().map((c) => c.value).filter((v) => v !== "")).toEqual(["receipt-own"]);
    expect(sent(await save())).toEqual([["u2", null], ["pm", "receipt-own"], ["u2", null]]);
  });

  it("while the receipts cannot be read a saved link is kept, an unanswered line waits, and trying again keeps the edits", async () => {
    saveActualsDraft.mockResolvedValue({ error: null, version: 4 });
    const paid = { actual_amount: "80", paid_via: "advance", paid_by_user_id: "pm" };
    render(<ActualsSection view={view(3, [row(1, { ...paid, claim_id: "receipt-a" }), row(2, { ...paid, claim_id: null })])} claims={[]} advance={{ receipts: [], failed: true }} />);
    confirm();
    expect(submit().disabled).toBe(true);
    change(screen.getAllByLabelText("Actual (AED)")[1]!, "70");
    fireEvent.click(screen.getAllByRole("button", { name: "Try again" })[0]!);
    expect(refresh).toHaveBeenCalled();
    expect((screen.getAllByLabelText("Actual (AED)")[1] as HTMLInputElement).value).toBe("70");
    expect(sent(await save())).toEqual([["pm", "receipt-a"], ["pm", null]]);
  });
});
