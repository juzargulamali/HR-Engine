import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));
const revalidate = vi.fn();
vi.mock("next/cache", () => ({ revalidatePath: (...a: unknown[]) => revalidate(...a) }));
vi.mock("next/navigation", () => ({ redirect: (to: string) => { throw new Error(`redirect:${to}`); } }));
const rpc = vi.fn();
// What the (mocked) database holds: which language each line has, which task each line owns, which task each version belongs to, and the item's not-applicable languages.
const db = { lines: {} as Record<string, { task_id: string; project_id: string }>, lang: {} as Record<string, string>, versions: {} as Record<string, string>, na: [] as { language: string; applicable: boolean }[] | null };
const from = (t: string) => ({ select: () => ({ eq: (_c: string, id: string) => ({
  maybeSingle: async () => ({ data: t === "proj_dp_lines" ? db.lines[id] ?? null : t === "proj_trk_line_ext" ? (db.lang[id] ? { language: db.lang[id] } : null) : t === "proj_task_output_versions" ? (db.versions[id] ? { task_id: db.versions[id] } : null) : null }),
  then: (res: (v: unknown) => void) => res({ data: t === "proj_trk_item_langs" ? db.na : null }),
}) }) });
vi.mock("@/lib/supabase/server", () => ({ createClient: async () => ({ rpc, from }) }));

import { addCreativeSequence, requestLanguageRevision, setItemLanguage, setLineLanguage, verifyLine } from "./projectsLanguages";

const P = "11111111-1111-4111-8111-111111111111", IT = "55555555-5555-4555-8555-555555555555";
const LEN = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa", LAR = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb", TEN = "cccccccc-cccc-4ccc-8ccc-cccccccccccc", TAR = "dddddddd-dddd-4ddd-8ddd-dddddddddddd", VEN = "eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee", VAR = "ffffffff-ffff-4fff-8fff-ffffffffffff";
const fd = (o: Record<string, string | string[]>) => { const f = new FormData(); for (const [k, v] of Object.entries(o)) for (const x of Array.isArray(v) ? v : [v]) f.append(k, x); return f; };
const S = { error: null };
beforeEach(() => {
  rpc.mockReset().mockResolvedValue({ data: {}, error: null }); revalidate.mockReset();
  db.lines = { [LEN]: { task_id: TEN, project_id: P }, [LAR]: { task_id: TAR, project_id: P } }; db.lang = { [LEN]: "en", [LAR]: "ar" }; db.versions = { [VEN]: TEN, [VAR]: TAR }; db.na = [];
});

describe("Request Arabic revision reopens ONLY the Arabic requirement", () => {
  it("reopen path (approved Arabic): the status call names the Arabic task and nothing names English", async () => {
    const r = await requestLanguageRevision(S, fd({ projectId: P, lineId: LAR, language: "ar", path: "reopen", taskId: TAR, note: "Fix the title font" }));
    expect(r.error).toBeNull();
    expect(rpc).toHaveBeenCalledTimes(1);
    expect(rpc).toHaveBeenCalledWith("proj_set_task_status", { p_task_id: TAR, p_to: "in_progress", p_note: "Fix the title font", p_expected_version: null });
    expect(JSON.stringify(rpc.mock.calls)).not.toContain(TEN);
    expect(JSON.stringify(rpc.mock.calls)).not.toContain(VEN);
  });
  it("decide path (awaiting Arabic version): the decision call names the Arabic version only", async () => {
    rpc.mockResolvedValue({ data: { version_no: 2, decision: "changes_requested" }, error: null });
    const r = await requestLanguageRevision(S, fd({ projectId: P, lineId: LAR, language: "ar", path: "decide", taskId: TAR, versionId: VAR, note: "Wrong dialect" }));
    expect(r.error).toBeNull();
    expect(rpc).toHaveBeenCalledWith("proj_decide_task_output", { p_version_id: VAR, p_decision: "changes_requested", p_note: "Wrong dialect" });
    expect(JSON.stringify(rpc.mock.calls)).not.toContain(VEN);
  });
  it("refuses, sending nothing, when English ids are passed as Arabic, or the tag cannot be confirmed", async () => {
    expect((await requestLanguageRevision(S, fd({ projectId: P, lineId: LAR, language: "ar", path: "reopen", taskId: TEN, note: "x" }))).error).toMatch(/not the Arabic requirement's own task/);
    expect((await requestLanguageRevision(S, fd({ projectId: P, lineId: LEN, language: "ar", path: "reopen", taskId: TEN, note: "x" }))).error).toMatch(/not the Arabic requirement/);
    expect((await requestLanguageRevision(S, fd({ projectId: P, lineId: LAR, language: "ar", path: "decide", taskId: TAR, versionId: VEN, note: "x" }))).error).toMatch(/not the Arabic/);
    db.lang = {};
    expect((await requestLanguageRevision(S, fd({ projectId: P, lineId: LAR, language: "ar", path: "reopen", taskId: TAR, note: "x" }))).error).toMatch(/Could not confirm/);
    expect(rpc).not.toHaveBeenCalled();
  });
  it("needs a reason", async () => {
    expect((await requestLanguageRevision(S, fd({ projectId: P, lineId: LAR, language: "ar", path: "reopen", taskId: TAR, note: " " }))).error).toMatch(/what needs changing/);
  });
});

describe("language, not applicable and verification", () => {
  it("passes the calls and shows the database's refusal message", async () => {
    await setLineLanguage(S, fd({ projectId: P, lineId: LAR, language: "ar" }));
    expect(rpc).toHaveBeenLastCalledWith("proj_dp_set_line_language", { p_line_id: LAR, p_language: "ar", p_expected: "*" });
    await setLineLanguage(S, fd({ projectId: P, lineId: LAR, language: "ar", was: "en" }));
    expect(rpc).toHaveBeenLastCalledWith("proj_dp_set_line_language", { p_line_id: LAR, p_language: "ar", p_expected: "en" });
    await verifyLine(S, fd({ projectId: P, lineId: LAR, verified: "true", note: "Tested on a phone" }));
    expect(rpc).toHaveBeenLastCalledWith("proj_dp_verify_line", { p_line_id: LAR, p_verified: true, p_note: "Tested on a phone" });
    rpc.mockResolvedValueOnce({ data: null, error: { code: "23514", message: "There is still Arabic work on this activation. Remove it or change its language first" } });
    expect((await setItemLanguage(S, fd({ projectId: P, itemId: IT, language: "ar", applicable: "false" }))).error).toMatch(/There is still Arabic work/);
    rpc.mockResolvedValueOnce({ data: null, error: { code: "42501", message: "Only the Project Manager or the person this section was given to can record a verification" } });
    expect((await verifyLine(S, fd({ projectId: P, lineId: LAR, verified: "true" }))).error).toMatch(/Only the Project Manager/);
  });
});

describe("bilingual creative sequence", () => {
  it("two chains, each tagged; a retry sends the same names, so nothing is duplicated", async () => {
    rpc.mockImplementation(async (name: string, args: Record<string, unknown>) => name === "proj_dp_add_sequence" ? { data: { lines: (args.p_steps as unknown[]).map((_, i) => `${(args.p_steps as { description: string }[])[0]!.description}-${i}`), created: 0 }, error: null } : { data: { unchanged: true }, error: null });
    const form = fd({ projectId: P, itemId: IT, language: ["en", "ar"], stage: ["Moodboard", "Device test"] });
    const r = await addCreativeSequence(S, form);
    expect(r.error).toBeNull();
    const seq = rpc.mock.calls.filter((c) => c[0] === "proj_dp_add_sequence");
    expect(seq.map((c) => c[1].p_steps.map((s: { description: string }) => s.description))).toEqual([["Moodboard (English)", "Device test (English)"], ["Moodboard (Arabic)", "Device test (Arabic)"]]);
    expect(seq.every((c) => c[1].p_section === "content")).toBe(true);
    expect(rpc.mock.calls.filter((c) => c[0] === "proj_dp_set_line_language")).toHaveLength(4);
    const first = JSON.stringify(rpc.mock.calls); rpc.mockClear();
    await addCreativeSequence(S, form);
    expect(JSON.stringify(rpc.mock.calls)).toBe(first);
  });
  it("refuses before creating anything when the language is not applicable, or cannot be checked", async () => {
    db.na = [{ language: "ar", applicable: false }];
    expect((await addCreativeSequence(S, fd({ projectId: P, itemId: IT, language: ["en", "ar"], stage: ["Moodboard"] }))).error).toMatch(/Arabic is marked not applicable/);
    db.na = null;
    expect((await addCreativeSequence(S, fd({ projectId: P, itemId: IT, language: "en", stage: ["Moodboard"] }))).error).toMatch(/Could not check/);
    expect(rpc).not.toHaveBeenCalled();
  });
  it("a refusal (other-section member, completed project) is shown and nothing is refreshed", async () => {
    rpc.mockResolvedValue({ data: null, error: { code: "42501", message: "Only the Project Manager or the person this section was given to can change a requirement" } });
    expect((await addCreativeSequence(S, fd({ projectId: P, itemId: IT, language: "en", stage: ["Moodboard"] }))).error).toMatch(/Only the Project Manager/);
    expect(revalidate).not.toHaveBeenCalled();
  });
});
