/**
 * @vitest-environment jsdom
 */
import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, render, screen, within } from "@testing-library/react";

vi.mock("next/link", () => ({ default: ({ children, href, ...rest }: { children: React.ReactNode; href: string }) => <a href={href} {...(rest as Record<string, unknown>)}>{children}</a> }));
import { AgencyGroups } from "./agency-groups";
import { DIRECT_CLIENT_GROUP, groupByAgency } from "@/lib/crm/enquiry-list";
import type { EnquiryListItem } from "@/lib/crm/enquiry-list-data";

afterEach(cleanup);
// Fictional enquiries: two agencies bidding for ONE job (same client and event), one direct client, one agency with two enquiries.
const row = (id: string, reference: string, agency: string | null, client: string | null, title = "GITEX"): EnquiryListItem => ({
  opp: { id, reference, title, company_id: "co", owner_id: "u", stage: "qualified", stage_before_hold: null, version: 1, currency: "AED", source: "agency_call", created_at: "2026-01-01T00:00:00Z", install_start: null, event_start: null, first_response_at: null },
  value: null, companyName: "Fictional UAE", ownerName: "Sara", agency: agency ? { name: agency } : null, client: client ? { name: client } : null, nextFollowUp: null, openFollowUps: 0,
  availability: { label: "Not checked", tone: "muted" } as never,
}) as unknown as EnquiryListItem;
const ROWS = [row("1", "OPP-UAE-2026-0021", "Beta Events", "RTA"), row("2", "OPP-UAE-2026-0020", "Alpha Agency", "RTA"), row("3", "OPP-UAE-2026-0022", null, "Orchard"), row("4", "OPP-UAE-2026-0019", "Alpha Agency", "Other", "Expo")];

describe("By agency", () => {
  it("groups by agency (alphabetical), keeps two agencies for the same client and event apart, and puts direct clients last", () => {
    const g = groupByAgency(ROWS);
    expect(g.map((x) => [x.label, x.items.map((i) => i.opp.reference)])).toEqual([["Alpha Agency", ["OPP-UAE-2026-0019", "OPP-UAE-2026-0020"]], ["Beta Events", ["OPP-UAE-2026-0021"]], [DIRECT_CLIENT_GROUP, ["OPP-UAE-2026-0022"]]]);
    expect(g.at(-1)!.direct).toBe(true);
  });
  it("adds nothing and removes nothing: every row it was given is shown exactly once (row visibility is whatever the list already applied)", () => {
    expect(groupByAgency(ROWS).flatMap((x) => x.items).map((i) => i.opp.id).sort()).toEqual(["1", "2", "3", "4"]);
    expect(groupByAgency([])).toEqual([]);
  });
  it("renders a heading and a count per group, links each enquiry, says so when the page is only part of the matches, and has no agency in any link", () => {
    render(<AgencyGroups rows={ROWS} matched={250} />);
    expect(screen.getByRole("status").textContent).toMatch(/Showing 4 of 250 enquiries, grouped by agency/);
    const groups = screen.getAllByTestId(/^agency-group(-direct)?$/); expect(groups).toHaveLength(3);
    expect(within(groups[0]!).getByRole("heading").textContent).toMatch(/Alpha Agency \(2\)/);
    expect(within(screen.getByTestId("agency-group-direct")).getByRole("heading").textContent).toMatch(/Direct client \(1\)/);
    for (const a of screen.getAllByRole("link")) expect(a.getAttribute("href")).toMatch(/^\/sales\/opportunities\/[0-9a-z-]+$/);
  });
  it("shows no 'part of the matches' line when everything is on the page", () => {
    render(<AgencyGroups rows={ROWS} matched={4} />); expect(screen.queryByRole("status")).toBeNull();
  });
});
