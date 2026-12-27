/**
 * @vitest-environment jsdom
 */
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

// The ROUTE itself (the server page), not the sidebar: who gets the appointments screen and who gets a refusal. The database function is_global_founder decides;
// a System Administrator alone, a country executive and ordinary staff are never founders, and a failed check says it could not check.
let founder: { data: unknown; error: unknown } = { data: true, error: null };
let session: { userId: string } | null = { userId: "me" };
const reads: string[] = [];
vi.mock("@/lib/auth/session", () => ({ getCurrentSession: async () => session }));
vi.mock("@/lib/supabase/server", () => ({ createClient: async () => ({ rpc: async (n: string) => { reads.push(`rpc:${n}`); return founder; }, from: (t: string) => { reads.push(`from:${t}`); const q: Record<string, unknown> = { select: () => q, in: () => q, not: () => q, is: () => q, then: (r: (v: unknown) => unknown) => r({ data: [], error: null }) }; return q; } }) }));
vi.mock("@/lib/supabase/admin", () => ({ createAdminClient: () => ({ from: (t: string) => { reads.push(`admin:${t}`); const q: Record<string, unknown> = { select: () => q, eq: () => q, order: () => q, limit: () => q, then: (r: (v: unknown) => unknown) => r({ data: [], error: null }) }; return q; } }) }));
vi.mock("@/components/os/access-notice", () => ({ AccessNotice: ({ title, children }: { title: string; children: React.ReactNode }) => <div data-testid="notice"><h1>{title}</h1><p>{children}</p></div> }));
vi.mock("@/components/people-access/appointments", () => ({ AppointForm: () => <div data-testid="appoint-form" />, EndAppointmentButton: () => null }));

import AppointmentsPage from "./page";
const show = async () => render(await AppointmentsPage());
beforeEach(() => { founder = { data: true, error: null }; session = { userId: "me" }; reads.length = 0; });
afterEach(cleanup);

describe("/people-access/appointments (route level)", () => {
  it("a verified founder gets the page, and a clear way back to People & Access", async () => {
    await show();
    expect(screen.getByTestId("appoint-form")).toBeTruthy();
    expect(screen.getByRole("link", { name: /Back to People & Access/ }).getAttribute("href")).toBe("/people-access");
  });
  it("anyone the database does not confirm as the founder (administrator alone, country executive, ordinary staff) is refused and nothing about appointments or people is read", async () => {
    founder = { data: false, error: null };
    await show();
    expect(screen.getByTestId("notice").textContent).toMatch(/Only the CEO and CTO/);
    expect(screen.queryByTestId("appoint-form")).toBeNull();
    expect(reads).toEqual(["rpc:is_global_founder"]);
  });
  it("a failed check says it could not check, never 'you are not allowed' and never the page", async () => {
    founder = { data: null, error: { message: "down" } };
    await show();
    expect(screen.getByTestId("notice").textContent).toMatch(/Could not check your access/);
    expect(screen.queryByTestId("appoint-form")).toBeNull(); expect(reads).toEqual(["rpc:is_global_founder"]);
  });
  it("a signed-out visitor gets nothing", async () => {
    session = null; const { container } = await show(); expect(container.textContent).toBe(""); expect(reads).toEqual([]);
  });
  it("a founder who also has other roles is decided only by the database answer, so the page is the same for founder alone and founder with System Administrator", async () => {
    // the session roles are never consulted by this page: one answer, one result
    await show(); expect(reads[0]).toBe("rpc:is_global_founder"); expect(screen.getByTestId("appoint-form")).toBeTruthy();
  });
});
