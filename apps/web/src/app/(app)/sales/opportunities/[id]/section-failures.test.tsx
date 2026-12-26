/**
 * @vitest-environment jsdom
 */
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import type { DetailSection } from "@/lib/crm/data";

vi.mock("server-only", () => ({}));
vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh: vi.fn(), push: vi.fn() }), usePathname: () => "/", useSearchParams: () => new URLSearchParams() }));
const { stub } = vi.hoisted(() => ({ stub: (name: string) => () => `ACTION:${name}` as unknown as null }));
vi.mock("@/components/sales/follow-up-dialogs", () => ({ NewFollowUpButton: stub("add-follow-up"), CompleteFollowUpButton: stub("complete-follow-up"), RescheduleFollowUpButton: stub("reschedule"), CancelFollowUpButton: stub("cancel-follow-up") }));
vi.mock("./add-activity-form", () => ({ AddActivityForm: stub("log-activity") }));
vi.mock("./proposal-forms", () => ({ AddProposalForm: stub("add-proposal"), ProposalStatusButton: stub("proposal-status") }));
vi.mock("./commercial-forms", () => ({ ZohoForm: stub("zoho-form"), ConfirmAvailabilityButton: stub("confirm-availability"), DecideApprovalButton: stub("decide-approval") }));
vi.mock("./quick-actions", () => ({ RequestApprovalButton: stub("request-approval"), RequestAvailabilityButton: stub("request-availability"), OpenFileButton: stub("open-file"), RemoveFileButton: stub("remove-file") }));
vi.mock("./add-file-entry", () => ({ AddFileEntry: stub("add-file") }));
vi.mock("./contacts-panel", () => ({ ContactsPanel: stub("contacts") }));
vi.mock("@/components/sales/action-form", () => ({ ActionForm: stub("action-form"), Field: ({ children }: { children: React.ReactNode }) => <>{children}</> }));
vi.mock("@/lib/actions/quotations", () => ({ createQuotation: vi.fn() }));
vi.mock("@/lib/crm/quotations/data", () => ({ loadQuotationList: async () => [] }));
vi.mock("@/lib/crm/data", () => ({ loadEstimateMarks: async () => new Map() }));

import { ActivityPanel } from "./activity-panel";
import { CommercialPanel } from "./commercial-panel";
import { FilesPanel } from "./files-panel";
import { FollowUpsPanel } from "./follow-ups-panel";
import { OverviewPanel } from "./overview-panel";
import { ProposalsPanel } from "./proposals-panel";
import { QuotationsPanel } from "./quotations-panel";
import { buildOppView } from "./view";

const opp = {
  id: "o1", company_id: "c1", owner_id: "u1", reference: "OPP-X-2026-0001", title: "Launch", stage: "new", currency: "AED", value: 100, source: "website", brief: null, created_at: "2026-11-01T00:00:00Z", created_by: "u1",
  stage_changed_at: "2026-11-01T00:00:00Z", first_response_at: null, availability_state: "unverified", availability_covers: null, technologies: [], version: 1, budget_note: null, evidence_type: null, evidence_reference: null, evidence_date: null,
};
const ctx = { userId: "u1", grants: [{ companyId: "c1", capabilities: ["founder"] }], companies: [{ id: "c1", name: "Enginious UAE", countryCode: "AE", settings: { approval_policy: "required" } }], people: [], personName: () => "Sales Owner", companyName: () => "Enginious UAE" };
const detail = () => ({
  item: { opp, value: 100, companyName: "Enginious UAE", ownerName: "Sales Owner", agency: null, client: null, nextFollowUp: null, openFollowUps: 0, availability: "unverified" },
  contacts: [], activities: [], followUps: [], events: [], files: [], proposals: [], zoho: null, approvals: [], handover: null, closures: [], estimateSends: [], estimateSendsInstalled: true,
});
const view = (...failed: DetailSection[]) => buildOppView(ctx as never, detail() as never, new Set(failed));
const html = async (c: React.ReactNode | Promise<React.ReactNode>) => renderToStaticMarkup(await c as React.ReactElement);
const actions = (h: string) => [...h.matchAll(/ACTION:([a-z-]+)/g)].map((m) => m[1]);

describe("an enquiry section that could not be read says so and offers no action that depends on it", () => {
  it("Follow-ups: 'Could not load', no add, complete, reschedule or cancel; a successful empty list still offers 'add'", async () => {
    const failed = await html(<FollowUpsPanel view={view("followUps")} />);
    expect(failed).toContain("Could not load the follow-ups");
    expect(failed).not.toContain("No open follow-up");
    expect(actions(failed)).toEqual([]);
    const empty = await html(<FollowUpsPanel view={view()} />);
    expect(empty).toContain("No open follow-up");
    expect(empty).not.toContain("Could not load");
    expect(actions(empty)).toContain("add-follow-up");
  });

  it("Activity: a failed timeline is 'Could not load' (not 'Nothing has been recorded yet'); a failed follow-up read withholds the log form; a failed closure read is its own message", async () => {
    const timeline = await html(<ActivityPanel view={view("activities")} />);
    expect(timeline).toContain("Could not load the timeline");
    expect(timeline).not.toContain("Nothing has been recorded yet");
    const events = await html(<ActivityPanel view={view("events")} />);
    expect(events).toContain("Could not load the timeline");
    const fu = await html(<ActivityPanel view={view("followUps")} />);
    expect(fu).toContain("Could not load the follow-ups");
    expect(actions(fu)).not.toContain("log-activity");
    const closures = await html(<ActivityPanel view={view("closures")} />);
    expect(closures).toContain("Could not load the closure history");
    const ok = await html(<ActivityPanel view={view()} />);
    expect(ok).toContain("Nothing has been recorded yet");
    expect(actions(ok)).toContain("log-activity");
    expect(ok).not.toContain("Could not load");
  });

  it("Proposals: versions, files or approvals failing is 'Could not load', never 'No proposal recorded yet', and nothing can be added or recorded", async () => {
    for (const s of ["proposals", "files", "approvals"] as const) {
      const h = await html(await ProposalsPanel({ view: view(s) }));
      expect(h, s).toContain("Could not load the proposal versions");
      expect(h, s).not.toContain("No proposal recorded yet");
      expect(actions(h), s).toEqual([]);
    }
    const ok = await html(await ProposalsPanel({ view: view() }));
    expect(ok).toContain("No proposal recorded yet");
    expect(actions(ok)).toContain("add-proposal");
  });

  it("INT-4. Files: the status of each Microsoft file is shown beside it, in the right words for a standalone file, a checklist document and a failed read; a current file shows none", async () => {
    const v = view(); const mk = (id: string, purpose: string) => ({ id, kind: "cloud", label: null, original_name: `${id}.pdf`, purpose, size_bytes: 10, created_at: "2027-01-01T00:00:00Z", uploaded_by: "u1", url: null, cloud: true });
    const withFiles = { ...v, detail: { ...v.detail, files: [mk("alpha", "other"), mk("bravo", "other"), mk("charlie", "other"), mk("delta", "other"), mk("echo", "brief")] } } as never;
    const states = new Map([["alpha", "changed"], ["bravo", "changed"], ["charlie", "missing"], ["delta", "current"], ["echo", "changed"]]) as never;
    const h = await html(<FilesPanel view={withFiles} cloudStatus={{ states, statesFailed: false, linked: new Map([["bravo", "received"]]), linksFailed: false }} />);
    expect((h.match(/data-testid="file-status-newer"/g) ?? []).length).toBe(1);            // alpha: standalone
    expect((h.match(/data-testid="file-status-changed"/g) ?? []).length).toBe(2);          // bravo (checklist) and echo (brief)
    expect((h.match(/data-testid="file-status-missing"/g) ?? []).length).toBe(1);
    expect(h).toContain("Open and Download use the latest saved version"); expect(h).toContain("Use Add latest file on its row");
    expect((h.match(/Use Add latest file on its row/g) ?? []).length).toBe(1);             // only bravo (a Received row holds it): the unrelated row's control is never named for the brief
    expect(h).toContain("The client brief changed in Microsoft. The recorded brief hasn&#x27;t changed.");
    const failed = await html(<FilesPanel view={withFiles} cloudStatus={{ states: new Map(), statesFailed: true, linked: new Map(), linksFailed: false }} />);
    expect((failed.match(/data-testid="file-status-unreadable"/g) ?? []).length).toBe(5); expect(failed).not.toContain("file-status-newer");
  });
  it("FC-2. Files: a failed checklist read or an unavailable purpose is never shown as a standalone file; a confirmed row, a read-only person and a recovered read are told apart", async () => {
    const v = view(); const mk = (id: string, purpose: string | null) => ({ id, kind: "cloud", label: null, original_name: `${id}.pdf`, purpose, size_bytes: 10, created_at: "2027-01-01T00:00:00Z", uploaded_by: "u1", url: null, cloud: true });
    const files = [mk("alpha", "other"), mk("bravo", "other"), mk("charlie", null), mk("delta", "something")];
    const all = (canEdit: boolean) => ({ ...v, canEdit, isLost: false, detail: { ...v.detail, files } }) as never;
    const states = new Map([["alpha", "changed"], ["bravo", "changed"], ["charlie", "changed"], ["delta", "changed"]]) as never;
    const failedLinks = await html(<FilesPanel view={all(true)} cloudStatus={{ states, statesFailed: false, linked: new Map(), linksFailed: true }} />);
    expect((failedLinks.match(/data-testid="file-status-unconfirmed"/g) ?? []).length).toBe(4); expect(failedLinks).not.toContain("file-status-newer"); expect(failedLinks).not.toContain("file-status-changed"); expect(failedLinks).not.toContain("Open and Download use the latest saved version");
    const ok = await html(<FilesPanel view={all(true)} cloudStatus={{ states, statesFailed: false, linked: new Map([["bravo", "received"]]), linksFailed: false }} />);   // recovered: obsolete feedback is gone
    expect((ok.match(/data-testid="file-status-newer"/g) ?? []).length).toBe(1);           // alpha only (positive match)
    expect((ok.match(/data-testid="file-status-changed"/g) ?? []).length).toBe(1);         // bravo: a real row
    expect((ok.match(/data-testid="file-status-unconfirmed"/g) ?? []).length).toBe(2);     // no purpose / unknown purpose stay unconfirmed even though the list was read
    expect(ok).toContain("Use Add latest file on its row");
    const ro = await html(<FilesPanel view={all(false)} cloudStatus={{ states, statesFailed: false, linked: new Map([["bravo", "received"]]), linksFailed: false }} />);
    expect(ro).not.toContain("Add latest file"); expect(ro).toContain("Ask the enquiry owner or a founder to review the change");
  });
  it("Version guidance. Files and links: no-row brief with an unrelated Received row present, linked editor and reader, a row that is not Received, a closed enquiry, an ordinary Other file, and a failed page lookup that makes no version claim and clears on retry", async () => {
    const v = view(); const mk = (id: string, purpose: string) => ({ id, kind: "cloud", label: null, original_name: `${id}.pdf`, purpose, size_bytes: 10, created_at: "2027-01-01T00:00:00Z", uploaded_by: "u1", url: null, cloud: true });
    const files = [mk("brief1", "brief"), mk("rowdoc", "other"), mk("pending", "other"), mk("plain", "other")];
    const all = (canEdit: boolean, isLost = false) => ({ ...v, canEdit, isLost, detail: { ...v.detail, files } }) as never;
    const states = new Map([["brief1", "changed"], ["rowdoc", "changed"], ["pending", "changed"], ["plain", "changed"]]) as never;
    const linked = new Map([["rowdoc", "received"], ["pending", "other"]]) as never;
    const text = (h: string, id: string) => (h.split(`${id}.pdf`)[1] ?? "").split("</li>")[0]!.replace(/<[^>]+>/g, " ").replace(/&#x27;/g, "'").replace(/\s+/g, " ");
    const CONTROL = /Add latest file|Attach file|checklist row|on its row|document row|upload|replace/i;
    for (const edit of [true, false]) {
      const h = await html(<FilesPanel view={all(edit)} cloudStatus={{ states, statesFailed: false, linked, linksFailed: false }} />);
      const b = text(h, "brief1"); expect(b).toContain(edit ? "The client brief changed in Microsoft. The recorded brief hasn't changed. Review the new version in Microsoft." : "The client brief changed in Microsoft. The recorded brief hasn't changed. Ask the enquiry owner or a founder to review the new version."); expect(b).not.toMatch(CONTROL);   // the unrelated Received row (rowdoc) cannot misdirect
      const r = text(h, "rowdoc"); if (edit) expect(r).toMatch(/Use Add latest file on its row in Documents to collect/); else { expect(r).toMatch(/Ask the enquiry owner or a founder to review the change/); expect(r).not.toMatch(CONTROL); }
      const p = text(h, "pending"); expect(p).toMatch(/It opens only as recorded/); expect(p).not.toMatch(CONTROL);
      expect(text(h, "plain")).toMatch(/Open and Download use the latest saved version/);
    }
    const closed = await html(<FilesPanel view={all(false, true)} cloudStatus={{ states, statesFailed: false, linked, linksFailed: false }} />);
    for (const id of ["brief1", "rowdoc", "pending"]) { const t = text(closed, id); expect(t, id).not.toMatch(CONTROL); expect(t, id).not.toMatch(/Ask the enquiry owner|update/); }
    // the PAGE lookup fails while the server would independently open the ordinary file at its latest version: no claim about the version, the known change is kept
    const failed = await html(<FilesPanel view={all(true)} cloudStatus={{ states, statesFailed: false, linked: new Map(), linksFailed: true }} />);
    for (const id of ["plain", "rowdoc", "pending"]) { const t = text(failed, id); expect(t, id).toContain("Changed in Microsoft. We couldn't check how this file is used. Reload the page to try again."); expect(t, id).not.toMatch(/only as (it was )?recorded|recorded version|latest saved version|newer version/i); expect(t, id).not.toMatch(CONTROL); }
    const fb = text(failed, "brief1"); expect(fb).toContain("The client brief changed in Microsoft. The recorded brief hasn't changed."); expect(fb).not.toMatch(/Add latest file|checklist row|on its row|document row/);
    const again = await html(<FilesPanel view={all(true)} cloudStatus={{ states, statesFailed: false, linked, linksFailed: false }} />);   // retry succeeded: the unconfirmed note is gone
    expect(again).not.toContain("couldn't check how this file is used"); expect(again).not.toContain("couldn&#x27;t check how this file is used"); expect(text(again, "plain")).toMatch(/Open and Download use the latest saved version/);
  });
  it("Files: failed is 'Could not load', not 'No files or links yet', and nothing can be added or removed", async () => {
    for (const s of ["files", "proposals"] as const) {
      const h = await html(<FilesPanel view={view(s)} />);
      expect(h, s).toContain("Could not load the files and links");
      expect(h, s).not.toContain("No files or links yet");
      expect(actions(h), s).toEqual([]);
    }
    const ok = await html(<FilesPanel view={view()} />);
    expect(ok).toContain("No files or links yet");
    expect(actions(ok)).toContain("add-file");
  });

  it("Commercial: Zoho failing withholds the form; approvals or proposals failing withhold Request and Decide; availability is unaffected", async () => {
    const zoho = await html(<CommercialPanel view={view("zoho")} />);
    expect(zoho).toContain("Could not load the Zoho Books references");
    expect(actions(zoho)).not.toContain("zoho-form");
    expect(actions(zoho)).toContain("request-availability");
    expect(zoho).not.toContain("Could not load the approval history");
    for (const s of ["approvals", "proposals"] as const) {
      const h = await html(<CommercialPanel view={view(s)} />);
      expect(h, s).toContain("Could not load the approval history");
      expect(actions(h), s).not.toContain("request-approval");
      expect(actions(h), s).not.toContain("decide-approval");
      expect(actions(h), s).toContain("zoho-form");
    }
    const ok = await html(<CommercialPanel view={view()} />);
    expect(ok).not.toContain("Could not load");
    expect(actions(ok)).toEqual(expect.arrayContaining(["zoho-form", "request-approval"]));
  });

  it("Overview: failed contacts, approvals and follow-ups are marked in place; contacts cannot be managed", async () => {
    const h = await html(<OverviewPanel view={view("contacts", "approvals", "followUps")} />);
    expect(h).toContain("Could not load the contacts");
    expect(h).toContain("Could not load the approval history");
    expect(h).toContain("Could not load the follow-ups");
    expect(actions(h)).toEqual([]);
    expect(h).not.toContain("No open follow-up");
  });

  it("Estimates tab: failed proposals or approvals is 'Could not load', not 'No estimate yet'", async () => {
    for (const s of ["proposals", "approvals"] as const) {
      const h = await html(await QuotationsPanel({ view: view(s) }));
      expect(h, s).toContain("Could not load the estimates");
      expect(h, s).not.toContain("No estimate yet");
    }
    expect(await html(await QuotationsPanel({ view: view() }))).toContain("No estimate yet");
  });

  it("Files: the 'does not make the opportunity Won' explanation is one hint on the panel, not repeated on every evidence row", async () => {
    const d = detail(); const f = (id: string) => ({ id, kind: "file", purpose: "purchase_order", label: null, original_name: `po-${id}.pdf`, url: null, size_bytes: 10, uploaded_by: "u1", created_at: "2026-11-02T00:00:00Z" });
    (d as { files: unknown[] }).files = [f("a"), f("b")];
    const h = await html(<FilesPanel view={buildOppView(ctx as never, d as never, new Set())} />);
    expect((h.match(/does not by itself make the opportunity Won/g) ?? []).length).toBe(0);          // not in the page text itself ...
    expect(h).toContain("More information about Files and links");                                    // ... it sits behind the panel's hint
    expect(h).not.toContain("Recorded as purchase order evidence");                                    // the purpose badge already says it
    expect((h.match(/Purchase order/gi) ?? []).length).toBeGreaterThanOrEqual(2);
  });
});
