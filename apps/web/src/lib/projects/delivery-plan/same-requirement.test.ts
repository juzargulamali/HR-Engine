import { describe, expect, it } from "vitest";
import { sameCandidates, sameEffect, type PlanLineRef, type RequestLineRow } from "./same-requirement";

const plan = (o: Partial<PlanLineRef> & { id: string }): PlanLineRef => ({ inv_item_id: "hdmi", request_line_id: null, section: "hardware", qty: 6, removed_at: null, ...o });
const req = (o: Partial<RequestLineRow> & { id: string }): RequestLineRow => ({ item_id: "hdmi", qty: 6, status: "open", request_code: "UAE-EQ-1", request_status: "draft", source: "sales_handover", ...o });

describe("sameCandidates", () => {
  it("offers a different open request line of the same stock item that no other plan line owns", () => {
    expect(sameCandidates([plan({ id: "p1" })], [req({ id: "r1" })])).toEqual({ p1: [expect.objectContaining({ requestLineId: "r1", qty: 6, booked: false, fromHandover: true })] });
  });
  it("offers nothing for another item, a line that is not open, a cancelled request, the line's own link, a line another plan line owns, a removed or non-hardware plan line", () => {
    expect(sameCandidates([plan({ id: "p1" })], [req({ id: "a", item_id: "other" }), req({ id: "b", status: "cancelled" }), req({ id: "c", request_status: "cancelled" })])).toEqual({});
    expect(sameCandidates([plan({ id: "p1", request_line_id: "r1" })], [req({ id: "r1" })])).toEqual({});
    expect(sameCandidates([plan({ id: "p1" }), plan({ id: "p2", request_line_id: "r1" })], [req({ id: "r1" })])).toEqual({});
    expect(sameCandidates([plan({ id: "p1", removed_at: "2030-01-01" }), plan({ id: "p3", section: "content" }), plan({ id: "p4", inv_item_id: null })], [req({ id: "r1" })])).toEqual({});
  });
  it("says what confirming does, and blocks a different quantity once the warehouse has the request", () => {
    const [c] = sameCandidates([plan({ id: "p1", qty: 8 })], [req({ id: "r1", qty: 6, request_status: "submitted" })]).p1!;
    const e = sameEffect({ qty: 8, hasOwnRequestLine: true }, c!);
    expect(e.blocked).toMatch(/already has that request at 6/);
    expect(e.text).toMatch(/one requirement of 8.*changes from 6 to 8.*own request line is cancelled and kept in the history/);
    expect(sameEffect({ qty: 6, hasOwnRequestLine: false }, { ...c!, booked: false }).blocked).toBeNull();
  });
  it("closeout: two identical candidates of one request are told apart by their line, note and date; the review carries what the person saw", () => {
    const c = sameCandidates([plan({ id: "p1", version: 3, request_line_id: "own" })], [
      req({ id: "own", qty: 6, request_id: "q9", source: "manual" }),
      req({ id: "r1", request_id: "q1", sort_order: 1, created_at: "2030-02-03T10:00:00Z", note: "Foyer" }),
      req({ id: "r2", request_id: "q1", sort_order: 2, created_at: "2030-02-04T10:00:00Z", note: "Stage" }),
    ]).p1!;
    expect(c.map((x) => x.label)).toEqual([expect.stringMatching(/line 1, "Foyer", added 3 Feb/), expect.stringMatching(/line 2, "Stage", added 4 Feb/)]);
    expect(c[0]!.reviewed).toEqual({ planVersion: 3, planQty: 6, link: "own", requestQty: 6, ownQty: 6 });
  });
});
