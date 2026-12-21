import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));
vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));

const PROJECT = "22222222-2222-4222-8222-222222222222";
const INTENT = "33333333-3333-4333-8333-333333333333";
const QPATH = `c/${PROJECT}/${INTENT}-cut.pdf`;
type AnyFn = (...a: unknown[]) => unknown;
const userRpc = vi.fn<AnyFn>();
const sign = vi.fn<AnyFn>();
vi.mock("@/lib/supabase/admin", () => ({ createAdminClient: () => ({ rpc: vi.fn(async () => ({ data: null, error: null })), storage: { from: () => ({ createSignedUploadUrl: sign }) } }) }));
vi.mock("@/lib/supabase/server", () => ({ createClient: async () => ({ rpc: (...a: unknown[]) => userRpc(...a), from: () => ({}) }) }));
import { getProjectUploadRoute, prepareProjectUpload } from "./projectsFiles";

const base = { projectId: PROJECT, name: "cut.pdf", size: 1000, type: "application/pdf", label: "Cut" };
const route = (cloud: unknown) => userRpc.mockImplementation(async (fn: unknown) => (fn === "file_cloud_enabled" ? cloud : { data: [{ intent_id: INTENT, quarantine_path: QPATH }], error: null }));
beforeEach(() => { userRpc.mockReset(); sign.mockReset().mockResolvedValue({ data: { token: "tok", signedUrl: "https://x", path: QPATH }, error: null }); });

describe("prepareProjectUpload routing guard (a Microsoft-managed project never gets Supabase upload authority for an eligible file)", () => {
  it.each(["document", "other"])("a stale form for purpose %s on a cloud-ON project is refused BEFORE an intent exists or an upload URL is signed", async (purpose) => {
    route({ data: true, error: null });
    const r = await prepareProjectUpload({ ...base, purpose });
    expect(r.error).toMatch(/kept in Microsoft/);
    expect(userRpc).not.toHaveBeenCalledWith("proj_create_upload_intent", expect.anything()); expect(sign).not.toHaveBeenCalled();
  });
  it("cloud OFF or out of the pilot: the existing private upload is unchanged", async () => {
    route({ data: false, error: null });
    expect((await prepareProjectUpload({ ...base, purpose: "document" })).error).toBeNull();
    expect(userRpc).toHaveBeenCalledWith("proj_create_upload_intent", expect.objectContaining({ p_purpose: "document" }));
  });
  it("an unreadable routing answer is a retry message, never a silent Supabase write", async () => {
    route({ data: null, error: { message: "timeout" } });
    const r = await prepareProjectUpload({ ...base, purpose: "document" });
    expect(r.error).toMatch(/Try again/); expect(userRpc).not.toHaveBeenCalledWith("proj_create_upload_intent", expect.anything()); expect(sign).not.toHaveBeenCalled();
  });
  it.each([[null], [undefined], ["false"], ["true"], [1], [0], [[]], [{}]])("R3 #4: a no-error answer that is not an explicit boolean (%j) is a retry message and neither upload starts", async (data) => {
    route({ data, error: null });
    const r = await prepareProjectUpload({ ...base, purpose: "document" });
    expect(r.error).toMatch(/Try again/); expect(userRpc).not.toHaveBeenCalledWith("proj_create_upload_intent", expect.anything()); expect(sign).not.toHaveBeenCalled();
    expect(await getProjectUploadRoute(PROJECT)).toEqual({ route: "unknown" });
  });
  it("R3 #4: a thrown routing read is a retry message", async () => {
    userRpc.mockImplementation(async () => { throw new Error("boom"); });
    expect((await prepareProjectUpload({ ...base, purpose: "document" })).error).toMatch(/Try again/); expect(sign).not.toHaveBeenCalled();
  });
  it.each([["completion_evidence", false], ["feedback_evidence", false], ["document", true]])("evidence purposes and restricted files keep the private path (%s, restricted=%s) without a routing question", async (purpose, restricted) => {
    route({ data: true, error: null });
    expect((await prepareProjectUpload({ ...base, purpose, restricted })).error).toBeNull();
    expect(userRpc).not.toHaveBeenCalledWith("file_cloud_enabled", expect.anything());
  });
  it("getProjectUploadRoute: cloud / legacy / unknown (a failed read is unknown, never legacy)", async () => {
    route({ data: true, error: null }); expect(await getProjectUploadRoute(PROJECT)).toEqual({ route: "cloud" });
    route({ data: false, error: null }); expect(await getProjectUploadRoute(PROJECT)).toEqual({ route: "legacy" });
    route({ data: null, error: { message: "x" } }); expect(await getProjectUploadRoute(PROJECT)).toEqual({ route: "unknown" });
    expect(await getProjectUploadRoute("nope")).toEqual({ route: "unknown" });
  });
});
