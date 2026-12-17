import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));
const revalidate = vi.fn();
vi.mock("next/cache", () => ({ revalidatePath: (...a: unknown[]) => revalidate(...a) }));
const rpc = vi.fn();
vi.mock("@/lib/supabase/server", () => ({ createClient: async () => ({ rpc }) }));

import { addInputFeedback, decideInput, receiveInput, removeInput, saveInput } from "./projectsInputs";

const P = "11111111-1111-4111-8111-111111111111", N = "22222222-2222-4222-8222-222222222222", I = "33333333-3333-4333-8333-333333333333", L = "44444444-4444-4444-8444-444444444444";
const fd = (o: Record<string, string>) => { const f = new FormData(); for (const [k, v] of Object.entries(o)) f.append(k, v); return f; };
const S = { error: null };
beforeEach(() => { rpc.mockReset().mockResolvedValue({ data: {}, error: null }); revalidate.mockReset(); });

describe("input actions", () => {
  it("request: sends the fields and the client key; a retry with the same key is reported as already there", async () => {
    rpc.mockResolvedValueOnce({ data: { id: I, created: true }, error: null }).mockResolvedValueOnce({ data: { id: I, existing: true }, error: null });
    const form = fd({ projectId: P, title: "Arabic logo, vector", responsibleKind: "client", responsibleOrg: "Fictional Client", deadline: "2027-03-01", neededOn: `line:${L}`, clientKey: "key-12345678" });
    const a = await saveInput(S, form), b = await saveInput(S, form);
    expect(a.notice).toBe("Input requested.");
    expect(b.notice).toMatch(/nothing was added twice/);
    expect(rpc.mock.calls.map((c) => c[1].p_client_key)).toEqual(["key-12345678", "key-12345678"]);
    expect(rpc.mock.calls[0]![1].p_fields).toMatchObject({ title: "Arabic logo, vector", line_id: L, item_id: null, responsible_kind: "client", deadline: "2027-03-01" });
  });
  it("receive: same client key twice sends the same key, and the second says nothing was added", async () => {
    rpc.mockResolvedValueOnce({ data: { version_no: 2, created: true }, error: null }).mockResolvedValueOnce({ data: { version_no: 2, existing: true }, error: null });
    const form = fd({ projectId: P, inputId: I, note: "Vector logo by email", expectedVersion: "3", clientKey: "key-abcdefgh" });
    expect((await receiveInput(S, form)).notice).toBe("Version 2 recorded.");
    expect((await receiveInput(S, form)).notice).toMatch(/already recorded/);
    expect(rpc.mock.calls[1]![1]).toMatchObject({ p_client_key: "key-abcdefgh", p_expected_version: 3 });
  });
  it("needs a file or a note, a note to reject, and a client key; nothing is sent otherwise", async () => {
    expect((await receiveInput(S, fd({ projectId: P, inputId: I, clientKey: "key-abcdefgh" }))).error).toMatch(/file that arrived/);
    expect((await decideInput(S, fd({ projectId: P, inputId: I, decision: "rejected" }))).error).toMatch(/what is wrong/);
    expect((await addInputFeedback(S, fd({ projectId: P, inputId: I, clientKey: "key-abcdefgh" }))).error).toMatch(/Write the feedback/);
    expect((await saveInput(S, fd({ projectId: P, title: "x" }))).error).toMatch(/Reload/);
    expect(rpc).not.toHaveBeenCalled();
  });
  it("a stale version is one sentence and nothing is refreshed", async () => {
    rpc.mockResolvedValue({ data: null, error: { code: "40001", message: "This was changed by someone else. Reload and try again" } });
    const r = await decideInput(S, fd({ projectId: P, inputId: I, decision: "accepted", expectedVersion: "1" }));
    expect(r.error).toMatch(/changed by someone else.*Reload.*still in the form/);
    expect(revalidate).not.toHaveBeenCalled();
  });
  it("denial (outsider, other-section member) and a completed project come back as the database's words, with no refresh", async () => {
    for (const message of ["Project not found", "Only the Project Manager or someone a section was given to can request or change an input", "This project is completed. Reopen it before changing it"]) {
      rpc.mockResolvedValueOnce({ data: null, error: { code: "42501", message } });
      expect((await saveInput(S, fd({ projectId: P, title: "Logo", clientKey: "key-12345678" }))).error).toBe(message);
    }
    rpc.mockResolvedValueOnce({ data: null, error: { code: "42501", message: "Only the Project Manager can remove an input" } });
    expect((await removeInput(S, fd({ projectId: P, inputId: I }))).error).toMatch(/Only the Project Manager/);
    expect(revalidate).not.toHaveBeenCalled();
  });
  it("feedback links an existing task and decide passes the note", async () => {
    await addInputFeedback(S, fd({ projectId: P, inputId: I, taskId: N, clientKey: "key-abcdefgh" }));
    expect(rpc).toHaveBeenLastCalledWith("proj_dp_add_input_feedback", { p_input_id: I, p_body: null, p_task_id: N, p_client_key: "key-abcdefgh" });
    await decideInput(S, fd({ projectId: P, inputId: I, decision: "clarification", note: "Which file?", expectedVersion: "2" }));
    expect(rpc).toHaveBeenLastCalledWith("proj_dp_decide_input", { p_input_id: I, p_decision: "clarification", p_note: "Which file?", p_expected_version: 2 });
  });
});
