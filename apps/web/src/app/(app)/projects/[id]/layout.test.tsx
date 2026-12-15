/**
 * @vitest-environment jsdom
 */
import { renderToStaticMarkup } from "react-dom/server";
import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));
vi.mock("next/navigation", () => ({
  notFound: () => { throw new Error("NOT_FOUND"); },
  useRouter: () => ({ push: vi.fn() }), usePathname: () => "/projects/p1", redirect: vi.fn(), useSearchParams: () => new URLSearchParams(),
}));
vi.mock("@/lib/supabase/server", () => ({ createClient: async () => ({ rpc: async () => ({ data: [] }) }) }));
vi.mock("@/lib/projects/context", () => ({ getProjectsContext: async () => ({ userId: "u1", grants: [] }) }));
vi.mock("@/lib/budget/data", () => ({ loadProjectBudgetAccess: async () => ({ can_open: false }) }));
vi.mock("@/components/workspace/list-memory", () => ({ BackLink: () => <span>All projects</span> }));
vi.mock("@/components/projects/manage-menu", () => ({ ManageMenu: () => null }));
vi.mock("@/lib/chat/data", () => ({ loadProjectChat: async () => ({ state: "not_member" }), loadProjectUnread: async () => null }));
vi.mock("@/components/projects/project-tabs", () => ({ ProjectTabs: () => <nav>tabs</nav> }));
let view: unknown;
let failure: Error | null = null;
vi.mock("@/lib/projects/data", () => ({ loadProjectView: async () => { if (failure) throw failure; return view; } }));

import ProjectLayout from "./layout";

const render = async () => renderToStaticMarkup(await ProjectLayout({ children: <p>child page</p>, params: Promise.resolve({ id: "p1" }) }));

beforeEach(() => { failure = null; view = null; });

describe("Project layout", () => {
  it("a failed read says it could not load; it is not a 404 and shows no project page", async () => {
    failure = new Error("Project could not be loaded: down");
    const html = await render();
    expect(html).toContain("Could not load this project");
    expect(html).toContain("Try again");
    expect(html).not.toContain("child page");
  });
  it("a project that is absent or not visible is still 'not found'", async () => {
    view = null;
    await expect(render()).rejects.toThrow("NOT_FOUND");
  });
  it("a member gets a quiet header with the dates that matter, Team beside the avatars and Feedback & changes one click away", async () => {
    view = {
      level: "details", canManage: true, companyName: "Enginious Test Co", pmName: "Dina Pm", standing: { isMember: true },
      project: { id: "p1", reference: "PRJ-0007", name: "Fictional Expo Stand", status: "active", priority: "normal", kind: "client", is_ongoing: false, pm_user_id: "pm", company_id: "c1", version: 1, start_date: null, end_date: null },
      details: { install_start: "2027-03-01", event_start: "2027-03-10", event_end: "2027-03-12", client_name: null, location: null, site_timezone: null, scope: null, exclusions: null },
      people: [{ user_id: "u2" }], nameOf: (u: string) => (u === "pm" ? "Dina Pm" : "Eli Eng"),
    };
    const html = await render();
    expect(html).toContain('data-testid="project-header"');
    expect(html).toContain("Fictional Expo Stand");
    expect(html).toContain("Project Manager:");
    expect(html).toContain("Installation:");
    expect(html).toMatch(/href="\/projects\/p1\/people"[^>]*data-testid="project-team-link"|data-testid="project-team-link"[^>]*href="\/projects\/p1\/people"/);
    expect(html).toMatch(/href="\/projects\/p1\/changes"[^>]*data-testid="project-feedback-link"|data-testid="project-feedback-link"[^>]*href="\/projects\/p1\/changes"/);
    expect(html).not.toContain("os-hero");                         // no decorative block
    expect(html).toContain("tabs");
  });
  it("a person who can only see the summary gets neither the Team nor the Feedback link, and no tabs", async () => {
    view = {
      level: "summary", canManage: false, companyName: "Enginious Test Co", pmName: "Dina Pm", standing: { isMember: false },
      project: { id: "p1", reference: "PRJ-0007", name: "Fictional Expo Stand", status: "active", priority: "normal", kind: "client", is_ongoing: false, pm_user_id: "pm", company_id: "c1", version: 1, start_date: null, end_date: null },
      details: null, people: [], nameOf: (u: string) => u,
    };
    const html = await render();
    expect(html).toContain("Summary only.");
    expect(html).not.toContain("project-team-link");
    expect(html).not.toContain("project-feedback-link");
    expect(html).not.toContain("<nav>tabs</nav>");
  });
});
