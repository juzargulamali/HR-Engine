/**
 * @vitest-environment jsdom
 */
import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, render, screen } from "@testing-library/react";

vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh: vi.fn() }) }));
vi.mock("server-only", () => ({}));
vi.mock("@/lib/actions/roundA", () => ({ respondToCorrection: vi.fn() }));

import { CorrectionNotices } from "./round-a-sections";
import type { CorrectionNotice } from "@/lib/roundA/data";

afterEach(cleanup);
const notice = (o: Partial<CorrectionNotice>) => ({
  id: "n1", employee_name: "Fictional Person", mine: true, status: "awaiting_employee", effective: false, adverse: true, changed_by: "Fictional HR", changed_at: "2026-12-29T20:30:00Z", time_zone: "Asia/Dubai",
  effect: "Your attendance for 2026-12-28 would change from present 8.00 h to partial_day 3 h. Not applied yet; pay and days stay as they are.",
  reason: "Fictional reason from 2026-12-28", change_kind: "register", work_date: "2026-12-28", old: { status: "present", hours: 8 }, new: { status: "partial_day", hours: 3 }, revision: 1, can_respond: true, can_record_answer: false, can_resolve: false, can_refer: false, ...o,
}) as unknown as CorrectionNotice;
const show = (o: Partial<CorrectionNotice>) => { cleanup(); render(<CorrectionNotices load={{ state: "ok", rows: [notice(o)] }} />); return document.body.textContent!; };

describe("a change to someone's record, in words", () => {
  it("shows dates and statuses as the app writes them, keeps the typed reason, and says who must act", () => {
    const text = show({});
    expect(text).toContain("would change from present 8 h to partial day 3 h");
    expect(text).toContain("28 Dec 2026");
    expect(text).toContain("Fictional reason from 2026-12-28"); // a person's own words are never rewritten
    expect(text).toContain("Waiting for your answer");
    expect(text).not.toContain("partial_day");
  });
  it("after the answer, says the next step; once applied, stops saying 'would'", () => {
    expect(show({ status: "confirmed", can_respond: false })).toContain("You confirmed it. HR applies it next; nothing changes until then.");
    expect(show({ status: "confirmed", can_respond: false, mine: false })).toContain("HR applies it or withdraws it.");
    const applied = show({ status: "confirmed", can_respond: false, effective: true });
    expect(applied).toContain("changed from present 8 h to partial day 3 h");
    expect(applied).not.toContain("would change");
    expect(applied).toContain("You confirmed it");
    expect(screen.queryByText(/HR applies it next/)).toBeNull();
  });
});
