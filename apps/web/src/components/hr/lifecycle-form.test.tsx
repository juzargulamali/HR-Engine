/**
 * @vitest-environment jsdom
 */
// One step form (fictional data): a field that only matters for one answer is shown only then, and what was typed survives a refusal.
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { LifecycleForm } from "./lifecycle-form";
import { ContractTermFields } from "./contract-term-fields";
import { clearDrafts } from "@/lib/forms/memory-drafts";

const sent = vi.fn();
let accept = false;
vi.mock("@/lib/actions/lifecycle", () => ({
  lifecycleStep: async (_p: unknown, form: FormData) => {
    sent(Object.fromEntries([...form].filter(([k]) => !k.startsWith("$"))));
    return accept ? { error: null, ok: "Sent." } : { error: "Give a reason.", values: Object.fromEntries(form) as Record<string, string> };
  },
}));
afterEach(() => { cleanup(); clearDrafts(); sent.mockClear(); accept = false; });

const answer = { name: "response", label: "Answer", type: "select" as const, options: [{ value: "", label: "Choose…" }, { value: "accept", label: "Accept" }, { value: "propose", label: "Propose" }] };

describe("LifecycleForm", () => {
  it("shows a conditional field only for the answer it belongs to, and keeps everything typed after a refusal", async () => {
    render(<LifecycleForm step="respond" submit="Record" fields={[answer, { name: "lastDay", label: "Other day", type: "date", when: { field: "response", in: ["propose"] } }, { name: "note", label: "Note", type: "textarea" }, { name: "half", label: "Half day", type: "checkbox" }]} />);
    expect(screen.queryByLabelText("Other day")).toBeNull();
    fireEvent.change(screen.getByLabelText("Answer"), { target: { value: "propose" } });
    fireEvent.change(screen.getByLabelText("Other day"), { target: { value: "2027-04-30" } });
    fireEvent.change(screen.getByLabelText("Note"), { target: { value: "A long explanation that must not be lost" } });
    fireEvent.click(screen.getByLabelText("Half day"));
    fireEvent.click(screen.getByRole("button", { name: "Record" }));
    await waitFor(() => expect(screen.getByRole("alert").textContent).toContain("Give a reason."));
    expect((screen.getByLabelText("Answer") as HTMLSelectElement).value).toBe("propose");
    expect((screen.getByLabelText("Other day") as HTMLInputElement).value).toBe("2027-04-30");
    expect((screen.getByLabelText("Note") as HTMLTextAreaElement).value).toBe("A long explanation that must not be lost");
    expect((screen.getByLabelText("Half day") as HTMLInputElement).checked).toBe(true);
  });
});

describe("contract terms", () => {
  it("asks for a probation end date only for another end date, and says a renewal keeps probation", () => {
    render(<ContractTermFields renewal />);
    expect(screen.queryByLabelText("Probation end date")).toBeNull();
    fireEvent.change(screen.getByLabelText("Probation"), { target: { value: "custom" } });
    expect(screen.getByLabelText("Probation end date")).toBeTruthy();
    expect(document.body.textContent).toContain("A renewal does not restart it.");
  });
});

// My Leave draws the requests afresh when the status filter changes: unmount then render is what the page does.
describe("a draft kept through a filter change", () => {
  const fields = [{ name: "firstDay", label: "First day actually back", type: "date" as const, required: true }, { name: "half", label: "Half day", type: "checkbox" as const }, { name: "note", label: "Note", type: "textarea" as const, required: true }];
  const early = (request: string, user = "u1") => render(<LifecycleForm step="reportReturn" hidden={{ requestId: request }} submit="Report my return" draftKey={`leave-return|${user}|${request}`} fields={fields} />);
  const read = () => [(screen.getByLabelText("First day actually back") as HTMLInputElement).value, (screen.getByLabelText("Half day") as HTMLInputElement).checked, (screen.getByLabelText("Note") as HTMLTextAreaElement).value];
  const type = () => {
    fireEvent.change(screen.getByLabelText("First day actually back"), { target: { value: "2027-03-02" } });
    fireEvent.click(screen.getByLabelText("Half day"));
    fireEvent.change(screen.getByLabelText("Note"), { target: { value: "Back for the handover" } });
  };

  it("keeps all three fields per user and request, and sends nothing by itself", () => {
    early("r1");
    type();
    for (const [request, user] of [["r2", "u1"], ["r1", "u2"]] as const) {
      cleanup();
      early(request, user);
      expect(read()).toEqual(["", false, ""]);
    }
    cleanup();
    early("r1");
    expect(read()).toEqual(["2027-03-02", true, "Back for the handover"]);
    expect(sent).not.toHaveBeenCalled();
  });

  it("keeps the draft after a refusal and clears it once it is saved, sending once per press", async () => {
    early("r1");
    type();
    fireEvent.click(screen.getByRole("button", { name: "Report my return" }));
    await waitFor(() => expect(screen.getByRole("alert")).toBeTruthy());
    cleanup();
    early("r1");
    expect(read()).toEqual(["2027-03-02", true, "Back for the handover"]);
    accept = true;
    fireEvent.click(screen.getByRole("button", { name: "Report my return" }));
    await waitFor(() => expect(screen.getByRole("status").textContent).toContain("Sent."));
    expect(read()).toEqual(["", false, ""]);
    expect(sent).toHaveBeenCalledTimes(2);
    expect(sent.mock.calls[1]![0]).toMatchObject({ requestId: "r1", firstDay: "2027-03-02", half: "1", note: "Back for the handover" });
    cleanup();
    early("r1");
    expect(read()).toEqual(["", false, ""]);
  });
});
