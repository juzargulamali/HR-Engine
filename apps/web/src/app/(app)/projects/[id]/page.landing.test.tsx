/**
 * @vitest-environment jsdom
 */
import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));
const redirectTo: string[] = [];
vi.mock("next/navigation", () => ({
  notFound: () => { throw new Error("NOT_FOUND"); },
  redirect: (to: string) => { redirectTo.push(to); throw new Error(`REDIRECT:${to}`); },
}));
vi.mock("@/lib/supabase/server", () => ({ createClient: async () => ({ from: () => ({ select: () => ({ eq: () => ({ maybeSingle: async () => ({ data: null }) }) }) }) }) }));
vi.mock("@/lib/projects/context", () => ({ getProjectsContext: async () => ({ userId: "u1", grants: [] }) }));
let view: unknown;
vi.mock("@/lib/projects/data", () => ({ loadProjectView: async () => view }));

import ProjectOverviewPage from "./page";

const open = () => ProjectOverviewPage({ params: Promise.resolve({ id: "p1" }) });
const base = { project: { reference: "PRJ-1", kind: "client", is_ongoing: false, status: "active", start_date: null, end_date: null }, companyName: "Co", pmName: "Pm", standing: { isSalesLinked: false } };
beforeEach(() => { redirectTo.length = 0; });

describe("Project home address", () => {
  it("lands whoever manages the project on the Tracker", async () => {
    view = { ...base, level: "details", details: {}, canManage: true };
    await expect(open()).rejects.toThrow("REDIRECT:/projects/p1/delivery");
  });
  it("keeps Work as the landing for a contributor, so tasks stay first", async () => {
    view = { ...base, level: "details", details: {}, canManage: false };
    await expect(open()).rejects.toThrow("REDIRECT:/projects/p1/work");
  });
  it("a summary-only viewer gets the summary and is redirected nowhere (no loop, no plan access)", async () => {
    view = { ...base, level: "summary", details: null, canManage: false };
    await open();
    expect(redirectTo).toEqual([]);
  });
  it("a project that is absent or not visible is still 'not found'", async () => {
    view = null;
    await expect(open()).rejects.toThrow("NOT_FOUND");
  });
});
